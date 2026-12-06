use std::collections::HashSet;

use secp256k1::schnorr::Signature as SchnorrSignature;
use secp256k1::{Message, PublicKey, Secp256k1, XOnlyPublicKey};
use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::swap::{SwapError, WireBlindedMessage, WireProof};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecretKind {
    P2pk,
    Htlc,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SigFlag {
    SigInputs,
    SigAll,
}

#[derive(Debug, Clone)]
pub struct ParsedCondition {
    pub kind: SecretKind,
    pub data: String,
    pub raw_tags: Vec<Vec<String>>,
    pub sigflag: SigFlag,
    pub primary_keys: Vec<XOnlyPublicKey>,
    pub n_sigs: usize,
    pub locktime: Option<u64>,
    pub refund_keys: Vec<XOnlyPublicKey>,
    pub n_sigs_refund: usize,
    pub has_refund_tag: bool,
}

#[derive(Debug, Deserialize)]
struct WitnessJson {
    #[serde(default)]
    preimage: Option<String>,
    #[serde(default)]
    signatures: Vec<String>,
}

fn parse_compressed_xonly(hex_str: &str) -> Result<XOnlyPublicKey, SwapError> {
    let bytes = hex::decode(hex_str)
        .map_err(|_| SwapError::new(10001, "invalid compressed pubkey hex"))?;
    if bytes.len() != 33 {
        return Err(SwapError::new(10001, "pubkey must be 33-byte compressed SEC1"));
    }
    let pk = PublicKey::from_slice(&bytes)
        .map_err(|_| SwapError::new(10001, "invalid secp256k1 pubkey"))?;
    Ok(pk.x_only_public_key().0)
}

fn ensure_unique_xonly(keys: &[XOnlyPublicKey]) -> Result<(), SwapError> {
    let mut seen = HashSet::with_capacity(keys.len());
    for k in keys {
        if !seen.insert(k.serialize()) {
            return Err(SwapError::new(10001, "duplicate pubkey in spending condition"));
        }
    }
    Ok(())
}

/// Attempt to parse a NUT-10 well-known secret tuple `["P2PK"|"HTLC", {...}]`.
/// Returns `Ok(None)` for plain non-NUT-10 secrets, and `Err(...)` for malformed NUT-10 secrets.
pub fn parse_nut10_secret(secret: &str) -> Result<Option<ParsedCondition>, SwapError> {
    let trimmed = secret.trim_start();
    if !trimmed.starts_with('[') {
        return Ok(None);
    }
    let val: serde_json::Value = match serde_json::from_str(secret) {
        Ok(v) => v,
        Err(_) => return Ok(None),
    };
    let Some(arr) = val.as_array() else {
        return Ok(None);
    };
    if arr.len() != 2 {
        return Ok(None);
    }
    let Some(kind_str) = arr[0].as_str() else {
        return Ok(None);
    };
    let kind = match kind_str {
        "P2PK" => SecretKind::P2pk,
        "HTLC" => SecretKind::Htlc,
        _ => return Ok(None),
    };

    let obj = arr[1]
        .as_object()
        .ok_or_else(|| SwapError::new(10001, "NUT-10 payload must be an object"))?;
    let _nonce = obj
        .get("nonce")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| SwapError::new(10001, "NUT-10 nonce missing or empty"))?;
    let data = obj
        .get("data")
        .and_then(|v| v.as_str())
        .ok_or_else(|| SwapError::new(10001, "NUT-10 data missing"))?
        .to_string();

    let mut raw_tags: Vec<Vec<String>> = Vec::new();
    if let Some(tags_val) = obj.get("tags") {
        let tags_arr = tags_val
            .as_array()
            .ok_or_else(|| SwapError::new(10001, "NUT-10 tags must be an array"))?;
        for tag in tags_arr {
            let items = tag
                .as_array()
                .ok_or_else(|| SwapError::new(10001, "NUT-10 tag must be an array"))?;
            if items.is_empty() {
                return Err(SwapError::new(10001, "NUT-10 tag cannot be empty"));
            }
            let mut parsed = Vec::with_capacity(items.len());
            for item in items {
                let s = item
                    .as_str()
                    .ok_or_else(|| SwapError::new(10001, "NUT-10 tag values must be strings"))?;
                if s.is_empty() {
                    return Err(SwapError::new(10001, "NUT-10 tag value cannot be empty"));
                }
                parsed.push(s.to_string());
            }
            raw_tags.push(parsed);
        }
    }

    let mut seen_known = HashSet::new();
    let mut sigflag = SigFlag::SigInputs;
    let mut extra_pubkeys: Vec<XOnlyPublicKey> = Vec::new();
    let mut n_sigs_opt: Option<usize> = None;
    let mut locktime: Option<u64> = None;
    let mut refund_keys: Vec<XOnlyPublicKey> = Vec::new();
    let mut has_refund_tag = false;
    let mut n_sigs_refund_opt: Option<usize> = None;

    for tag in &raw_tags {
        let key = tag[0].as_str();
        let is_known = matches!(
            key,
            "sigflag" | "pubkeys" | "n_sigs" | "locktime" | "refund" | "n_sigs_refund"
        );
        if is_known {
            if !seen_known.insert(key) {
                return Err(SwapError::new(10001, format!("duplicate NUT-10 tag: {key}")));
            }
            if tag.len() < 2 {
                return Err(SwapError::new(10001, format!("NUT-10 tag {key} missing value")));
            }
        }
        match key {
            "sigflag" => {
                sigflag = match tag[1].as_str() {
                    "SIG_INPUTS" => SigFlag::SigInputs,
                    "SIG_ALL" => SigFlag::SigAll,
                    _ => return Err(SwapError::new(10001, "invalid sigflag")),
                };
            }
            "pubkeys" => {
                for pk_hex in &tag[1..] {
                    extra_pubkeys.push(parse_compressed_xonly(pk_hex)?);
                }
            }
            "n_sigs" => {
                let n: usize = tag[1]
                    .parse()
                    .map_err(|_| SwapError::new(10001, "invalid n_sigs"))?;
                if n == 0 {
                    return Err(SwapError::new(10001, "n_sigs must be >= 1"));
                }
                n_sigs_opt = Some(n);
            }
            "locktime" => {
                let lt: u64 = tag[1]
                    .parse()
                    .map_err(|_| SwapError::new(10001, "invalid locktime"))?;
                locktime = Some(lt);
            }
            "refund" => {
                has_refund_tag = true;
                for pk_hex in &tag[1..] {
                    refund_keys.push(parse_compressed_xonly(pk_hex)?);
                }
            }
            "n_sigs_refund" => {
                let n: usize = tag[1]
                    .parse()
                    .map_err(|_| SwapError::new(10001, "invalid n_sigs_refund"))?;
                if n == 0 {
                    return Err(SwapError::new(10001, "n_sigs_refund must be >= 1"));
                }
                n_sigs_refund_opt = Some(n);
            }
            _ => {}
        }
    }

    let mut primary_keys = Vec::new();
    let n_sigs = match kind {
        SecretKind::P2pk => {
            primary_keys.push(parse_compressed_xonly(&data)?);
            primary_keys.extend(extra_pubkeys);
            ensure_unique_xonly(&primary_keys)?;
            let req = n_sigs_opt.unwrap_or(1);
            if req > primary_keys.len() {
                return Err(SwapError::new(10001, "n_sigs exceeds pubkey count"));
            }
            req
        }
        SecretKind::Htlc => {
            let hash_bytes = hex::decode(&data)
                .map_err(|_| SwapError::new(10001, "HTLC data must be hex"))?;
            if hash_bytes.len() != 32 {
                return Err(SwapError::new(10001, "HTLC hashlock must be 32 bytes"));
            }
            primary_keys.extend(extra_pubkeys);
            ensure_unique_xonly(&primary_keys)?;
            if primary_keys.is_empty() {
                if n_sigs_opt.is_some() {
                    return Err(SwapError::new(10001, "n_sigs requires pubkeys on HTLC"));
                }
                0
            } else {
                let req = n_sigs_opt.unwrap_or(1);
                if req > primary_keys.len() {
                    return Err(SwapError::new(10001, "n_sigs exceeds HTLC pubkey count"));
                }
                req
            }
        }
    };

    ensure_unique_xonly(&refund_keys)?;
    let n_sigs_refund = if has_refund_tag {
        let req = n_sigs_refund_opt.unwrap_or(1);
        if req > refund_keys.len() {
            return Err(SwapError::new(10001, "n_sigs_refund exceeds refund key count"));
        }
        req
    } else if n_sigs_refund_opt.is_some() {
        return Err(SwapError::new(10001, "n_sigs_refund requires refund tag"));
    } else {
        0
    };

    Ok(Some(ParsedCondition {
        kind,
        data,
        raw_tags,
        sigflag,
        primary_keys,
        n_sigs,
        locktime,
        refund_keys,
        n_sigs_refund,
        has_refund_tag,
    }))
}

