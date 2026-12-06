use std::collections::BTreeMap;

use secp256k1::{PublicKey, Secp256k1, SecretKey};
use sha2::{Digest, Sha256};

use crate::http::json_escape;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KeysetError {
    UnknownKeyset(String),
    FeeOverflow,
    InvalidPublicKey(String),
}

/// Derive a deprecated NUT-02 V1 keyset ID (`00` + first 7 bytes of SHA-256 over raw 33-byte pubkeys).
pub fn derive_keyset_id_v1(keys: &BTreeMap<u64, PublicKey>) -> String {
    let mut hasher = Sha256::new();
    for pubkey in keys.values() {
        hasher.update(pubkey.serialize());
    }
    let digest = hasher.finalize();
    format!("00{}", hex::encode(&digest[..7]))
}

/// Derive a NUT-02 V2 keyset ID (`01` + full 32-byte SHA-256 over the UTF-8 metadata preimage).
pub fn derive_keyset_id_v2(
    keys: &BTreeMap<u64, PublicKey>,
    unit: &str,
    input_fee_ppk: u64,
    final_expiry: Option<u64>,
) -> String {
    let mut preimage = String::new();
    for (idx, (amount, pubkey)) in keys.iter().enumerate() {
        if idx > 0 {
            preimage.push(',');
        }
        preimage.push_str(&amount.to_string());
        preimage.push(':');
        preimage.push_str(&hex::encode(pubkey.serialize()));
    }
    preimage.push_str("|unit:");
    preimage.push_str(&unit.to_ascii_lowercase());
    if input_fee_ppk > 0 {
        preimage.push_str("|input_fee_ppk:");
        preimage.push_str(&input_fee_ppk.to_string());
    }
    if let Some(expiry) = final_expiry.filter(|&e| e > 0) {
        preimage.push_str("|final_expiry:");
        preimage.push_str(&expiry.to_string());
    }
    let digest = Sha256::digest(preimage.as_bytes());
    format!("01{}", hex::encode(digest))
}

/// Exact integer input fee formula from NUT-02: `(sum(input_fee_ppk) + 999) / 1000`.
/// Accumulates in `u128` so valid `u64` rates (including `u64::MAX`) do not overflow.
pub fn calculate_input_fee(
    input_keyset_ids: &[&str],
    fee_lookup: &BTreeMap<String, u64>,
) -> Result<u64, KeysetError> {
    let mut sum_ppk: u128 = 0;
    for &id in input_keyset_ids {
        let ppk = fee_lookup
            .get(id)
            .copied()
            .ok_or_else(|| KeysetError::UnknownKeyset(id.to_string()))?;
        sum_ppk = sum_ppk
            .checked_add(u128::from(ppk))
            .ok_or(KeysetError::FeeOverflow)?;
    }
    if sum_ppk == 0 {
        return Ok(0);
    }
    let fee = sum_ppk
        .checked_add(999)
        .map(|v| v / 1000)
        .ok_or(KeysetError::FeeOverflow)?;
    u64::try_from(fee).map_err(|_| KeysetError::FeeOverflow)
}

/// A Mint keyset pairing denomination signing keys with NUT-02 metadata.
#[derive(Debug, Clone)]
pub struct Keyset {
    pub id: String,
    pub unit: String,
    pub active: bool,
    pub input_fee_ppk: u64,
    pub final_expiry: Option<u64>,
    pub public_keys: BTreeMap<u64, PublicKey>,
    pub private_keys: BTreeMap<u64, SecretKey>,
}

impl Keyset {
    /// Deterministically derive a keyset for powers of two `1, 2, ..., 2^(max_order - 1)`.
    /// Normalizes `final_expiry == Some(0)` to `None` to match NUT-02 V2 hashing.
    pub fn derive_deterministic(
        seed: &[u8],
        unit: &str,
        max_order: u32,
        input_fee_ppk: u64,
        final_expiry: Option<u64>,
    ) -> Self {
        let secp = Secp256k1::new();
        let mut public_keys = BTreeMap::new();
        let mut private_keys = BTreeMap::new();
        let normalized_expiry = final_expiry.filter(|&e| e > 0);

        for order in 0..max_order {
            let amount = 1u64 << order;
            let mut hasher = Sha256::new();
            hasher.update(seed);
            hasher.update(b":");
            hasher.update(unit.as_bytes());
            hasher.update(b":");
            hasher.update(amount.to_be_bytes());
            let digest = hasher.finalize();
            let sk = SecretKey::from_slice(&digest).expect("SHA-256 digest is valid secp256k1 key");
            let pk = PublicKey::from_secret_key(&secp, &sk);
            private_keys.insert(amount, sk);
            public_keys.insert(amount, pk);
        }

        let id = derive_keyset_id_v2(&public_keys, unit, input_fee_ppk, normalized_expiry);
        Self {
            id,
            unit: unit.to_ascii_lowercase(),
            active: true,
            input_fee_ppk,
            final_expiry: normalized_expiry,
            public_keys,
            private_keys,
        }
    }

