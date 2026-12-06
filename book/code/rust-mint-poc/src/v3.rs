use std::collections::{BTreeMap, HashSet};

use sha2::{Digest, Sha256};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum V3Error {
    InvalidScalar,
    InvalidUnit(String),
    InvalidHex(String),
    InvalidPointLength { expected: usize, got: usize },
    RecordTooLong(usize),
    TruncatedTlv,
    NonAscendingTag { prev: u8, next: u8 },
    EmptyInputsOrOutputs,
    EmptyKeysetId,
    DuplicateEntry(String),
}

// ---------------------------------------------------------------------------
// Toy multiplicative blind signature + bilinear pairing (pedagogical model)
// ---------------------------------------------------------------------------

/// Prime scalar order for our toy pairing model (small enough to check by hand).
pub const TOY_ORDER: u64 = 47;

fn mod_pow(mut base: u64, mut exp: u64, m: u64) -> u64 {
    let mut acc = 1u64;
    base %= m;
    while exp > 0 {
        if exp & 1 == 1 {
            acc = (acc * base) % m;
        }
        base = (base * base) % m;
        exp >>= 1;
    }
    acc
}

/// Modular inverse `r^-1 mod TOY_ORDER` via Fermat's little theorem.
pub fn toy_mod_inv(r: u64) -> Result<u64, V3Error> {
    let r = r % TOY_ORDER;
    if r == 0 {
        return Err(V3Error::InvalidScalar);
    }
    Ok(mod_pow(r, TOY_ORDER - 2, TOY_ORDER))
}

/// Toy multiplicative blinding: `B_ = r * Y (mod TOY_ORDER)`.
pub fn toy_bls_blind(y: u64, r: u64) -> Result<u64, V3Error> {
    let y = y % TOY_ORDER;
    let r = r % TOY_ORDER;
    if y == 0 || r == 0 {
        return Err(V3Error::InvalidScalar);
    }
    Ok((r * y) % TOY_ORDER)
}

/// Toy signing: `C_ = a * B_ (mod TOY_ORDER)`.
pub fn toy_bls_sign(b_blind: u64, a: u64) -> Result<u64, V3Error> {
    let b_blind = b_blind % TOY_ORDER;
    let a = a % TOY_ORDER;
    if b_blind == 0 || a == 0 {
        return Err(V3Error::InvalidScalar);
    }
    Ok((a * b_blind) % TOY_ORDER)
}

/// Toy unblinding: `C = r^-1 * C_ = a * Y` (Mint public key `K` not needed!).
pub fn toy_bls_unblind(c_blind: u64, r: u64) -> Result<u64, V3Error> {
    let inv_r = toy_mod_inv(r)?;
    Ok((inv_r * (c_blind % TOY_ORDER)) % TOY_ORDER)
}

/// Toy bilinear pairing `e(P, Q) = (P * Q) mod TOY_ORDER`:
/// `e(C, g2) == e(Y, K)` with `g2 = 1` and `K = a * g2`.
pub fn toy_bls_verify_pairing(y: u64, c: u64, k_pub: u64) -> bool {
    let (y, c, k) = (y % TOY_ORDER, c % TOY_ORDER, k_pub % TOY_ORDER);
    if y == 0 || c == 0 || k == 0 {
        return false;
    }
    let lhs = c % TOY_ORDER; // e(C, 1)
    let rhs = (y * k) % TOY_ORDER; // e(Y, K)
    lhs == rhs
}

// ---------------------------------------------------------------------------
// Draft NUT-02 Keysets v3 ID (`0x02 || SHA256(length-framed preimage)`)
// ---------------------------------------------------------------------------

/// Minimal big-endian encoding of a `u64`; `0` encodes as an empty slice.
pub fn minimal_be(val: u64) -> Vec<u8> {
    if val == 0 {
        return Vec::new();
    }
    let bytes = val.to_be_bytes();
    let first_nz = bytes.iter().position(|&b| b != 0).unwrap_or(8);
    bytes[first_nz..].to_vec()
}