/// Build the NUT-11 `SIG_ALL` aggregate message string:
/// `secret_0 || C_0 || ... || amount_0 || B__0 || ... [|| quote_id]`.
pub fn build_sig_all_message(
    inputs: &[WireProof],
    outputs: &[WireBlindedMessage],
    quote_id: Option<&str>,
) -> String {
    let mut msg = String::new();
    for inp in inputs {
        msg.push_str(&inp.secret);
        msg.push_str(&inp.c);
    }
    for out in outputs {
        msg.push_str(&out.amount.to_string());
        msg.push_str(&out.b_blinded);
    }
    if let Some(q) = quote_id {
        msg.push_str(q);
    }
    msg
}

fn count_unique_valid_signers(
    msg_bytes: &[u8],
    allowed_keys: &[XOnlyPublicKey],
    sig_hexes: &[String],
) -> usize {
    let secp = Secp256k1::verification_only();
    let digest: [u8; 32] = Sha256::digest(msg_bytes).into();
    let msg = Message::from_digest(digest);

    let mut matched_keys: HashSet<[u8; 32]> = HashSet::new();
    for sig_hex in sig_hexes {
        let Ok(sig_bytes) = hex::decode(sig_hex) else {
            continue;
        };
        let Ok(sig) = SchnorrSignature::from_slice(&sig_bytes) else {
            continue;
        };
        for key in allowed_keys {
            if secp.verify_schnorr(&sig, &msg, key).is_ok() {
                matched_keys.insert(key.serialize());
                break;
            }
        }
    }
    matched_keys.len()
}

