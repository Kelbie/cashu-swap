use std::collections::BTreeMap;

use secp256k1::PublicKey;

use crate::dhke::{create_dleq, verify_proof};
use crate::keyset::Keyset;
use crate::swap::{
    WireBlindSignature, WireBlindSignatureDleq, WireBlindedMessage,
    WireProof,
};

/// Public-only view of a keyset exposed across the Signatory boundary.
/// No private signing keys ever leave the Signatory.
#[derive(Debug, Clone)]
pub struct PublicKeyset {
    pub id: String,
    pub unit: String,
    pub active: bool,
    pub input_fee_ppk: u64,
    pub final_expiry: Option<u64>,
    pub public_keys: BTreeMap<u64, PublicKey>,
}

impl From<&Keyset> for PublicKeyset {
    fn from(ks: &Keyset) -> Self {
        Self {
            id: ks.id.clone(),
            unit: ks.unit.clone(),
            active: ks.active,
            input_fee_ppk: ks.input_fee_ppk,
            final_expiry: ks.final_expiry,
            public_keys: ks.public_keys.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SignatoryError {
    UnknownKeyset(String),
    UnknownAmount(u64),
    KeysetExpired(String),
    InvalidBlindedMessage(String),
    InvalidProof(String),
}

/// Isolation boundary separating secret signing keys from the HTTP Mint.
/// Mirrors `cdk-signatory`: no method ever returns a `SecretKey`.
pub trait Signatory: Send + Sync {
    /// Return public keysets and metadata only.
    fn public_keysets(&self) -> Vec<PublicKeyset>;

    /// Blind-sign outputs with mandatory NUT-12 DLEQ proofs.
    /// Rejects unknown/expired keysets and unknown amounts; the caller
    /// enforces active-keyset policy so in-flight requests can finish
    /// across a rotation boundary.
    fn blind_sign(
        &self,
        messages: &[WireBlindedMessage],
        now_unix: u64,
    ) -> Result<Vec<WireBlindSignature>, SignatoryError>;

    /// Verify that a proof's `C` matches `k * hash_to_curve(secret)`.
    /// Lives on the Signatory because checking `C` requires private `k`.
    /// Ignores P2PK/HTLC witnesses, which the Mint validates separately.
    fn verify_proof(&self, proof: &WireProof) -> Result<(), SignatoryError>;
}

/// In-process Signatory implementation holding secret keysets internally.
pub struct InMemorySignatory {
    keysets: Vec<Keyset>,
}

impl InMemorySignatory {
    pub fn new(keysets: Vec<Keyset>) -> Self {
        Self { keysets }
    }

    fn find(&self, id: &str) -> Result<&Keyset, SignatoryError> {
        self.keysets
            .iter()
            .find(|ks| ks.id == id)
            .ok_or_else(|| SignatoryError::UnknownKeyset(id.to_string()))
    }
}

impl Signatory for InMemorySignatory {
    fn public_keysets(&self) -> Vec<PublicKeyset> {
        self.keysets.iter().map(PublicKeyset::from).collect()
    }

    fn blind_sign(
        &self,
        messages: &[WireBlindedMessage],
        now_unix: u64,
    ) -> Result<Vec<WireBlindSignature>, SignatoryError> {
        let mut out = Vec::with_capacity(messages.len());
        for msg in messages {
            let ks = self.find(&msg.id)?;
            if ks.final_expiry.is_some_and(|exp| now_unix >= exp) {
                return Err(SignatoryError::KeysetExpired(ks.id.clone()));
            }
            let sk = ks
                .private_keys
                .get(&msg.amount)
                .ok_or(SignatoryError::UnknownAmount(msg.amount))?;
            let raw_b = hex::decode(&msg.b_blinded).map_err(|_| {
                SignatoryError::InvalidBlindedMessage(msg.b_blinded.clone())
            })?;
            let b_point = PublicKey::from_slice(&raw_b).map_err(|_| {
                SignatoryError::InvalidBlindedMessage(msg.b_blinded.clone())
            })?;
            let (c_blind, dleq) = create_dleq(&b_point, sk).map_err(|_| {
                SignatoryError::InvalidBlindedMessage(msg.b_blinded.clone())
            })?;
            out.push(WireBlindSignature {
                amount: msg.amount,
                id: ks.id.clone(),
                c_blinded: hex::encode(c_blind.serialize()),
                dleq: Some(WireBlindSignatureDleq {
                    e: hex::encode(dleq.e),
                    s: hex::encode(dleq.s),
                }),
            });
        }
        Ok(out)
    }

    fn verify_proof(&self, proof: &WireProof) -> Result<(), SignatoryError> {
        let ks = self.find(&proof.id)?;
        let sk = ks
            .private_keys
            .get(&proof.amount)
            .ok_or(SignatoryError::UnknownAmount(proof.amount))?;
        let raw_c = hex::decode(&proof.c)
            .map_err(|_| SignatoryError::InvalidProof("bad C hex".into()))?;
        let c_point = PublicKey::from_slice(&raw_c)
            .map_err(|_| SignatoryError::InvalidProof("bad C point".into()))?;
        let ok = verify_proof(proof.secret.as_bytes(), &c_point, sk)
            .map_err(|_| SignatoryError::InvalidProof("dhke error".into()))?;
        if !ok {
            return Err(SignatoryError::InvalidProof("bad signature".into()));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dhke::{blind_message, unblind_signature};
    use secp256k1::SecretKey;

    #[test]
    fn signatory_isolates_keys_signs_and_verifies_round_trip() {
        let ks = Keyset::derive_deterministic(
            b"ch11-signatory-seed",
            "sat",
            4,
            0,
            Some(2_000_000_000),
        );
        let pubkey_8 = ks.public_keys[&8];
        let ks_id = ks.id.clone();
        let sig = InMemorySignatory::new(vec![ks]);

        // Public view exposes metadata and public keys only.
        let pubs = sig.public_keysets();
        assert_eq!(pubs.len(), 1);
        assert_eq!(pubs[0].public_keys[&8], pubkey_8);

        let r = SecretKey::from_slice(&[0x11; 32]).unwrap();
        let secret = "ch11-secret-01";
        let b_ = blind_message(secret.as_bytes(), &r).unwrap();
        let msg = WireBlindedMessage {
            amount: 8,
            id: ks_id.clone(),
            b_blinded: hex::encode(b_.serialize()),
        };

        // Expired timestamp is rejected by signatory.
        assert_eq!(
            sig.blind_sign(&[msg.clone()], 2_000_000_000),
            Err(SignatoryError::KeysetExpired(ks_id.clone()))
        );

        let sigs = sig.blind_sign(&[msg], 1_700_000_000).unwrap();
        assert!(sigs[0].dleq.is_some());
        let c_blind =
            PublicKey::from_slice(&hex::decode(&sigs[0].c_blinded).unwrap())
                .unwrap();
        let c = unblind_signature(&c_blind, &r, &pubkey_8).unwrap();

        let proof = WireProof {
            amount: 8,
            id: ks_id,
            secret: secret.to_string(),
            c: hex::encode(c.serialize()),
            witness: None,
        };
        assert_eq!(sig.verify_proof(&proof), Ok(()));

        // Tampered secret fails verification.
        let mut bad = proof;
        bad.secret = "tampered".to_string();
        assert!(matches!(
            sig.verify_proof(&bad),
            Err(SignatoryError::InvalidProof(_))
        ));
    }
}
