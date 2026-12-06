use std::collections::HashSet;

use secp256k1::{
    schnorr::Signature as SchnorrSig, Message, PublicKey, Scalar, SecretKey,
    XOnlyPublicKey, SECP256K1,
};
use sha2::{Digest, Sha256};

use crate::v3::{minimal_be, tagged_hash, tlv_record, V3Error};

/// BIP-341 NUMS point `H = lift_x(SHA256(G_uncompressed))`.
pub const NUMS_H_HEX: &str =
    "0250929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NutrootError {
    InvalidLeaf(String),
    InvalidTweak,
    TreeOutOfRange,
    PathTooDeep,
    CommitmentMismatch,
    CommitLeafRevealed,
    LocktimeNotReached,
    InvalidPreimage,
    UnexpectedPreimage,
    InvalidSignature,
    InvalidSlot,
    Tlv(V3Error),
}

impl From<V3Error> for NutrootError {
    fn from(e: V3Error) -> Self {
        NutrootError::Tlv(e)
    }
}

/// Encode a draft NUT-10 `after` leaf (`version=0x00, type=0x02`).
pub fn encode_after_leaf(
    n: u8,
    keys: &[PublicKey],
    time: u64,
) -> Result<Vec<u8>, NutrootError> {
    if n == 0 || usize::from(n) > keys.len() || time > ((1u64 << 53) - 1) {
        return Err(NutrootError::InvalidLeaf("invalid n or time".into()));
    }
    let mut seen_x = HashSet::with_capacity(keys.len());
    let mut keys_bytes = Vec::with_capacity(keys.len() * 33);
    for k in keys {
        let (xonly, _) = k.x_only_public_key();
        if !seen_x.insert(xonly.serialize()) {
            return Err(NutrootError::InvalidLeaf("duplicate x-coord".into()));
        }
        keys_bytes.extend_from_slice(&k.serialize());
    }
    let mut out = vec![0x00u8, 0x02u8];
    out.extend_from_slice(&tlv_record(0x02, &[n])?);
    out.extend_from_slice(&tlv_record(0x04, &keys_bytes)?);
    out.extend_from_slice(&tlv_record(0x06, &minimal_be(time))?);
    if out.len() - 1 > 512 {
        return Err(NutrootError::InvalidLeaf("leaf exceeds 512 bytes".into()));
    }
    Ok(out)
}

/// Encode a draft NUT-10 `commit` leaf (`version=0x00, type=0x04`, unspendable).
pub fn encode_commit_leaf(hash: &[u8; 32]) -> Result<Vec<u8>, NutrootError> {
    let mut out = vec![0x00u8, 0x04u8];
    out.extend_from_slice(&tlv_record(0x08, hash)?);
    Ok(out)
}

/// Hash one serialized leaf with `Cashu_NutrootLeaf`.
pub fn leaf_hash(leaf_bytes: &[u8]) -> [u8; 32] {
    tagged_hash("Cashu_NutrootLeaf", leaf_bytes)
}

/// Hash two sorted siblings with `Cashu_NutrootBranch`.
pub fn branch_hash(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
    let mut pair = [0u8; 64];
    if a <= b {
        pair[..32].copy_from_slice(a);
        pair[32..].copy_from_slice(b);
    } else {
        pair[..32].copy_from_slice(b);
        pair[32..].copy_from_slice(a);
    }
    tagged_hash("Cashu_NutrootBranch", &pair)
}

/// Draft NUT-10 Merkle fold: sort leaf hashes ONCE, pair per level,
/// promoting an unpaired last hash unchanged (1..=8 leaves).
pub fn merkle_root(leaves: &[&[u8]]) -> Result<[u8; 32], NutrootError> {
    if leaves.is_empty() || leaves.len() > 8 {
        return Err(NutrootError::TreeOutOfRange);
    }
    let mut level: Vec<[u8; 32]> =
        leaves.iter().map(|l| leaf_hash(l)).collect();
    level.sort();
    while level.len() > 1 {
        let mut next = Vec::with_capacity((level.len() + 1) / 2);
        let mut i = 0;
        while i < level.len() {
            if i + 1 < level.len() {
                next.push(branch_hash(&level[i], &level[i + 1]));
            } else {
                next.push(level[i]);
            }
            i += 2;
        }
        level = next;
    }
    Ok(level[0])
}

