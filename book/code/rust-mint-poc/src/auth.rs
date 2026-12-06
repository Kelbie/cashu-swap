use std::sync::Mutex;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::dhke::hash_to_curve;
use crate::signatory::{PublicKeyset, Signatory, SignatoryError};
use crate::swap::{WireBlindSignature, WireBlindedMessage, WireProof};

/// NUT-21 / NUT-22 protected-endpoint rule.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProtectedEndpoint {
    pub method: String,
    pub path: String,
}

/// NUT-21 / NUT-22 exact or trailing-`*` prefix matcher.
/// Never treats mint-provided paths as regular expressions.
pub fn matches_protected_endpoint(
    rule: &ProtectedEndpoint,
    method: &str,
    path: &str,
) -> bool {
    if !rule.method.eq_ignore_ascii_case(method) {
        return false;
    }
    if let Some(prefix) = rule.path.strip_suffix('*') {
        // `*` is only permitted as the final character.
        if prefix.contains('*') {
            return false;
        }
        path.starts_with(prefix)
    } else if rule.path.contains('*') {
        false
    } else {
        path == rule.path
    }
}

/// Wire payload inside `Blind-auth: authA<base64url(JSON)>`.
/// `dleq` MUST be stripped by wallets before sending in HTTP headers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuthProof {
    pub id: String,
    pub secret: String,
    #[serde(rename = "C")]
    pub c: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthError {
    pub code: u32,
    pub detail: String,
}

impl AuthError {
    pub fn new(code: u32, detail: impl Into<String>) -> Self {
        Self {
            code,
            detail: detail.into(),
        }
    }
}

