use hmac::{Hmac, Mac};
use secp256k1::{PublicKey, Scalar, SecretKey, SECP256K1};
use sha2::{Digest, Sha256};

type HmacSha256 = Hmac<Sha256>;

pub const DOMAIN_SEPARATOR: &[u8; 28] = b"Secp256k1_HashToCurve_Cashu_";
pub const DLEQ_NONCE_DST: &[u8; 15] = b"Cashu_DLEQ_R_v1";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DhkeError {
    NoValidPoint,
    InvalidScalar,
    InvalidPoint,
    NonceDerivationFailed,
    InvalidDleq,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlindSignatureDleq {
    pub e: [u8; 32],
    pub s: [u8; 32],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProofDleq {
    pub e: [u8; 32],
    pub s: [u8; 32],
    pub r: [u8; 32],
}

/// NUT-00 `hash_to_curve(x)`: maps arbitrary bytes to an even-y secp256k1 point `Y`.
pub fn hash_to_curve(message: &[u8]) -> Result<PublicKey, DhkeError> {
    let mut hasher = Sha256::new();
    hasher.update(DOMAIN_SEPARATOR);
    hasher.update(message);
    let msg_hash = hasher.finalize();

    for counter in 0u32..65_536 {
        let mut h = Sha256::new();
        h.update(msg_hash);
        h.update(counter.to_le_bytes());
        let digest = h.finalize();

        let mut candidate = [0u8; 33];
        candidate[0] = 0x02;
        candidate[1..].copy_from_slice(&digest);
        if let Ok(pk) = PublicKey::from_slice(&candidate) {
            return Ok(pk);
        }
    }
    Err(DhkeError::NoValidPoint)
}

/// Alice blinds a secret byte slice: `B_ = hash_to_curve(secret) + r · G`.
pub fn blind_message(secret_bytes: &[u8], r: &SecretKey) -> Result<PublicKey, DhkeError> {
    let y = hash_to_curve(secret_bytes)?;
    let r_g = PublicKey::from_secret_key(SECP256K1, r);
    y.combine(&r_g).map_err(|_| DhkeError::InvalidPoint)
}

/// Bob blind-signs Alice's blinded message: `C_ = k · B_`.
pub fn sign_blinded_message(b_blind: &PublicKey, k: &SecretKey) -> Result<PublicKey, DhkeError> {
    b_blind
        .mul_tweak(SECP256K1, &Scalar::from(*k))
        .map_err(|_| DhkeError::InvalidPoint)
}

/// Alice unblinds Bob's signature: `C = C_ - r · K`.
pub fn unblind_signature(
    c_blind: &PublicKey,
    r: &SecretKey,
    mint_pubkey: &PublicKey,
) -> Result<PublicKey, DhkeError> {
    let r_k = mint_pubkey
        .mul_tweak(SECP256K1, &Scalar::from(*r))
        .map_err(|_| DhkeError::InvalidPoint)?;
    let neg_r_k = r_k.negate(SECP256K1);
    c_blind.combine(&neg_r_k).map_err(|_| DhkeError::InvalidPoint)
}

/// Bob verifies a redeemed coin `(secret_bytes, c)`: `k · hash_to_curve(secret_bytes) == C`.
pub fn verify_proof(secret_bytes: &[u8], c: &PublicKey, k: &SecretKey) -> Result<bool, DhkeError> {
    let y = hash_to_curve(secret_bytes)?;
    let expected = y
        .mul_tweak(SECP256K1, &Scalar::from(*k))
        .map_err(|_| DhkeError::InvalidPoint)?;
    Ok(expected == *c)
}

/// NUT-12 `hash_e(R1, R2, A, C')`: SHA-256 over concatenated 130-char lowercase uncompressed hex.
pub fn hash_e(points: &[PublicKey; 4]) -> [u8; 32] {
    let mut ascii_hex = String::with_capacity(4 * 130);
    for pk in points {
        ascii_hex.push_str(&hex::encode(pk.serialize_uncompressed()));
    }
    Sha256::digest(ascii_hex.as_bytes()).into()
}

/// NUT-12 deterministic DLEQ nonce via rejection-sampled HMAC-SHA256.
pub fn derive_dleq_nonce(
    mint_key: &SecretKey,
    mint_pubkey: &PublicKey,
    b_blind: &PublicKey,
    c_blind: &PublicKey,
) -> Result<SecretKey, DhkeError> {
    let mut base = Vec::with_capacity(15 + 3 * 65 + 1);
    base.extend_from_slice(DLEQ_NONCE_DST);
    base.extend_from_slice(&mint_pubkey.serialize_uncompressed());
    base.extend_from_slice(&b_blind.serialize_uncompressed());
    base.extend_from_slice(&c_blind.serialize_uncompressed());

    for ctr in 0u8..=u8::MAX {
        let mut mac =
            HmacSha256::new_from_slice(&mint_key.secret_bytes()).expect("HMAC accepts any key");
        mac.update(&base);
        mac.update(&[ctr]);
        let bytes: [u8; 32] = mac.finalize().into_bytes().into();
        if let Ok(sk) = SecretKey::from_slice(&bytes) {
            return Ok(sk);
        }
    }
    Err(DhkeError::NonceDerivationFailed)
}

/// Bob creates a NUT-12 DLEQ proof `{e, s}` proving `C_ = k · B_` used the same `k` as `K = k · G`.
pub fn create_dleq(
    b_blind: &PublicKey,
    mint_key: &SecretKey,
) -> Result<(PublicKey, BlindSignatureDleq), DhkeError> {
    let a_pub = PublicKey::from_secret_key(SECP256K1, mint_key);
    let c_blind = sign_blinded_message(b_blind, mint_key)?;
    let r_dleq = derive_dleq_nonce(mint_key, &a_pub, b_blind, &c_blind)?;

    let r1 = PublicKey::from_secret_key(SECP256K1, &r_dleq);
    let r2 = b_blind
        .mul_tweak(SECP256K1, &Scalar::from(r_dleq))
        .map_err(|_| DhkeError::InvalidPoint)?;
    let e = hash_e(&[r1, r2, a_pub, c_blind]);
    let e_sk = SecretKey::from_slice(&e).map_err(|_| DhkeError::InvalidScalar)?;

    // s = (r_dleq + e * a) mod n
    let e_a = e_sk
        .mul_tweak(&Scalar::from(*mint_key))
        .map_err(|_| DhkeError::InvalidScalar)?;
    let s_sk = r_dleq
        .add_tweak(&Scalar::from(e_a))
        .map_err(|_| DhkeError::InvalidScalar)?;

    Ok((
        c_blind,
        BlindSignatureDleq {
            e,
            s: s_sk.secret_bytes(),
        },
    ))
}

/// Alice verifies Bob's DLEQ `{e, s}` on `(B_, C_)` against Mint public key `A`.
pub fn verify_dleq(
    b_blind: &PublicKey,
    c_blind: &PublicKey,
    dleq: &BlindSignatureDleq,
    mint_pubkey: &PublicKey,
) -> Result<bool, DhkeError> {
    let e_sk = SecretKey::from_slice(&dleq.e).map_err(|_| DhkeError::InvalidScalar)?;
    let s_sk = SecretKey::from_slice(&dleq.s).map_err(|_| DhkeError::InvalidScalar)?;

    // R1 = s · G - e · A
    let s_g = PublicKey::from_secret_key(SECP256K1, &s_sk);
    let neg_e_a = mint_pubkey
        .mul_tweak(SECP256K1, &Scalar::from(e_sk))
        .map_err(|_| DhkeError::InvalidPoint)?
        .negate(SECP256K1);
    let r1 = s_g.combine(&neg_e_a).map_err(|_| DhkeError::InvalidPoint)?;

    // R2 = s · B_ - e · C_
    let s_b = b_blind
        .mul_tweak(SECP256K1, &Scalar::from(s_sk))
        .map_err(|_| DhkeError::InvalidPoint)?;
    let neg_e_c = c_blind
        .mul_tweak(SECP256K1, &Scalar::from(e_sk))
        .map_err(|_| DhkeError::InvalidPoint)?
        .negate(SECP256K1);
    let r2 = s_b.combine(&neg_e_c).map_err(|_| DhkeError::InvalidPoint)?;

    Ok(hash_e(&[r1, r2, *mint_pubkey, *c_blind]) == dleq.e)
}

/// Carol verifies a received Proof offline by reblinding with `dleq.r`.
pub fn verify_proof_dleq(
    secret_bytes: &[u8],
    c: &PublicKey,
    dleq: &ProofDleq,
    mint_pubkey: &PublicKey,
) -> Result<bool, DhkeError> {
    let r_sk = SecretKey::from_slice(&dleq.r).map_err(|_| DhkeError::InvalidScalar)?;
    let b_blind = blind_message(secret_bytes, &r_sk)?;
    let r_a = mint_pubkey
        .mul_tweak(SECP256K1, &Scalar::from(r_sk))
        .map_err(|_| DhkeError::InvalidPoint)?;
    let c_blind = c.combine(&r_a).map_err(|_| DhkeError::InvalidPoint)?;

    verify_dleq(
        &b_blind,
        &c_blind,
        &BlindSignatureDleq {
            e: dleq.e,
            s: dleq.s,
        },
        mint_pubkey,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pk_hex(h: &str) -> PublicKey {
        PublicKey::from_slice(&hex::decode(h).unwrap()).unwrap()
    }

    fn sk_hex(h: &str) -> SecretKey {
        SecretKey::from_slice(&hex::decode(h).unwrap()).unwrap()
    }

    #[test]
    fn nut00_blind_and_sign_vectors() {
        // tests/00-tests.md Blinded message vector 1
        let x = hex::decode("d341ee4871f1f889041e63cf0d3823c713eea6aff01e80f1719f08f9e5be98f6")
            .unwrap();
        let r = sk_hex("99fce58439fc37412ab3468b73db0569322588f62fb3a49182d67e23d877824a");
        let b_ = blind_message(&x, &r).unwrap();
        assert_eq!(
            hex::encode(b_.serialize()),
            "033b1a9737a40cc3fd9b6af4b723632b76a67a36782596304612a6c2bfb5197e6d"
        );

        // tests/00-tests.md Blinded signature vector 2
        let k = sk_hex("7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f");
        let b2 = pk_hex("02a9acc1e48c25eeeb9289b5031cc57da9fe72f3fe2861d264bdc074209b107ba2");
        let c_ = sign_blinded_message(&b2, &k).unwrap();
        assert_eq!(
            hex::encode(c_.serialize()),
            "0398bc70ce8184d27ba89834d19f5199c84443c31131e48d3c1214db24247d005d"
        );
    }

    #[test]
    fn nut12_deterministic_nonce_and_proof_dleq_vectors() {
        // tests/12-tests.md Deterministic nonce vector (a = 2)
        let a = sk_hex("0000000000000000000000000000000000000000000000000000000000000002");
        let a_pub = PublicKey::from_secret_key(SECP256K1, &a);
        let b_ = pk_hex("02a9acc1e48c25eeeb9289b5031cc57da9fe72f3fe2861d264bdc074209b107ba2");
        let (c_, dleq) = create_dleq(&b_, &a).unwrap();
        assert_eq!(
            hex::encode(c_.serialize()),
            "0244eccfc7a348274458bb38044c7f3c389b3c2086c7ec18b5812d2877ab937787"
        );
        assert_eq!(
            hex::encode(dleq.e),
            "2a16ffee280aff3c429045607f9b8e0bf8b35910c44c1b20b9dfaf01b263d7b3"
        );
        assert_eq!(
            hex::encode(dleq.s),
            "9df27731238334718d120d4f74611a7c668233f988e687ac3fb188f0a34a2dab"
        );
        assert_eq!(verify_dleq(&b_, &c_, &dleq, &a_pub), Ok(true));

        // tests/12-tests.md Proof DLEQ vector (secret hashed as 64 UTF-8 ASCII bytes!)
        let g = pk_hex("0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798");
        let secret = b"daf4dd00a2b68a0858a80450f52c8a7d2ccf87d375e43e216e0c571f089f63e9";
        let c = pk_hex("024369d2d22a80ecf78f3937da9d5f30c1b9f74f0c32684d583cca0fa6a61cdcfc");
        let proof_dleq = ProofDleq {
            e: hex::decode("b31e58ac6527f34975ffab13e70a48b6d2b0d35abc4b03f0151f09ee1a9763d4")
                .unwrap()
                .try_into()
                .unwrap(),
            s: hex::decode("8fbae004c59e754d71df67e392b6ae4e29293113ddc2ec86592a0431d16306d8")
                .unwrap()
                .try_into()
                .unwrap(),
            r: hex::decode("a6d13fcd7a18442e6076f5e1e7c887ad5de40a019824bdfa9fe740d302e8d861")
                .unwrap()
                .try_into()
                .unwrap(),
        };
        assert_eq!(verify_proof_dleq(secret, &c, &proof_dleq, &g), Ok(true));
        // Wrong Mint public key must fail!
        assert_eq!(verify_proof_dleq(secret, &c, &proof_dleq, &a_pub), Ok(false));
    }

    #[test]
    fn full_bdhke_and_dleq_end_to_end() {
        let mint_key = sk_hex("1111111111111111111111111111111111111111111111111111111111111111");
        let mint_pub = PublicKey::from_secret_key(SECP256K1, &mint_key);
        let r = sk_hex("2222222222222222222222222222222222222222222222222222222222222222");
        let secret = b"64char_ascii_secret_example_for_mastering_cashu_chapter_04_test!";

        let b_ = blind_message(secret, &r).unwrap();
        let (c_, sig_dleq) = create_dleq(&b_, &mint_key).unwrap();
        assert_eq!(verify_dleq(&b_, &c_, &sig_dleq, &mint_pub), Ok(true));

        let c = unblind_signature(&c_, &r, &mint_pub).unwrap();
        assert_eq!(verify_proof(secret, &c, &mint_key), Ok(true));

        let proof_dleq = ProofDleq {
            e: sig_dleq.e,
            s: sig_dleq.s,
            r: r.secret_bytes(),
        };
        assert_eq!(verify_proof_dleq(secret, &c, &proof_dleq, &mint_pub), Ok(true));

        // Tampered `s` and zero blinding scalar must be rejected.
        let mut tampered = sig_dleq.clone();
        tampered.s[31] ^= 0x01;
        assert_eq!(verify_dleq(&b_, &c_, &tampered, &mint_pub), Ok(false));
        assert!(SecretKey::from_slice(&[0u8; 32]).is_err());
    }
}