pub fn verify_htlc_preimage(hashlock_hex: &str, preimage_hex: &str) -> bool {
    let Ok(expected) = hex::decode(hashlock_hex) else {
        return false;
    };
    let Ok(preimage_bytes) = hex::decode(preimage_hex) else {
        return false;
    };
    if expected.len() != 32 || preimage_bytes.len() != 32 {
        return false;
    }
    let actual: [u8; 32] = Sha256::digest(&preimage_bytes).into();
    actual.as_slice() == expected.as_slice()
}

fn verify_one_condition(
    cond: &ParsedCondition,
    witness_str: Option<&str>,
    msg_bytes: &[u8],
    now_unix: u64,
) -> Result<(), SwapError> {
    let expired = cond.locktime.map(|lt| now_unix > lt).unwrap_or(false);

    // Anyone-can-spend if locktime expired and no refund tag is set.
    if expired && !cond.has_refund_tag {
        return Ok(());
    }

    let witness: WitnessJson = match witness_str {
        Some(raw) => serde_json::from_str(raw)
            .map_err(|_| SwapError::new(10001, "malformed witness JSON"))?,
        None => {
            return Err(SwapError::new(10001, "witness required"))
        }
    };

    // 1. Primary (receiver / locktime) pathway: always open.
    let primary_ok = match cond.kind {
        SecretKind::P2pk => {
            count_unique_valid_signers(
                msg_bytes,
                &cond.primary_keys,
                &witness.signatures,
            ) >= cond.n_sigs
        }
        SecretKind::Htlc => {
            let preimage_ok = witness
                .preimage
                .as_deref()
                .map(|p| verify_htlc_preimage(&cond.data, p))
                .unwrap_or(false);
            if !preimage_ok {
                false
            } else if cond.n_sigs == 0 {
                true
            } else {
                count_unique_valid_signers(
                    msg_bytes,
                    &cond.primary_keys,
                    &witness.signatures,
                ) >= cond.n_sigs
            }
        }
    };
    if primary_ok {
        return Ok(());
    }

    // 2. Refund pathway: open only after expiry (`now > locktime`).
    if expired && cond.has_refund_tag {
        let refund_ok = count_unique_valid_signers(
            msg_bytes,
            &cond.refund_keys,
            &witness.signatures,
        ) >= cond.n_sigs_refund;
        if refund_ok {
            return Ok(());
        }
    }

    Err(SwapError::new(10001, "spending conditions not satisfied"))
}