/// Recompute Merkle root from one leaf and its sibling path (<= 3 hops).
pub fn root_from_path(
    leaf_bytes: &[u8],
    path: &[[u8; 32]],
) -> Result<[u8; 32], NutrootError> {
    if path.len() > 3 {
        return Err(NutrootError::PathTooDeep);
    }
    let mut cur = leaf_hash(leaf_bytes);
    for sib in path {
        cur = branch_hash(&cur, sib);
    }
    Ok(cur)
}

/// Compute Nutroot tweak `t = tagged_hash("Cashu_NutrootTweak", K33 || root)`
/// and tweaked secret `P = K + t * G` (33-byte compressed K, parity included).
pub fn nutroot_tweak(
    internal_key: &PublicKey,
    root: Option<&[u8; 32]>,
) -> Result<([u8; 32], PublicKey), NutrootError> {
    let mut msg = Vec::with_capacity(65);
    msg.extend_from_slice(&internal_key.serialize());
    if let Some(r) = root {
        msg.extend_from_slice(r);
    }
    let t_bytes = tagged_hash("Cashu_NutrootTweak", &msg);
    let scalar = Scalar::from_be_bytes(t_bytes)
        .map_err(|_| NutrootError::InvalidTweak)?;
    let p = internal_key
        .add_exp_tweak(SECP256K1, &scalar)
        .map_err(|_| NutrootError::InvalidTweak)?;
    Ok((t_bytes, p))
}

/// Derive NUMS internal key `K = H + u * G` (unspendable via Key Path).
pub fn nums_internal_key(u: &SecretKey) -> Result<PublicKey, NutrootError> {
    let h_bytes = hex::decode(NUMS_H_HEX).expect("valid NUMS H hex");
    let h = PublicKey::from_slice(&h_bytes).expect("valid NUMS H point");
    h.add_exp_tweak(SECP256K1, &Scalar::from(*u))
        .map_err(|_| NutrootError::InvalidTweak)
}

/// Compute NUT-28 P2BK slot blinding scalar `r_i = SHA256("Cashu_P2BK_v1" || Zx || i)`.
pub fn p2bk_slot_blinding(
    ephemeral_sk: &SecretKey,
    recipient_pk: &PublicKey,
    slot: u8,
) -> Result<(SecretKey, PublicKey), NutrootError> {
    let shared = recipient_pk
        .mul_tweak(SECP256K1, &Scalar::from(*ephemeral_sk))
        .map_err(|_| NutrootError::InvalidSlot)?;
    let zx = &shared.serialize()[1..33];

    let mut h = Sha256::new();
    h.update(b"Cashu_P2BK_v1");
    h.update(zx);
    h.update([slot]);
    let digest: [u8; 32] = h.finalize().into();

    let r_sk = match SecretKey::from_slice(&digest) {
        Ok(sk) => sk,
        Err(_) => {
            let mut h2 = Sha256::new();
            h2.update(b"Cashu_P2BK_v1");
            h2.update(zx);
            h2.update([slot, 0xff]);
            let d2: [u8; 32] = h2.finalize().into();
            SecretKey::from_slice(&d2).map_err(|_| NutrootError::InvalidSlot)?
        }
    };
    let blinded = recipient_pk
        .add_exp_tweak(SECP256K1, &Scalar::from(r_sk))
        .map_err(|_| NutrootError::InvalidSlot)?;
    Ok((r_sk, blinded))
}

/// Script-path digest: `tagged_hash("Cashu_NutrootScript", input_digest || leaf_hash)`.
pub fn script_digest(input_digest: &[u8; 32], leaf_bytes: &[u8]) -> [u8; 32] {
    let lh = leaf_hash(leaf_bytes);
    let mut msg = [0u8; 64];
    msg[..32].copy_from_slice(input_digest);
    msg[32..].copy_from_slice(&lh);
    tagged_hash("Cashu_NutrootScript", &msg)
}

/// Verify a Key-Path BIP-340 Schnorr signature over `input_digest` against `P`.
pub fn verify_keypath_sig(
    secret_p: &PublicKey,
    input_digest: &[u8; 32],
    sig_bytes: &[u8; 64],
) -> Result<(), NutrootError> {
    let (xonly, _) = secret_p.x_only_public_key();
    let sig = SchnorrSig::from_slice(sig_bytes)
        .map_err(|_| NutrootError::InvalidSignature)?;
    let msg = Message::from_digest(*input_digest);
    SECP256K1
        .verify_schnorr(&sig, &msg, &xonly)
        .map_err(|_| NutrootError::InvalidSignature)
}