fn push_len32(buf: &mut Vec<u8>, slice: &[u8]) {
    buf.extend_from_slice(&(slice.len() as u32).to_be_bytes());
    buf.extend_from_slice(slice);
}

/// Decode strictly lowercase hex with no `0x` prefix (v3 requirement).
pub fn decode_lowercase_hex(s: &str) -> Result<Vec<u8>, V3Error> {
    if s.bytes().any(|b| b.is_ascii_uppercase()) {
        return Err(V3Error::InvalidHex("uppercase hex rejected in v3".into()));
    }
    hex::decode(s).map_err(|e| V3Error::InvalidHex(e.to_string()))
}

/// Derive a draft NUT-02 v3 Keyset ID (`02` + 32-byte SHA-256).
/// Note: `final_expiry` is intentionally NOT committed in v3 IDs.
pub fn derive_keyset_id_v3(
    keys: &BTreeMap<u64, String>,
    unit: &str,
    input_fee_ppk: u64,
) -> Result<String, V3Error> {
    if unit.is_empty()
        || !unit
            .bytes()
            .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'_' | b'-'))
    {
        return Err(V3Error::InvalidUnit(unit.to_string()));
    }
    let mut keys_bytes = Vec::new();
    for (&amount, pk_hex) in keys {
        let pk_bytes = decode_lowercase_hex(pk_hex)?;
        if pk_bytes.len() != 96 {
            return Err(V3Error::InvalidPointLength {
                expected: 96,
                got: pk_bytes.len(),
            });
        }
        push_len32(&mut keys_bytes, &minimal_be(amount));
        push_len32(&mut keys_bytes, &pk_bytes);
    }

    let mut preimage = Vec::new();
    push_len32(&mut preimage, &keys_bytes);
    push_len32(&mut preimage, unit.as_bytes());
    push_len32(&mut preimage, &minimal_be(input_fee_ppk));

    let digest = Sha256::digest(&preimage);
    Ok(format!("02{}", hex::encode(digest)))
}

// ---------------------------------------------------------------------------
// Draft NUT-00 Canonical TLV Transaction Transcripts
// ---------------------------------------------------------------------------

/// Encode one TLV record: `type(1B) || length(2B BE) || value`.
pub fn tlv_record(tag: u8, value: &[u8]) -> Result<Vec<u8>, V3Error> {
    if value.len() > u16::MAX as usize {
        return Err(V3Error::RecordTooLong(value.len()));
    }
    let mut out = Vec::with_capacity(3 + value.len());
    out.push(tag);
    out.extend_from_slice(&(value.len() as u16).to_be_bytes());
    out.extend_from_slice(value);
    Ok(out)
}

/// Parse a TLV stream, verifying no truncation and optional ascending tags.
pub fn parse_tlv_stream(
    bytes: &[u8],
    strict_ascending: bool,
) -> Result<Vec<(u8, Vec<u8>)>, V3Error> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    let mut prev_tag: Option<u8> = None;
    while pos < bytes.len() {
        if pos + 3 > bytes.len() {
            return Err(V3Error::TruncatedTlv);
        }
        let tag = bytes[pos];
        let len = u16::from_be_bytes([bytes[pos + 1], bytes[pos + 2]]) as usize;
        pos += 3;
        if pos + len > bytes.len() {
            return Err(V3Error::TruncatedTlv);
        }
        if strict_ascending {
            if let Some(prev) = prev_tag {
                if tag <= prev {
                    return Err(V3Error::NonAscendingTag { prev, next: tag });
                }
            }
        }
        prev_tag = Some(tag);
        out.push((tag, bytes[pos..pos + len].to_vec()));
        pos += len;
    }
    Ok(out)
}