/// Decode base64url accepting both padded and unpadded forms (NUT-22).
pub fn base64url_decode(input: &str) -> Result<Vec<u8>, AuthError> {
    let trimmed = input.trim_end_matches('=');
    let pad_len = input.len() - trimmed.len();
    if pad_len > 2 || (pad_len > 0 && input.len() % 4 != 0) {
        return Err(AuthError::new(31002, "invalid base64url padding"));
    }
    if trimmed.len() % 4 == 1 {
        return Err(AuthError::new(31002, "invalid base64url length"));
    }

    let mut out = Vec::with_capacity((trimmed.len() * 3) / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;

    for b in trimmed.bytes() {
        let val: u32 = match b {
            b'A'..=b'Z' => (b - b'A') as u32,
            b'a'..=b'z' => (b - b'a' + 26) as u32,
            b'0'..=b'9' => (b - b'0' + 52) as u32,
            b'-' => 62,
            b'_' => 63,
            _ => return Err(AuthError::new(31002, "invalid base64url char")),
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Ok(out)
}

/// Parse a `Blind-auth` header (`authA<base64url(JSON)>`).
pub fn decode_bat(header: &str) -> Result<AuthProof, AuthError> {
    let payload = header
        .strip_prefix("authA")
        .ok_or_else(|| AuthError::new(31002, "BAT must start with authA"))?;
    let bytes = base64url_decode(payload)?;
    serde_json::from_slice(&bytes)
        .map_err(|_| AuthError::new(31002, "invalid AuthProof JSON"))
}

/// Separate SQLite auth store tracking burned single-use BAT Y-points.
pub struct AuthStore {
    conn: Mutex<Connection>,
}

impl AuthStore {
    pub fn open_in_memory() -> Result<Self, AuthError> {
        let conn = Connection::open_in_memory()
            .map_err(|e| AuthError::new(31002, e.to_string()))?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS spent_bats (
                y TEXT PRIMARY KEY
            );",
        )
        .map_err(|e| AuthError::new(31002, e.to_string()))?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    /// Atomically burn a BAT's `Y` point. Returns `Err(31002)` on replay.
    pub fn burn_bat(&self, y_hex: &str) -> Result<(), AuthError> {
        let conn = self.conn.lock().expect("auth store mutex poisoned");
        let rows = conn
            .execute(
                "INSERT INTO spent_bats (y) VALUES (?1)
                 ON CONFLICT(y) DO NOTHING",
                params![y_hex],
            )
            .map_err(|e| AuthError::new(31002, e.to_string()))?;
        if rows != 1 {
            return Err(AuthError::new(31002, "BAT already spent"));
        }
        Ok(())
    }
}

/// NUT-22 blind-auth middleware gate.
pub struct BlindAuthGate {
    pub protected_endpoints: Vec<ProtectedEndpoint>,
    pub store: AuthStore,
}

impl BlindAuthGate {
    pub fn new(protected_endpoints: Vec<ProtectedEndpoint>) -> Self {
        Self {
            protected_endpoints,
            store: AuthStore::open_in_memory().expect("in-memory auth db"),
        }
    }

    /// Check whether `(method, path)` requires a BAT, verify it against
    /// the Signatory, and burn it atomically before handler execution.
    pub fn verify_request(
        &self,
        signatory: &dyn Signatory,
        method: &str,
        path: &str,
        blind_auth_header: Option<&str>,
        now_unix: u64,
    ) -> Result<(), AuthError> {
        let protected = self
            .protected_endpoints
            .iter()
            .any(|rule| matches_protected_endpoint(rule, method, path));
        if !protected {
            return Ok(());
        }
        let header = blind_auth_header.ok_or_else(|| {
            AuthError::new(31001, "Endpoint requires blind auth")
        })?;
        let bat = decode_bat(header)?;

        let keysets = signatory.public_keysets();
        // Checks unit == "auth" and expiry; inactive keysets allowed.
        find_auth_keyset(&keysets, &bat.id, now_unix)?;

        let proof = WireProof {
            amount: 1,
            id: bat.id,
            secret: bat.secret.clone(),
            c: bat.c,
            witness: None,
        };
        signatory.verify_proof(&proof).map_err(|e| {
            AuthError::new(31002, format!("invalid BAT: {e:?}"))
        })?;

        let y = hash_to_curve(bat.secret.as_bytes())
            .map_err(|_| AuthError::new(31002, "hash_to_curve failed"))?;
        self.store.burn_bat(&hex::encode(y.serialize()))
    }
}

fn find_auth_keyset<'a>(
    keysets: &'a [PublicKeyset],
    id: &str,
    now_unix: u64,
) -> Result<&'a PublicKeyset, AuthError> {
    let ks = keysets
        .iter()
        .find(|k| k.id == id)
        .ok_or_else(|| AuthError::new(31002, "unknown auth keyset"))?;
    if ks.unit != "auth" {
        return Err(AuthError::new(31002, "keyset unit is not auth"));
    }
    if ks.final_expiry.is_some_and(|exp| now_unix >= exp) {
        return Err(AuthError::new(31002, "auth keyset expired"));
    }
    Ok(ks)
}

/// NUT-22 `POST /v1/auth/blind/mint` handler core (requires validated CAT).
pub fn mint_blind_auth(
    signatory: &dyn Signatory,
    clear_auth_valid: Option<bool>,
    outputs: &[WireBlindedMessage],
    bat_max_mint: usize,
    now_unix: u64,
) -> Result<Vec<WireBlindSignature>, AuthError> {
    match clear_auth_valid {
        None => return Err(AuthError::new(30001, "Endpoint requires clear auth")),
        Some(false) => {
            return Err(AuthError::new(30002, "Clear authentication failed"))
        }
        Some(true) => {}
    }
    if outputs.is_empty() {
        return Err(AuthError::new(31002, "outputs must not be empty"));
    }
    if outputs.len() > bat_max_mint {
        return Err(AuthError::new(31003, "Maximum BAT mint amount exceeded"));
    }
    let keysets = signatory.public_keysets();
    for msg in outputs {
        if msg.amount != 1 {
            return Err(AuthError::new(31002, "BAT amount must be 1"));
        }
        let ks = find_auth_keyset(&keysets, &msg.id, now_unix)?;
        if !ks.active {
            return Err(AuthError::new(31002, "auth keyset is inactive"));
        }
    }
    signatory
        .blind_sign(outputs, now_unix)
        .map_err(|e: SignatoryError| {
            AuthError::new(31002, format!("signatory error: {e:?}"))
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dhke::{
        blind_message, unblind_signature, verify_dleq, BlindSignatureDleq,
    };
    use crate::keyset::Keyset;
    use crate::signatory::InMemorySignatory;
    use secp256k1::{PublicKey, SecretKey};

    fn base64url_encode(bytes: &[u8], pad: bool) -> String {
        const TABLE: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        let mut out = String::new();
        for chunk in bytes.chunks(3) {
            let b0 = chunk[0] as u32;
            let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
            let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
            let n = (b0 << 16) | (b1 << 8) | b2;
            out.push(TABLE[((n >> 18) & 63) as usize] as char);
            out.push(TABLE[((n >> 12) & 63) as usize] as char);
            if chunk.len() > 1 {
                out.push(TABLE[((n >> 6) & 63) as usize] as char);
            } else if pad {
                out.push('=');
            }
            if chunk.len() > 2 {
                out.push(TABLE[(n & 63) as usize] as char);
            } else if pad {
                out.push('=');
            }
        }
        out
    }

    #[test]
    fn exact_and_prefix_matcher_never_uses_regex() {
        let exact = ProtectedEndpoint {
            method: "POST".into(),
            path: "/v1/swap".into(),
        };
        assert!(matches_protected_endpoint(&exact, "POST", "/v1/swap"));
        assert!(!matches_protected_endpoint(&exact, "GET", "/v1/swap"));
        assert!(!matches_protected_endpoint(&exact, "POST", "/v1/swap/extra"));

        let prefix = ProtectedEndpoint {
            method: "POST".into(),
            path: "/v1/mint/bolt*".into(),
        };
        assert!(matches_protected_endpoint(
            &prefix,
            "POST",
            "/v1/mint/bolt11"
        ));
        assert!(matches_protected_endpoint(
            &prefix,
            "POST",
            "/v1/mint/bolt12"
        ));
        assert!(!matches_protected_endpoint(&prefix, "POST", "/v1/melt/bolt11"));

        // Internal wildcard is rejected; regex metacharacters are literal.
        let mid_star = ProtectedEndpoint {
            method: "POST".into(),
            path: "/v1/*/mint".into(),
        };
        assert!(!matches_protected_endpoint(&mid_star, "POST", "/v1/a/mint"));

        let regex_like = ProtectedEndpoint {
            method: "POST".into(),
            path: "/v1/.+".into(),
        };
        assert!(!matches_protected_endpoint(&regex_like, "POST", "/v1/swap"));
        assert!(matches_protected_endpoint(&regex_like, "POST", "/v1/.+"));
    }

    #[test]
    fn blind_auth_mint_redeem_single_use_and_padding() {
        let mut auth_ks =
            Keyset::derive_deterministic(b"ch11-auth-seed", "auth", 1, 0, None);
        let auth_pub = auth_ks.public_keys[&1];
        let auth_id = auth_ks.id.clone();

        let r1 = SecretKey::from_slice(&[0x22; 32]).unwrap();
        let r2 = SecretKey::from_slice(&[0x33; 32]).unwrap();
        let s1 = "bat-secret-padded-1";
        let s2 = "bat-secret-unpadded";
        let outputs = vec![
            WireBlindedMessage {
                amount: 1,
                id: auth_id.clone(),
                b_blinded: hex::encode(
                    blind_message(s1.as_bytes(), &r1).unwrap().serialize(),
                ),
            },
            WireBlindedMessage {
                amount: 1,
                id: auth_id.clone(),
                b_blinded: hex::encode(
                    blind_message(s2.as_bytes(), &r2).unwrap().serialize(),
                ),
            },
        ];

        let sig_active = InMemorySignatory::new(vec![auth_ks.clone()]);

        // Missing/invalid CAT and bat_max_mint limits return exact NUT codes.
        assert_eq!(
            mint_blind_auth(&sig_active, None, &outputs, 2, 100)
                .unwrap_err()
                .code,
            30001
        );
        assert_eq!(
            mint_blind_auth(&sig_active, Some(false), &outputs, 2, 100)
                .unwrap_err()
                .code,
            30002
        );
        assert_eq!(
            mint_blind_auth(&sig_active, Some(true), &outputs, 1, 100)
                .unwrap_err()
                .code,
            31003
        );

        let sigs =
            mint_blind_auth(&sig_active, Some(true), &outputs, 2, 100).unwrap();
        assert_eq!(sigs.len(), 2);

        // Verify mandatory NUT-12 issuance DLEQ against auth_pub before unblinding.
        for (msg, sig) in outputs.iter().zip(sigs.iter()) {
            let b_pt =
                PublicKey::from_slice(&hex::decode(&msg.b_blinded).unwrap())
                    .unwrap();
            let c_pt =
                PublicKey::from_slice(&hex::decode(&sig.c_blinded).unwrap())
                    .unwrap();
            let dleq = sig.dleq.as_ref().expect("mandatory NUT-12 DLEQ");
            let parsed = BlindSignatureDleq {
                e: hex::decode(&dleq.e).unwrap().try_into().unwrap(),
                s: hex::decode(&dleq.s).unwrap().try_into().unwrap(),
            };
            assert_eq!(verify_dleq(&b_pt, &c_pt, &parsed, &auth_pub), Ok(true));
            let mut tampered = parsed;
            tampered.e[0] ^= 0x01;
            assert_eq!(
                verify_dleq(&b_pt, &c_pt, &tampered, &auth_pub),
                Ok(false)
            );
        }

        let mk_bat = |secret: &str, r: &SecretKey, c_hex: &str, pad: bool| {
            let c_blind =
                PublicKey::from_slice(&hex::decode(c_hex).unwrap()).unwrap();
            let c = unblind_signature(&c_blind, r, &auth_pub).unwrap();
            let proof = AuthProof {
                id: auth_id.clone(),
                secret: secret.to_string(),
                c: hex::encode(c.serialize()),
            };
            let json = serde_json::to_vec(&proof).unwrap();
            format!("authA{}", base64url_encode(&json, pad))
        };

        let bat_padded = mk_bat(s1, &r1, &sigs[0].c_blinded, true);
        let bat_unpadded = mk_bat(s2, &r2, &sigs[1].c_blinded, false);
        assert!(bat_padded.ends_with('='));
        assert!(!bat_unpadded.ends_with('='));

        // Rotate auth keyset to inactive: existing BATs must still verify!
        auth_ks.active = false;
        let sig_rotated = InMemorySignatory::new(vec![auth_ks]);

        let gate = BlindAuthGate::new(vec![ProtectedEndpoint {
            method: "POST".into(),
            path: "/v1/swap".into(),
        }]);

        // Unprotected endpoint passes without a header.
        assert_eq!(
            gate.verify_request(&sig_rotated, "GET", "/v1/info", None, 100),
            Ok(())
        );
        // Protected endpoint without header -> 31001.
        assert_eq!(
            gate.verify_request(&sig_rotated, "POST", "/v1/swap", None, 100)
                .unwrap_err()
                .code,
            31001
        );
        // Padded BAT succeeds once, then replay fails with 31002.
        assert_eq!(
            gate.verify_request(
                &sig_rotated,
                "POST",
                "/v1/swap",
                Some(&bat_padded),
                100,
            ),
            Ok(())
        );
        assert_eq!(
            gate.verify_request(
                &sig_rotated,
                "POST",
                "/v1/swap",
                Some(&bat_padded),
                100,
            )
            .unwrap_err()
            .code,
            31002
        );
        // Unpadded BAT also accepted.
        assert_eq!(
            gate.verify_request(
                &sig_rotated,
                "POST",
                "/v1/swap",
                Some(&bat_unpadded),
                100,
            ),
            Ok(())
        );
    }
}