    /// Serialize metadata-only entry for `GET /v1/keysets`.
    pub fn to_keyset_info_json(&self) -> String {
        let expiry_part = match self.final_expiry.filter(|&ts| ts > 0) {
            Some(ts) => format!(r#","final_expiry":{ts}"#),
            None => String::new(),
        };
        format!(
            r#"{{"id":"{}","unit":"{}","active":{},"input_fee_ppk":{}{}}}"#,
            json_escape(&self.id),
            json_escape(&self.unit),
            self.active,
            self.input_fee_ppk,
            expiry_part,
        )
    }

    /// Serialize full keyset entry (with `keys`) for `GET /v1/keys` and `GET /v1/keys/{id}`.
    pub fn to_keys_entry_json(&self) -> String {
        let mut keys_json = String::from("{");
        for (idx, (amount, pk)) in self.public_keys.iter().enumerate() {
            if idx > 0 {
                keys_json.push(',');
            }
            keys_json.push_str(&format!(
                r#""{}":"{}""#,
                amount,
                hex::encode(pk.serialize())
            ));
        }
        keys_json.push('}');
        let expiry_part = match self.final_expiry.filter(|&ts| ts > 0) {
            Some(ts) => format!(r#","final_expiry":{ts}"#),
            None => String::new(),
        };
        format!(
            r#"{{"id":"{}","unit":"{}","active":{},"input_fee_ppk":{}{},"keys":{}}}"#,
            json_escape(&self.id),
            json_escape(&self.unit),
            self.active,
            self.input_fee_ppk,
            expiry_part,
            keys_json,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn official_four_keys() -> BTreeMap<u64, PublicKey> {
        let raw = [
            (
                1u64,
                "03a40f20667ed53513075dc51e715ff2046cad64eb68960632269ba7f0210e38bc",
            ),
            (
                2u64,
                "03fd4ce5a16b65576145949e6f99f445f8249fee17c606b688b504a849cdc452de",
            ),
            (
                4u64,
                "02648eccfa4c026960966276fa5a4cae46ce0fd432211a4f449bf84f13aa5f8303",
            ),
            (
                8u64,
                "02fdfd6796bfeac490cbee12f778f867f0a2c68f6508d17c649759ea0dc3547528",
            ),
        ];
        raw.into_iter()
            .map(|(amt, hex_pk)| {
                let bytes = hex::decode(hex_pk).expect("valid hex");
                let pk = PublicKey::from_slice(&bytes).expect("valid compressed pubkey");
                (amt, pk)
            })
            .collect()
    }

    #[test]
    fn nut02_official_v1_and_v2_vectors() {
        let keys = official_four_keys();

        // Official NUT-02 tests/02-tests.md V1 vector 1
        assert_eq!(derive_keyset_id_v1(&keys), "00456a94ab4e1c46");

        // Official NUT-02 tests/02-tests.md V2 vector 1
        assert_eq!(
            derive_keyset_id_v2(&keys, "sat", 100, Some(2059210353)),
            "015ba18a8adcd02e715a58358eb618da4a4b3791151a4bee5e968bb88406ccf76a"
        );
        // Unit capitalization is normalized to lowercase.
        assert_eq!(
            derive_keyset_id_v2(&keys, "SAT", 100, Some(2059210353)),
            "015ba18a8adcd02e715a58358eb618da4a4b3791151a4bee5e968bb88406ccf76a"
        );
        // Zero fee and zero expiry are omitted identically to None.
        assert_eq!(
            derive_keyset_id_v2(&keys, "sat", 0, Some(0)),
            derive_keyset_id_v2(&keys, "sat", 0, None)
        );
        // Keyset builder normalizes Some(0) expiry to None so it is never serialized as 0.
        let ks = Keyset::derive_deterministic(b"zero-exp-test", "sat", 4, 0, Some(0));
        assert_eq!(ks.final_expiry, None);
        assert!(!ks.to_keyset_info_json().contains("final_expiry"));
    }

    #[test]
    fn integer_input_fee_rounding() {
        let mut fees = BTreeMap::new();
        fees.insert("ks_free".to_string(), 0);
        fees.insert("ks_100".to_string(), 100);
        fees.insert("ks_200".to_string(), 200);
        fees.insert("ks_250".to_string(), 250);
        fees.insert("ks_max".to_string(), u64::MAX);

        assert_eq!(calculate_input_fee(&[], &fees), Ok(0));
        assert_eq!(calculate_input_fee(&["ks_free", "ks_free"], &fees), Ok(0));
        // 3 inputs @ 100 ppk = 300 ppk -> 1 sat
        assert_eq!(
            calculate_input_fee(&["ks_100", "ks_100", "ks_100"], &fees),
            Ok(1)
        );
        // 5 inputs @ 200 ppk = 1000 ppk -> 1 sat; 6 inputs = 1200 ppk -> 2 sat
        assert_eq!(calculate_input_fee(&["ks_200"; 5], &fees), Ok(1));
        assert_eq!(calculate_input_fee(&["ks_200"; 6], &fees), Ok(2));
        // Mixed keysets: round up once over the sum (200 + 250 = 450 ppk -> 1 sat)
        assert_eq!(
            calculate_input_fee(&["ks_100", "ks_100", "ks_250"], &fees),
            Ok(1)
        );
        // u128 accumulation handles u64::MAX without spurious overflow.
        assert_eq!(
            calculate_input_fee(&["ks_max"], &fees),
            Ok(((u128::from(u64::MAX) + 999) / 1000) as u64)
        );
        assert_eq!(
            calculate_input_fee(&["unknown"], &fees),
            Err(KeysetError::UnknownKeyset("unknown".to_string()))
        );
    }
}