/// BIP-340 tagged hash: `SHA256(SHA256(tag) || SHA256(tag) || msg)`.
pub fn tagged_hash(tag: &str, msg: &[u8]) -> [u8; 32] {
    let tag_hash = Sha256::digest(tag.as_bytes());
    let mut h = Sha256::new();
    h.update(tag_hash);
    h.update(tag_hash);
    h.update(msg);
    h.finalize().into()
}

fn is_lowercase_hex(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn encode_keyset_id_bytes(id: &str) -> Result<Vec<u8>, V3Error> {
    if id.is_empty() {
        return Err(V3Error::EmptyKeysetId);
    }
    if id.len() % 2 == 0 && id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return decode_lowercase_hex(id);
    }
    Ok(id.as_bytes().to_vec())
}

fn expected_point_len(keyset_id: &str) -> usize {
    if is_lowercase_hex(keyset_id)
        && keyset_id.starts_with("02")
        && (keyset_id.len() == 66 || keyset_id.len() == 16)
    {
        48
    } else {
        33
    }
}

#[derive(Debug, Clone)]
pub struct TranscriptProofInput {
    pub amount: u64,
    pub keyset_id: String,
    pub y_hex: String,
    pub c_hex: String,
}

#[derive(Debug, Clone)]
pub struct TranscriptBlindedOutput {
    pub amount: u64,
    pub keyset_id: String,
    pub b_blinded_hex: String,
}

/// Encode container `0x11` (proof input): amount, keyset_id, Y, C.
pub fn encode_proof_input(inp: &TranscriptProofInput) -> Result<Vec<u8>, V3Error> {
    let ks_bytes = encode_keyset_id_bytes(&inp.keyset_id)?;
    let expected = expected_point_len(&inp.keyset_id);
    let y_bytes = decode_lowercase_hex(&inp.y_hex)?;
    let c_bytes = decode_lowercase_hex(&inp.c_hex)?;
    if y_bytes.len() != expected {
        return Err(V3Error::InvalidPointLength { expected, got: y_bytes.len() });
    }
    if c_bytes.len() != expected {
        return Err(V3Error::InvalidPointLength { expected, got: c_bytes.len() });
    }
    let mut body = Vec::new();
    body.extend_from_slice(&tlv_record(0x01, &minimal_be(inp.amount))?);
    body.extend_from_slice(&tlv_record(0x02, &ks_bytes)?);
    body.extend_from_slice(&tlv_record(0x03, &y_bytes)?);
    body.extend_from_slice(&tlv_record(0x04, &c_bytes)?);
    tlv_record(0x11, &body)
}

/// Encode container `0x21` (blinded output): amount, keyset_id, SHA256(B_).
pub fn encode_blinded_output(
    out: &TranscriptBlindedOutput,
) -> Result<Vec<u8>, V3Error> {
    let ks_bytes = encode_keyset_id_bytes(&out.keyset_id)?;
    let expected = expected_point_len(&out.keyset_id);
    let b_bytes = decode_lowercase_hex(&out.b_blinded_hex)?;
    if b_bytes.len() != expected {
        return Err(V3Error::InvalidPointLength {
            expected,
            got: b_bytes.len(),
        });
    }
    let b_hash = Sha256::digest(&b_bytes);
    let mut body = Vec::new();
    body.extend_from_slice(&tlv_record(0x01, &minimal_be(out.amount))?);
    body.extend_from_slice(&tlv_record(0x02, &ks_bytes)?);
    body.extend_from_slice(&tlv_record(0x03, &b_hash)?);
    tlv_record(0x21, &body)
}