/// Verify NUT-10/11/14 spending conditions for a swap or melt request.
pub fn verify_spending_conditions(
    inputs: &[WireProof],
    outputs: &[WireBlindedMessage],
    quote_id: Option<&str>,
    now_unix: u64,
) -> Result<(), SwapError> {
    let mut parsed = Vec::with_capacity(inputs.len());
    let mut any_sig_all = false;
    for inp in inputs {
        let cond = parse_nut10_secret(&inp.secret)?;
        if let Some(ref c) = cond {
            if c.sigflag == SigFlag::SigAll {
                any_sig_all = true;
            }
        }
        parsed.push(cond);
    }

    if any_sig_all {
        let first = parsed
            .first()
            .and_then(|c| c.as_ref())
            .ok_or_else(|| SwapError::new(10001, "SIG_ALL requires all inputs to match"))?;
        for maybe_c in &parsed[1..] {
            let c = maybe_c
                .as_ref()
                .ok_or_else(|| SwapError::new(10001, "cannot mix plain and SIG_ALL inputs"))?;
            if c.kind != first.kind || c.data != first.data || c.raw_tags != first.raw_tags {
                return Err(SwapError::new(
                    10001,
                    "all SIG_ALL inputs must share identical kind, data, and tags",
                ));
            }
        }
        let msg = build_sig_all_message(inputs, outputs, quote_id);
        verify_one_condition(first, inputs[0].witness.as_deref(), msg.as_bytes(), now_unix)
    } else {
        for (inp, maybe_c) in inputs.iter().zip(parsed.iter()) {
            if let Some(cond) = maybe_c {
                verify_one_condition(
                    cond,
                    inp.witness.as_deref(),
                    inp.secret.as_bytes(),
                    now_unix,
                )?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use secp256k1::{Keypair, SecretKey};

    fn keypair_from_byte(b: u8) -> (Keypair, String) {
        let secp = Secp256k1::new();
        let sk = SecretKey::from_slice(&[b; 32]).expect("sk");
        let kp = Keypair::from_secret_key(&secp, &sk);
        let pub_hex = hex::encode(PublicKey::from_secret_key(&secp, &sk).serialize());
        (kp, pub_hex)
    }

    fn sign_msg(kp: &Keypair, msg: &[u8]) -> String {
        let secp = Secp256k1::new();
        let digest: [u8; 32] = Sha256::digest(msg).into();
        let sig = secp.sign_schnorr_no_aux_rand(&Message::from_digest(digest), kp);
        hex::encode(sig.as_ref())
    }

    #[test]
    fn p2pk_multisig_dedup_and_locktime_refund() {
        let (kp1, pk1) = keypair_from_byte(1);
        let (kp2, pk2) = keypair_from_byte(2);
        let (kp_ref, pk_ref) = keypair_from_byte(9);

        let secret = format!(
            r#"["P2PK",{{"nonce":"aa","data":"{pk1}","tags":[["pubkeys","{pk2}"],["n_sigs","2"],["locktime","1000"],["refund","{pk_ref}"]]}}]"#
        );
        let s1 = sign_msg(&kp1, secret.as_bytes());
        let s2 = sign_msg(&kp2, secret.as_bytes());
        let s_ref = sign_msg(&kp_ref, secret.as_bytes());

        // Duplicate signature from kp1 alone must NOT satisfy 2-of-2!
        let bad_dup = WireProof {
            amount: 4,
            id: "01aa".into(),
            secret: secret.clone(),
            c: "02".into(),
            witness: Some(format!(r#"{{"signatures":["{s1}","{s1}"]}}"#)),
        };
        assert!(verify_spending_conditions(&[bad_dup], &[], None, 500).is_err());

        // 2 distinct valid signers pass before locktime.
        let good_2of2 = WireProof {
            amount: 4,
            id: "01aa".into(),
            secret: secret.clone(),
            c: "02".into(),
            witness: Some(format!(r#"{{"signatures":["{s1}","{s2}"]}}"#)),
        };
        assert!(verify_spending_conditions(&[good_2of2], &[], None, 500).is_ok());

        // Refund key rejected at now == locktime (1000 <= 1000 is still active!), accepted at 1001.
        let refund_proof = WireProof {
            amount: 4,
            id: "01aa".into(),
            secret: secret.clone(),
            c: "02".into(),
            witness: Some(format!(r#"{{"signatures":["{s_ref}"]}}"#)),
        };
        assert!(verify_spending_conditions(&[refund_proof.clone()], &[], None, 1000).is_err());
        assert!(verify_spending_conditions(&[refund_proof], &[], None, 1001).is_ok());

        // Duplicate pubkey (even with flipped 02/03 parity) is rejected as malformed.
        let flipped = if pk1.starts_with("02") {
            format!("03{}", &pk1[2..])
        } else {
            format!("02{}", &pk1[2..])
        };
        let dup_pk_secret = format!(
            r#"["P2PK",{{"nonce":"bb","data":"{pk1}","tags":[["pubkeys","{flipped}"],["n_sigs","2"]]}}]"#
        );
        assert!(parse_nut10_secret(&dup_pk_secret).is_err());
    }

    #[test]
    fn sig_all_binds_outputs_and_melt_quote_id() {
        let (kp1, pk1) = keypair_from_byte(3);
        let secret = format!(
            r#"["P2PK",{{"nonce":"cc","data":"{pk1}","tags":[["sigflag","SIG_ALL"]]}}]"#
        );
        let inputs = vec![WireProof {
            amount: 8,
            id: "01aa".into(),
            secret: secret.clone(),
            c: "02cccccccc".into(),
            witness: None,
        }];
        let outputs = vec![WireBlindedMessage {
            amount: 0,
            id: "01aa".into(),
            b_blinded: "03bbbbbbbb".into(),
        }];
        let msg = build_sig_all_message(&inputs, &outputs, Some("quote-42"));
        let sig = sign_msg(&kp1, msg.as_bytes());

        let mut signed_inputs = inputs;
        signed_inputs[0].witness = Some(format!(r#"{{"signatures":["{sig}"]}}"#));

        // Matches exact outputs + quote_id.
        assert!(verify_spending_conditions(&signed_inputs, &outputs, Some("quote-42"), 500).is_ok());
        // Tampered quote_id fails.
        assert!(verify_spending_conditions(&signed_inputs, &outputs, Some("quote-99"), 500).is_err());
        // Tampered output amount fails.
        let mut tampered_out = outputs;
        tampered_out[0].amount = 8;
        assert!(verify_spending_conditions(&signed_inputs, &tampered_out, Some("quote-42"), 500).is_err());
    }

    #[test]
    fn htlc_official_preimage_vector_and_refund() {
        let preimage = "0000000000000000000000000000000000000000000000000000000000000001";
        let hashlock = "ec4916dd28fc4c10d78e287ca5d9cc51ee1ae73cbfde08c6b37324cbfaac8bc5";
        assert!(verify_htlc_preimage(hashlock, preimage));

        let (kp_ref, pk_ref) = keypair_from_byte(7);
        let secret = format!(
            r#"["HTLC",{{"nonce":"dd","data":"{hashlock}","tags":[["locktime","2000"],["refund","{pk_ref}"]]}}]"#
        );

        // Keyless HTLC spends on preimage alone before locktime.
        let preimage_spend = WireProof {
            amount: 4,
            id: "01aa".into(),
            secret: secret.clone(),
            c: "02aa".into(),
            witness: Some(format!(r#"{{"preimage":"{preimage}"}}"#)),
        };
        assert!(verify_spending_conditions(&[preimage_spend], &[], None, 1000).is_ok());

        // Refund spends after locktime without a preimage.
        let s_ref = sign_msg(&kp_ref, secret.as_bytes());
        let refund_spend = WireProof {
            amount: 4,
            id: "01aa".into(),
            secret,
            c: "02aa".into(),
            witness: Some(format!(r#"{{"signatures":["{s_ref}"]}}"#)),
        };
        assert!(verify_spending_conditions(&[refund_spend.clone()], &[], None, 2000).is_err());
        assert!(verify_spending_conditions(&[refund_spend], &[], None, 2001).is_ok());
    }

    #[test]
    fn official_tests_11_sig_all_swap_and_melt_vectors() {
        let swap_input = WireProof {
            amount: 2,
            id: "00bfa73302d12ffd".into(),
            secret: r#"["P2PK",{"nonce":"c7f280eb55c1e8564e03db06973e94bc9b666d9e1ca42ad278408fe625950303","data":"030d8acedfe072c9fa449a1efe0817157403fbec460d8e79f957966056e5dd76c1","tags":[["sigflag","SIG_ALL"]]}]"#.into(),
            c: "02c97ee3d1db41cf0a3ddb601724be8711a032950811bf326f8219c50c4808d3cd".into(),
            witness: Some(r#"{"signatures":["ce017ca25b1b97df2f72e4b49f69ac26a240ce14b3690a8fe619d41ccc42d3c1282e073f85acd36dc50011638906f35b56615f24e4d03e8effe8257f6a808538"]}"#.into()),
        };
        let swap_output = WireBlindedMessage {
            amount: 2,
            id: "00bfa73302d12ffd".into(),
            b_blinded: "038ec853d65ae1b79b5cdbc2774150b2cb288d6d26e12958a16fb33c32d9a86c39".into(),
        };
        let swap_msg = build_sig_all_message(&[swap_input.clone()], &[swap_output.clone()], None);
        assert_eq!(
            hex::encode(Sha256::digest(swap_msg.as_bytes())),
            "de7f9e3ca0fcc5ed3258fcf83dbf1be7fa78a5ed6da7bf2aa60d61e9dc6eb09a"
        );
        assert!(verify_spending_conditions(&[swap_input], &[swap_output], None, 0).is_ok());

        let melt_input = WireProof {
            amount: 2,
            id: "00bfa73302d12ffd".into(),
            secret: r#"["P2PK",{"nonce":"bbf9edf441d17097e39f5095a3313ba24d3055ab8a32f758ff41c10d45c4f3de","data":"029116d32e7da635c8feeb9f1f4559eb3d9b42d400f9d22a64834d89cde0eb6835","tags":[["sigflag","SIG_ALL"]]}]"#.into(),
            c: "02a9d461ff36448469dccf828fa143833ae71c689886ac51b62c8d61ddaa10028b".into(),
            witness: Some(r#"{"signatures":["478224fbe715e34f78cb33451db6fcf8ab948afb8bd04ff1a952c92e562ac0f7c1cb5e61809410635be0aa94d0448f7f7959bd5762cc3802b0a00ff58b2da747"]}"#.into()),
        };
        let melt_output = WireBlindedMessage {
            amount: 0,
            id: "00bfa73302d12ffd".into(),
            b_blinded: "038ec853d65ae1b79b5cdbc2774150b2cb288d6d26e12958a16fb33c32d9a86c39".into(),
        };
        let quote = "cF8911fzT88aEi1d-6boZZkq5lYxbUSVs-HbJxK0";
        let melt_msg = build_sig_all_message(&[melt_input.clone()], &[melt_output.clone()], Some(quote));
        assert_eq!(
            hex::encode(Sha256::digest(melt_msg.as_bytes())),
            "9efa1067cc7dc870f4074f695115829c3cd817a6866c3b84e9814adf3c3cf262"
        );
        assert!(verify_spending_conditions(&[melt_input], &[melt_output], Some(quote), 0).is_ok());
    }
}