/// Verify a Script-Path commitment (`K + t*G == secret` in all 33 bytes)
/// and one BIP-340 signature over `script_digest` against `signer_pk`.
///
/// Precondition: this is a commitment + single-signature primitive, NOT a
/// full spend authorizer. Callers MUST parse the leaf canonically, confirm
/// `signer_pk` is listed in `leaf.keys`, and enforce threshold, `after`,
/// and `hashlock` rules before accepting a spend.
pub fn verify_scriptpath_commitment_and_sig(
    secret_p: &PublicKey,
    internal_k: &PublicKey,
    leaf_bytes: &[u8],
    path: &[[u8; 32]],
    signer_pk: &PublicKey,
    input_digest: &[u8; 32],
    sig_bytes: &[u8; 64],
) -> Result<(), NutrootError> {
    if leaf_bytes.len() < 2 || leaf_bytes[0] != 0x00 {
        return Err(NutrootError::InvalidLeaf("bad leaf version".into()));
    }
    if leaf_bytes[1] == 0x04 {
        return Err(NutrootError::CommitLeafRevealed);
    }
    let root = root_from_path(leaf_bytes, path)?;
    let (_, derived_p) = nutroot_tweak(internal_k, Some(&root))?;
    // Full 33-byte comparison including parity (differs from BIP-341).
    if derived_p != *secret_p {
        return Err(NutrootError::CommitmentMismatch);
    }
    let digest = script_digest(input_digest, leaf_bytes);
    let xonly = XOnlyPublicKey::from(*signer_pk);
    let sig = SchnorrSig::from_slice(sig_bytes)
        .map_err(|_| NutrootError::InvalidSignature)?;
    let msg = Message::from_digest(digest);
    SECP256K1
        .verify_schnorr(&sig, &msg, &xonly)
        .map_err(|_| NutrootError::InvalidSignature)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sk_u8(val: u8) -> SecretKey {
        let mut bytes = [0u8; 32];
        bytes[31] = val;
        SecretKey::from_slice(&bytes).unwrap()
    }

    #[test]
    fn official_receiver_keyed_refund_and_p2bk_vector() {
        let carol_sk = sk_u8(3);
        let carol_pk = PublicKey::from_secret_key(SECP256K1, &carol_sk);
        let alice_sk = sk_u8(4);
        let alice_pk = PublicKey::from_secret_key(SECP256K1, &alice_sk);
        let eph_sk = sk_u8(5);

        // Slot 0 P2BK blinding of Carol's key -> internal key K.
        let (r0, internal_k) = p2bk_slot_blinding(&eph_sk, &carol_pk, 0).unwrap();
        assert_eq!(
            hex::encode(r0.secret_bytes()),
            "7dfb649b0edda814f7cf0feb889e5657eb2083a528aa60a3a943fe0cea066181"
        );
        assert_eq!(
            hex::encode(internal_k.serialize()),
            "03a3e12cc077e5605f36441046f50c114fcc883b079a34028bed66732e3a419e51"
        );

        // Refund `after` leaf for Alice at 1755561600.
        let leaf = encode_after_leaf(1, &[alice_pk], 1_755_561_600).unwrap();
        assert_eq!(
            hex::encode(&leaf),
            "00020200010104002102e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd1306000468a3be80"
        );
        let root = merkle_root(&[&leaf]).unwrap();
        assert_eq!(
            hex::encode(root),
            "9ed9c0b8907f7af4fce51cbeac218907bbf80ba40f3342df2406bce30616589a"
        );

        // Nutroot tweak -> secret P.
        let (t, secret_p) = nutroot_tweak(&internal_k, Some(&root)).unwrap();
        assert_eq!(
            hex::encode(t),
            "b3b7846b14be0650bb03272d179931221637744d1997df80bf27d2df5effe8a4"
        );
        assert_eq!(
            hex::encode(secret_p.serialize()),
            "02d310a4d661e3158e7d360617e739d6bacbf015431b24a43168db0ab99ef8f828"
        );

        // Verify official key-path signature from nutroot-v3.json.
        let input_digest: [u8; 32] = hex::decode(
            "e1d7170b89a2b6eedec90453e32b6c320dfadd590e6a6454bddec95a0e3834cd",
        )
        .unwrap()
        .try_into()
        .unwrap();
        let kp_sig: [u8; 64] = hex::decode(
            "619e0726595b5adff06cc3e6ea1c409f10f7b064cf8888f0eed0efbac854eabf4632642930bdc7c4d7d983379301a4f263991dbd19d96e5ebcfab9e8583bd510",
        )
        .unwrap()
        .try_into()
        .unwrap();
        assert_eq!(verify_keypath_sig(&secret_p, &input_digest, &kp_sig), Ok(()));

        // Sign Cashu_NutrootScript digest with Alice's key; verify it binds to `leaf`.
        let kp = secp256k1::Keypair::from_secret_key(SECP256K1, &alice_sk);
        let s_digest = script_digest(&input_digest, &leaf);
        let sig = SECP256K1.sign_schnorr_no_aux_rand(
            &Message::from_digest(s_digest),
            &kp,
        );
        let sig_bytes: [u8; 64] = sig.serialize();
        assert_eq!(
            verify_scriptpath_commitment_and_sig(
                &secret_p,
                &internal_k,
                &leaf,
                &[],
                &alice_pk,
                &input_digest,
                &sig_bytes,
            ),
            Ok(())
        );
        // Replaying the same signature onto a different leaf fails.
        let other_leaf = encode_after_leaf(1, &[alice_pk], 1_755_561_601).unwrap();
        let other_root = merkle_root(&[&other_leaf]).unwrap();
        let (_, other_p) = nutroot_tweak(&internal_k, Some(&other_root)).unwrap();
        assert_eq!(
            verify_scriptpath_commitment_and_sig(
                &other_p,
                &internal_k,
                &other_leaf,
                &[],
                &alice_pk,
                &input_digest,
                &sig_bytes,
            ),
            Err(NutrootError::InvalidSignature)
        );
    }

    #[test]
    fn official_five_leaf_fold_and_nums_commit_rejection() {
        let mut leaves = Vec::new();
        for i in 0u8..5 {
            let mut h = [0u8; 32];
            h[31] = i;
            leaves.push(encode_commit_leaf(&h).unwrap());
        }
        let refs: Vec<&[u8]> = leaves.iter().map(|v| v.as_slice()).collect();
        let root = merkle_root(&refs).unwrap();
        assert_eq!(
            hex::encode(root),
            "08ded689dfa100f1ef1ad68c4e5696e99670bb5a7d0225f34f2f85f3053cde53"
        );

        // Leaf 2 is promoted unpaired and needs only 1 sibling hop.
        let sib: [u8; 32] = hex::decode(
            "9226021183059036a870b19486aa04579b406f4eddf11f8ba432cf92b7d13aa8",
        )
        .unwrap()
        .try_into()
        .unwrap();
        assert_eq!(root_from_path(&leaves[2], &[sib]).unwrap(), root);

        // NUMS internal key with u = 7 matches nutroot-v3.json commit_leaf vector.
        let k_nums = nums_internal_key(&sk_u8(7)).unwrap();
        assert_eq!(
            hex::encode(k_nums.serialize()),
            "028edfebd6fdea3e1d89359af20868a2e76315b36cdb1a79de497a1757ca7bd407"
        );

        // Revealing a commit leaf on Script Path must be rejected.
        let dummy_sig = [0u8; 64];
        let dummy_digest = [0u8; 32];
        assert_eq!(
            verify_scriptpath_commitment_and_sig(
                &k_nums,
                &k_nums,
                &leaves[0],
                &[],
                &k_nums,
                &dummy_digest,
                &dummy_sig,
            ),
            Err(NutrootError::CommitLeafRevealed)
        );

        // Official #464 signing_package script_digest vector.
        let pkg_input_digest: [u8; 32] = hex::decode(
            "7c0b3967b3b7ba4e5daa7e8ea11607cff36062d6ff24863c8bdf31ee8346f8e4",
        )
        .unwrap()
        .try_into()
        .unwrap();
        let pkg_leaf = hex::decode(
            "00010200010104002102f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9",
        )
        .unwrap();
        assert_eq!(
            hex::encode(script_digest(&pkg_input_digest, &pkg_leaf)),
            "d522db4366f326e882d0a83986b918e3c618ced7b0a503201a5254ace168141f"
        );
    }
}