/// Build a canonical swap TLV transcript and return `(transcript, digest, input_containers)`.
pub fn build_swap_transcript(
    inputs: &[TranscriptProofInput],
    outputs: &[TranscriptBlindedOutput],
) -> Result<(Vec<u8>, [u8; 32], Vec<Vec<u8>>), V3Error> {
    if inputs.is_empty() || outputs.is_empty() {
        return Err(V3Error::EmptyInputsOrOutputs);
    }
    let mut seen_y = HashSet::new();
    let mut input_records = Vec::with_capacity(inputs.len());
    for inp in inputs {
        if !seen_y.insert(inp.y_hex.as_str()) {
            return Err(V3Error::DuplicateEntry(inp.y_hex.clone()));
        }
        input_records.push(encode_proof_input(inp)?);
    }
    let mut seen_b = HashSet::new();
    let mut output_records = Vec::with_capacity(outputs.len());
    for out in outputs {
        if !seen_b.insert(out.b_blinded_hex.as_str()) {
            return Err(V3Error::DuplicateEntry(out.b_blinded_hex.clone()));
        }
        output_records.push(encode_blinded_output(out)?);
    }

    let mut transcript = Vec::new();
    for rec in &input_records {
        transcript.extend_from_slice(rec);
    }
    for rec in &output_records {
        transcript.extend_from_slice(rec);
    }
    let digest: [u8; 32] = Sha256::digest(&transcript).into();
    Ok((transcript, digest, input_records))
}

