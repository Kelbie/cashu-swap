pub mod auth;
pub mod cache;
pub mod conditions;
pub mod dhke;
pub mod http;
pub mod keyset;
pub mod model;
pub mod nutroot;
pub mod quotes;
pub mod restore;
pub mod signatory;
pub mod store;
pub mod swap;
pub mod toy_curve;
pub mod v3;
pub mod ws;

use keyset::Keyset;
use secp256k1::{PublicKey, Secp256k1, SecretKey};
use sha2::{Digest, Sha256};

/// Static metadata and keysets for this minimal Mint instance.
#[derive(Debug, Clone)]
pub struct MintConfig {
    pub name: String,
    pub pubkey: String,
    pub version: String,
    pub description: String,
    pub motd: Option<String>,
    pub max_array_length: usize,
    pub keysets: Vec<Keyset>,
}

impl MintConfig {
    /// Deactivate existing keysets for `unit` and append a newly derived active keyset.
    pub fn rotate_keyset(
        &mut self,
        seed: &[u8],
        unit: &str,
        max_order: u32,
        input_fee_ppk: u64,
        final_expiry: Option<u64>,
    ) -> String {
        let lower_unit = unit.to_ascii_lowercase();
        for ks in &mut self.keysets {
            if ks.unit == lower_unit {
                ks.active = false;
            }
        }
        let next = Keyset::derive_deterministic(seed, &lower_unit, max_order, input_fee_ppk, final_expiry);
        let id = next.id.clone();
        self.keysets.push(next);
        id
    }
}

impl Default for MintConfig {
    fn default() -> Self {
        let secp = Secp256k1::new();
        let identity_digest = Sha256::digest(b"mastering-cashu-mint-identity-v1");
        let sk = SecretKey::from_slice(&identity_digest).expect("valid identity key");
        let pubkey = hex::encode(PublicKey::from_secret_key(&secp, &sk).serialize());

        let active_sat = Keyset::derive_deterministic(b"mastering-cashu-seed-v1", "sat", 16, 100, None);
        Self {
            name: "mastering-cashu-mint".to_string(),
            pubkey,
            version: format!("mastering-cashu/{}", env!("CARGO_PKG_VERSION")),
            description: "Minimal educational Cashu Mint from Mastering Cashu".to_string(),
            motd: Some("Educational PoC Mint — do not store real value.".to_string()),
            max_array_length: 1000,
            keysets: vec![active_sat],
        }
    }
}