/// Compute `(input_id, input_digest)` for one input container record.
pub fn compute_input_digest(
    tx_digest: &[u8; 32],
    input_container: &[u8],
) -> ([u8; 32], [u8; 32]) {
    let input_id: [u8; 32] = Sha256::digest(input_container).into();
    let mut msg = [0u8; 64];
    msg[..32].copy_from_slice(tx_digest);
    msg[32..].copy_from_slice(&input_id);
    let input_digest = tagged_hash("Cashu_TransactionInput", &msg);
    (input_id, input_digest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toy_multiplicative_blind_signature_and_pairing() {
        let y = 19u64;
        let r = 7u64;
        let a = 13u64;
        let k_pub = a; // K = a * g2 with g2 = 1

        let b_ = toy_bls_blind(y, r).unwrap();
        let c_ = toy_bls_sign(b_, a).unwrap();
        let c = toy_bls_unblind(c_, r).unwrap();

        assert!(toy_bls_verify_pairing(y, c, k_pub));
        assert!(!toy_bls_verify_pairing(y, (c + 1) % TOY_ORDER, k_pub));
        assert_eq!(toy_bls_blind(y, 0), Err(V3Error::InvalidScalar));
    }

    #[test]
    fn official_nut02_v3_keyset_id_vectors() {
        let k1 = "8d0273f6bf31ed37c3b8d68083ec3d8e20b5f2cc170fa24b9b5be35b34ed013f9a921f1cad1644d4bdb14674247234c8049cd1dbb2d2c3581e54c088135fef36505a6823d61b859437bfc79b617030dc8b40e32bad1fa85b9c0f368af6d38d3c";
        let k2 = "8bf78a97086750eb166986ed8e428ca1d23ae3bbf8b2ee67451d7dd84445311e8bc8ab558b0bc008199f577195fc39b7152110e866f1a6e8c5348f6e005dbd93de671b7d0fbfa04d6614bcdd27a3cb2a70f0deacb3608ba95226268481a0be7c";
        let k4 = "8c60dae92451206390e30b5daa7151d63624dee496753c87dd54eadc92dc9602081fae02a1a53bac97e984a571923a5d0a29e38da2d42fd4712052800c7c8dd6e94fd9f506e946068aaac799d60b94c2d7515769ffdd32ea95d3910330ec47de";
        let k8 = "a55dafcdf339360f74e3fd32296d062d5e36db3c2570e13a889b38502c0ff71864b19e324bc9c661c29b07c9cc378b5919c1656979648d7c3ef4bd6501fcc96490a34e47fe25afc8b14d60f1c3772138acaf8a0a5e4f940f57206eba74fdc973";

        let mut sat_keys = BTreeMap::new();
        sat_keys.insert(1, k1.to_string());
        sat_keys.insert(2, k2.to_string());
        sat_keys.insert(4, k4.to_string());
        sat_keys.insert(8, k8.to_string());
        assert_eq!(
            derive_keyset_id_v3(&sat_keys, "sat", 0).unwrap(),
            "022546ab0a2dee9f79510f4e20a4e3d9e894a97361047c594902573a7e64f9d701"
        );

        let mut auth_keys = BTreeMap::new();
        auth_keys.insert(1, k1.to_string());
        assert_eq!(
            derive_keyset_id_v3(&auth_keys, "auth", 0).unwrap(),
            "0245806e75095be59688cdbedb9493988f011dd767ed52f4add9bc845bdebb6574"
        );

        // Uppercase hex must be rejected in v3.
        let mut upper = BTreeMap::new();
        upper.insert(1, k1.to_uppercase());
        assert!(matches!(
            derive_keyset_id_v3(&upper, "sat", 0),
            Err(V3Error::InvalidHex(_))
        ));
    }

    #[test]
    fn official_nut00_v3_swap_transcript_vector() {
        let ks = "022546ab0a2dee9f79510f4e20a4e3d9e894a97361047c594902573a7e64f9d701";
        let inputs = vec![TranscriptProofInput {
            amount: 8,
            keyset_id: ks.to_string(),
            y_hex: "90f53b3088936b80ecfcc065a0746c5c1843ffd4527dbe3b9aba5a6109aed338ddc0f109511e9dfd37342aa99dd816d8".into(),
            c_hex: "a33dd4de26ea950060ae5c45bdc408d72aaf51ba9f4ccdeee4a040df067ca87c799a406fec88c2a328b75b290e27f7b6".into(),
        }];
        let outputs = vec![
            TranscriptBlindedOutput {
                amount: 4,
                keyset_id: ks.to_string(),
                b_blinded_hex: "b42a0bcc39598db1dca617aeea6bc367f2566636826dc961a54faae15b3b8d10afc1cb0206e70ab3b0e12c2b9478cd55".into(),
            },
            TranscriptBlindedOutput {
                amount: 4,
                keyset_id: ks.to_string(),
                b_blinded_hex: "a14669f181e074cc466e2a165c47ab7db5b3939e42b349f1201874033943ef279f36476e627ab1c937e8ea6a76448fc2".into(),
            },
        ];

        let (tx_bytes, digest, input_containers) =
            build_swap_transcript(&inputs, &outputs).unwrap();
        assert_eq!(tx_bytes.len(), 301);
        assert_eq!(
            hex::encode(digest),
            "e88d16feadb0abc0cf4a08a7f5929a3a7c5e595f8d4e659d9ba66086aead402e"
        );
        let (input_id, input_digest) =
            compute_input_digest(&digest, &input_containers[0]);
        assert_eq!(
            hex::encode(input_id),
            "194bd20817e5806bbe198206e63938c8f0ad38a0d89af2179bb517e24caf1db2"
        );
        assert_eq!(
            hex::encode(input_digest),
            "88a664e4f25fbd76baf5846221aa8f9d95beb0341f67d5458332e4f6809abcde"
        );

        // Non-ascending TLV tags inside a field stream must be rejected.
        let bad_tlv = [0x02u8, 0x00, 0x01, 0xaa, 0x01, 0x00, 0x01, 0xbb];
        assert_eq!(
            parse_tlv_stream(&bad_tlv, true),
            Err(V3Error::NonAscendingTag { prev: 2, next: 1 })
        );

        // Wrong-width point and empty keyset ID must be rejected.
        let mut bad_inp = inputs[0].clone();
        bad_inp.y_hex = "02".repeat(33);
        assert_eq!(
            encode_proof_input(&bad_inp),
            Err(V3Error::InvalidPointLength { expected: 48, got: 33 })
        );
        bad_inp.keyset_id = String::new();
        assert_eq!(encode_proof_input(&bad_inp), Err(V3Error::EmptyKeysetId));
    }
}
