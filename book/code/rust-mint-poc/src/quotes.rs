use std::collections::{BTreeMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

use secp256k1::schnorr::Signature as SchnorrSignature;
use secp256k1::{Message, PublicKey, SECP256K1};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::conditions::verify_spending_conditions;
use crate::dhke::{create_dleq, hash_to_curve, verify_proof};
use crate::keyset::calculate_input_fee;
use crate::model::split_power_of_two;
use crate::store::{MintStore, StoreError};
use crate::swap::{SwapError, WireBlindSignature, WireBlindSignatureDleq, WireBlindedMessage, WireProof};
use crate::MintConfig;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PostMintQuoteBolt11Request {
    pub amount: u64,
    pub unit: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub pubkey: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MintQuoteResponse {
    pub quote: String,
    pub request: String,
    pub amount: u64,
    pub unit: String,
    pub method: String,
    pub state: String,
    pub amount_paid: u64,
    pub amount_issued: u64,
    pub updated_at: u64,
    pub expiry: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pubkey: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PostMintBolt11Request {
    pub quote: String,
    pub outputs: Vec<WireBlindedMessage>,
    #[serde(default)]
    pub signature: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PostMintBolt11Response {
    pub signatures: Vec<WireBlindSignature>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MppOption {
    /// Partial amount in millisatoshis (NUT-15), even when `unit == "sat"`.
    pub amount: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MeltQuoteOptions {
    #[serde(default)]
    pub mpp: Option<MppOption>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PostMeltQuoteBolt11Request {
    pub request: String,
    pub unit: String,
    #[serde(default)]
    pub options: Option<MeltQuoteOptions>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MeltQuoteResponse {
    pub quote: String,
    pub request: String,
    pub amount: u64,
    pub unit: String,
    pub method: String,
    pub fee_reserve: u64,
    pub state: String,
    pub expiry: u64,
    pub payment_preimage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub change: Option<Vec<WireBlindSignature>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PostMeltBolt11Request {
    pub quote: String,
    pub inputs: Vec<WireProof>,
    #[serde(default)]
    pub outputs: Option<Vec<WireBlindedMessage>>,
    #[serde(default)]
    pub prefer_async: bool,
}

/// NUT-08 blank output count: `0` when `fee_reserve == 0`, else `max(ceil(log2(fee_reserve)), 1)`.
pub fn calculate_blank_outputs(fee_reserve: u64) -> usize {
    if fee_reserve == 0 {
        return 0;
    }
    if fee_reserve == 1 {
        return 1;
    }
    (u64::BITS - (fee_reserve - 1).leading_zeros()) as usize
}

/// Minimal big-endian byte encoding for NUT-20 output amounts (`0` -> empty slice).
fn minimal_be_bytes(amount: u64) -> Vec<u8> {
    if amount == 0 {
        return Vec::new();
    }
    let be = amount.to_be_bytes();
    let first_nonzero = be.iter().position(|&b| b != 0).unwrap_or(be.len());
    be[first_nonzero..].to_vec()
}

fn push_len32(buf: &mut Vec<u8>, bytes: &[u8]) {
    buf.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    buf.extend_from_slice(bytes);
}

/// Build the NUT-20 domain-separated, length-framed message bytes (`Cashu_MintQuoteSig_v1`).
pub fn build_nut20_message(quote: &str, outputs: &[WireBlindedMessage]) -> Result<Vec<u8>, SwapError> {
    let mut msg = Vec::new();
    msg.extend_from_slice(b"Cashu_MintQuoteSig_v1");
    push_len32(&mut msg, quote.as_bytes());
    for out in outputs {
        let amt_bytes = minimal_be_bytes(out.amount);
        push_len32(&mut msg, &amt_bytes);
        let b_bytes = hex::decode(&out.b_blinded)
            .map_err(|_| SwapError { code: 20008, detail: "invalid output B_ hex".into() })?;
        push_len32(&mut msg, &b_bytes);
    }
    Ok(msg)
}

/// Verify a NUT-20 BIP-340 Schnorr signature over `SHA-256(msg_to_sign)` against a 33-byte pubkey.
pub fn verify_nut20_signature(
    pubkey_hex: &str,
    quote: &str,
    outputs: &[WireBlindedMessage],
    signature_hex: &str,
) -> Result<bool, SwapError> {
    let pk_bytes = hex::decode(pubkey_hex)
        .map_err(|_| SwapError { code: 20009, detail: "invalid pubkey hex".into() })?;
    if pk_bytes.len() != 33 {
        return Err(SwapError { code: 20009, detail: "pubkey must be 33-byte compressed SEC1".into() });
    }
    let pk = PublicKey::from_slice(&pk_bytes)
        .map_err(|_| SwapError { code: 20009, detail: "invalid secp256k1 pubkey".into() })?;
    let (xonly, _) = pk.x_only_public_key();

    let sig_bytes = hex::decode(signature_hex)
        .map_err(|_| SwapError { code: 20008, detail: "invalid signature hex".into() })?;
    let sig = SchnorrSignature::from_slice(&sig_bytes)
        .map_err(|_| SwapError { code: 20008, detail: "invalid schnorr signature".into() })?;

    let msg_bytes = build_nut20_message(quote, outputs)?;
    let digest: [u8; 32] = Sha256::digest(&msg_bytes).into();
    let msg = Message::from_digest(digest);
    Ok(SECP256K1.verify_schnorr(&sig, &msg, &xonly).is_ok())
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn quote_id_from_counter(prefix: &str, seq: u64, request: &str) -> String {
    let digest = Sha256::digest(format!("{prefix}:{seq}:{request}").as_bytes());
    hex::encode(&digest[..16])
}

/// Fake Lightning invoice parser for educational PoC: accepts `lnbc<amount>s...` or `fake:<amount>`.
pub fn parse_fake_invoice_amount(invoice: &str) -> Result<u64, SwapError> {
    if let Some(rest) = invoice.strip_prefix("fake:") {
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        let amt = digits.parse::<u64>().unwrap_or(0);
        if amt > 0 {
            return Ok(amt);
        }
    }
    Err(SwapError {
        code: 11011,
        detail: "fake backend expects invoice format 'fake:<sats>:<nonce>'".into(),
    })
}

/// Fake Lightning fee reserve: `max(ceil(amount * 1%), 2)` sats; actual fake settlement fee is `1` sat.
pub fn fake_fee_reserve(amount: u64) -> u64 {
    let pct = (amount.saturating_add(99)) / 100;
    pct.max(2)
}

/// NUT-04 / NUT-23: Create a BOLT11 mint quote (auto-marked paid in the fake backend).
pub fn create_mint_quote_bolt11(
    req: &PostMintQuoteBolt11Request,
    config: &MintConfig,
    store: &MintStore,
) -> Result<MintQuoteResponse, SwapError> {
    if req.amount == 0 {
        return Err(SwapError { code: 11006, detail: "amount must be positive".into() });
    }
    let unit = req.unit.to_ascii_lowercase();
    if !config.keysets.iter().any(|k| k.active && k.unit == unit) {
        return Err(SwapError { code: 11013, detail: "unit is not supported".into() });
    }
    if let Some(ref pk_hex) = req.pubkey {
        let bytes = hex::decode(pk_hex)
            .map_err(|_| SwapError { code: 20009, detail: "invalid pubkey hex".into() })?;
        if bytes.len() != 33 {
            return Err(SwapError { code: 20009, detail: "pubkey must be 33-byte compressed SEC1".into() });
        }
        PublicKey::from_slice(&bytes)
            .map_err(|_| SwapError { code: 20009, detail: "invalid secp256k1 pubkey".into() })?;
    }

    let now = now_unix();
    let seq = store.next_quote_seq().map_err(|e| SwapError { code: 10000, detail: format!("{e:?}") })?;
    let request = format!("fake:{}:{seq}", req.amount);
    let quote_id = quote_id_from_counter("mint", seq, &request);
    let quote = MintQuoteResponse {
        quote: quote_id,
        request,
        amount: req.amount,
        unit,
        method: "bolt11".to_string(),
        state: "PAID".to_string(), // Fake Lightning backend immediately settles incoming invoices.
        amount_paid: req.amount,
        amount_issued: 0,
        updated_at: now,
        expiry: now + 3600,
        pubkey: req.pubkey.clone(),
    };
    store
        .insert_mint_quote(&quote)
        .map_err(|e| SwapError { code: 10000, detail: format!("{e:?}") })?;
    Ok(quote)
}

/// NUT-04 / NUT-20 / NUT-23: Mint blinded outputs for a paid BOLT11 quote.
pub fn process_mint_bolt11(
    req: &PostMintBolt11Request,
    config: &MintConfig,
    store: &MintStore,
) -> Result<PostMintBolt11Response, SwapError> {
    if req.outputs.is_empty() {
        return Err(SwapError { code: 11005, detail: "outputs must be non-empty".into() });
    }
    if req.outputs.len() > config.max_array_length {
        return Err(SwapError { code: 11015, detail: "max outputs exceeded".into() });
    }
    let quote = store
        .get_mint_quote(&req.quote)
        .map_err(|e| SwapError { code: 10000, detail: format!("{e:?}") })?
        .ok_or_else(|| SwapError { code: 20001, detail: "unknown mint quote".into() })?;

    let mintable = quote.amount_paid.saturating_sub(quote.amount_issued);
    if quote.amount_paid == 0 {
        return Err(SwapError { code: 20001, detail: "quote request is not paid".into() });
    }
    if mintable == 0 {
        return Err(SwapError { code: 20002, detail: "quote has already been issued".into() });
    }

    // NUT-20 verification if quote is locked to a pubkey.
    if let Some(ref pk_hex) = quote.pubkey {
        let sig = req.signature.as_deref().ok_or_else(|| SwapError {
            code: 20008,
            detail: "mint quote requires valid NUT-20 signature".into(),
        })?;
        if !verify_nut20_signature(pk_hex, &req.quote, &req.outputs, sig)? {
            return Err(SwapError {
                code: 20008,
                detail: "signature for mint request invalid".into(),
            });
        }
    }

    let keyset_map: BTreeMap<String, _> = config
        .keysets
        .iter()
        .map(|ks| (ks.id.to_ascii_lowercase(), ks))
        .collect();
    let now = now_unix();
    let mut output_bs = Vec::with_capacity(req.outputs.len());
    let mut seen_bs = HashSet::with_capacity(req.outputs.len());
    let mut parsed_outputs = Vec::with_capacity(req.outputs.len());
    let mut output_total: u64 = 0;

    for out in &req.outputs {
        let b_bytes = hex::decode(&out.b_blinded)
            .map_err(|_| SwapError { code: 10001, detail: "invalid B_ hex".into() })?;
        let b_point = PublicKey::from_slice(&b_bytes)
            .map_err(|_| SwapError { code: 10001, detail: "invalid B_ point".into() })?;
        let b_hex = hex::encode(b_point.serialize());
        if !seen_bs.insert(b_hex.clone()) {
            return Err(SwapError { code: 11008, detail: "duplicate outputs provided".into() });
        }
        let ks_id = out.id.to_ascii_lowercase();
        let ks = keyset_map
            .get(&ks_id)
            .ok_or_else(|| SwapError { code: 12001, detail: "keyset is not known".into() })?;
        if !ks.active {
            return Err(SwapError { code: 12002, detail: "keyset is inactive".into() });
        }
        if let Some(exp) = ks.final_expiry {
            if exp <= now {
                return Err(SwapError { code: 12003, detail: "keyset has expired".into() });
            }
        }
        if ks.unit != quote.unit {
            return Err(SwapError { code: 11010, detail: "output unit mismatch".into() });
        }
        if !ks.private_keys.contains_key(&out.amount) {
            return Err(SwapError { code: 12001, detail: "unknown output denomination".into() });
        }
        output_total = output_total
            .checked_add(out.amount)
            .ok_or_else(|| SwapError { code: 11005, detail: "output overflow".into() })?;
        output_bs.push(b_hex);
        parsed_outputs.push((out.amount, ks_id, b_point));
    }

    if output_total != mintable {
        return Err(SwapError {
            code: 11005,
            detail: format!("outputs ({output_total}) must equal mintable ({mintable})"),
        });
    }

    // Atomically claim quote issuance and output B_ points.
    store
        .claim_mint_quote(&req.quote, output_total, &output_bs, now)
        .map_err(|e| match e {
            StoreError::AlreadySpent => SwapError { code: 20002, detail: "quote already issued".into() },
            StoreError::OutputAlreadySigned => SwapError { code: 11003, detail: "outputs already signed".into() },
            other => SwapError { code: 10000, detail: format!("{other:?}") },
        })?;

    let mut signatures = Vec::with_capacity(parsed_outputs.len());
    for (amount, ks_id, b_point) in &parsed_outputs {
        let ks = keyset_map.get(ks_id).expect("validated keyset");
        let sk = ks.private_keys.get(amount).expect("validated amount");
        let (c_blinded, dleq) = create_dleq(b_point, sk)
            .map_err(|_| SwapError { code: 10000, detail: "signing failed".into() })?;
        signatures.push(WireBlindSignature {
            amount: *amount,
            id: ks.id.clone(),
            c_blinded: hex::encode(c_blinded.serialize()),
            dleq: Some(WireBlindSignatureDleq {
                e: hex::encode(dleq.e),
                s: hex::encode(dleq.s),
            }),
        });
    }

    let signed_pairs: Vec<(String, WireBlindSignature)> = output_bs
        .into_iter()
        .zip(signatures.iter().cloned())
        .collect();
    store
        .save_blind_signatures(&signed_pairs)
        .map_err(|e| SwapError { code: 10000, detail: format!("save mint sigs failed: {e:?}") })?;

    Ok(PostMintBolt11Response { signatures })
}

/// NUT-05 / NUT-23: Create a BOLT11 melt quote with a fake Lightning `fee_reserve`.
pub fn create_melt_quote_bolt11(
    req: &PostMeltQuoteBolt11Request,
    config: &MintConfig,
    store: &MintStore,
) -> Result<MeltQuoteResponse, SwapError> {
    let unit = req.unit.to_ascii_lowercase();
    if !config.keysets.iter().any(|k| k.active && k.unit == unit) {
        return Err(SwapError { code: 11013, detail: "unit is not supported".into() });
    }
    let invoice_amount = parse_fake_invoice_amount(&req.request)?;
    let amount = match req.options.as_ref().and_then(|o| o.mpp.as_ref()) {
        Some(mpp) => {
            if mpp.amount == 0 || mpp.amount % 1000 != 0 {
                return Err(SwapError {
                    code: 11006,
                    detail: "NUT-15 mpp.amount must be a positive multiple of 1000 msat for sat".into(),
                });
            }
            let partial_sats = mpp.amount / 1000;
            if partial_sats > invoice_amount {
                return Err(SwapError {
                    code: 11006,
                    detail: "NUT-15 mpp.amount exceeds invoice total".into(),
                });
            }
            partial_sats
        }
        None => invoice_amount,
    };
    let fee_reserve = fake_fee_reserve(amount);
    let now = now_unix();
    let seq = store.next_quote_seq().map_err(|e| SwapError { code: 10000, detail: format!("{e:?}") })?;
    let quote_id = quote_id_from_counter("melt", seq, &req.request);
    let quote = MeltQuoteResponse {
        quote: quote_id,
        request: req.request.clone(),
        amount,
        unit,
        method: "bolt11".to_string(),
        fee_reserve,
        state: "UNPAID".to_string(),
        expiry: now + 3600,
        payment_preimage: None,
        change: None,
    };
    store
        .insert_melt_quote(&quote)
        .map_err(|e| SwapError { code: 10000, detail: format!("{e:?}") })?;
    Ok(quote)
}

/// NUT-05 / NUT-08 / NUT-23: Execute a BOLT11 melt against the fake Lightning backend and return NUT-08 change.
pub fn process_melt_bolt11(
    req: &PostMeltBolt11Request,
    config: &MintConfig,
    store: &MintStore,
) -> Result<MeltQuoteResponse, SwapError> {
    if req.inputs.is_empty() {
        return Err(SwapError { code: 11005, detail: "inputs must be non-empty".into() });
    }
    if req.inputs.len() > config.max_array_length {
        return Err(SwapError { code: 11014, detail: "max inputs exceeded".into() });
    }
    let mut quote = store
        .get_melt_quote(&req.quote)
        .map_err(|e| SwapError { code: 10000, detail: format!("{e:?}") })?
        .ok_or_else(|| SwapError { code: 20001, detail: "unknown melt quote".into() })?;

    if quote.state == "PENDING" {
        return Err(SwapError { code: 20005, detail: "quote is pending".into() });
    }
    if quote.state == "PAID" {
        return Err(SwapError { code: 20006, detail: "invoice already paid".into() });
    }

    let now = now_unix();
    let keyset_map: BTreeMap<String, _> = config
        .keysets
        .iter()
        .map(|ks| (ks.id.to_ascii_lowercase(), ks))
        .collect();
    let fee_map: BTreeMap<String, u64> = config
        .keysets
        .iter()
        .map(|ks| (ks.id.to_ascii_lowercase(), ks.input_fee_ppk))
        .collect();

    // 1. Validate inputs.
    let mut input_ys = Vec::with_capacity(req.inputs.len());
    let mut seen_ys = HashSet::with_capacity(req.inputs.len());
    let mut input_ks_ids = Vec::with_capacity(req.inputs.len());
    let mut input_total: u64 = 0;

    for proof in &req.inputs {
        let y_point = hash_to_curve(proof.secret.as_bytes())
            .map_err(|_| SwapError { code: 10001, detail: "hash_to_curve failed".into() })?;
        let y_hex = hex::encode(y_point.serialize());
        if !seen_ys.insert(y_hex.clone()) {
            return Err(SwapError { code: 11007, detail: "duplicate inputs provided".into() });
        }
        let ks_id = proof.id.to_ascii_lowercase();
        let ks = keyset_map
            .get(&ks_id)
            .ok_or_else(|| SwapError { code: 12001, detail: "keyset is not known".into() })?;
        if ks.unit != quote.unit {
            return Err(SwapError { code: 11010, detail: "input unit mismatch".into() });
        }
        if let Some(exp) = ks.final_expiry {
            if exp <= now {
                return Err(SwapError { code: 12003, detail: "keyset has expired".into() });
            }
        }
        let sk = ks
            .private_keys
            .get(&proof.amount)
            .ok_or_else(|| SwapError { code: 10001, detail: "unknown denomination".into() })?;
        let c_bytes = hex::decode(&proof.c)
            .map_err(|_| SwapError { code: 10001, detail: "invalid C hex".into() })?;
        let c_point = PublicKey::from_slice(&c_bytes)
            .map_err(|_| SwapError { code: 10001, detail: "invalid C point".into() })?;
        let valid = verify_proof(proof.secret.as_bytes(), &c_point, sk)
            .map_err(|_| SwapError { code: 10001, detail: "proof verification failed".into() })?;
        if !valid {
            return Err(SwapError { code: 10001, detail: "proof verification failed".into() });
        }
        input_total = input_total
            .checked_add(proof.amount)
            .ok_or_else(|| SwapError { code: 11005, detail: "input overflow".into() })?;
        input_ys.push(y_hex);
        input_ks_ids.push(ks_id);
    }

    let id_refs: Vec<&str> = input_ks_ids.iter().map(String::as_str).collect();
    let input_fee = calculate_input_fee(&id_refs, &fee_map)
        .map_err(|_| SwapError { code: 11005, detail: "fee calculation failed".into() })?;
    let required = quote
        .amount
        .saturating_add(quote.fee_reserve)
        .saturating_add(input_fee);
    if input_total < required {
        return Err(SwapError {
            code: 11005,
            detail: format!("inputs ({input_total}) < required ({required})"),
        });
    }

    // 2. Validate optional NUT-08 blank outputs (must belong to active keysets of quote.unit).
    let mut blank_outputs = Vec::new();
    let mut blank_bs = Vec::new();
    let mut seen_bs = HashSet::new();
    if let Some(ref outs) = req.outputs {
        if outs.len() > config.max_array_length {
            return Err(SwapError { code: 11015, detail: "max outputs exceeded".into() });
        }
        for out in outs {
            let b_bytes = hex::decode(&out.b_blinded)
                .map_err(|_| SwapError { code: 10001, detail: "invalid blank B_ hex".into() })?;
            let b_point = PublicKey::from_slice(&b_bytes)
                .map_err(|_| SwapError { code: 10001, detail: "invalid blank B_ point".into() })?;
            let b_hex = hex::encode(b_point.serialize());
            if !seen_bs.insert(b_hex.clone()) {
                return Err(SwapError { code: 11008, detail: "duplicate blank outputs".into() });
            }
            let ks_id = out.id.to_ascii_lowercase();
            let ks = keyset_map
                .get(&ks_id)
                .ok_or_else(|| SwapError { code: 12001, detail: "keyset is not known".into() })?;
            if !ks.active {
                return Err(SwapError { code: 12002, detail: "keyset is inactive".into() });
            }
            if ks.unit != quote.unit {
                return Err(SwapError { code: 11010, detail: "blank output unit mismatch".into() });
            }
            blank_bs.push(b_hex);
            blank_outputs.push((ks_id, b_point));
        }
    }

    // 2b. Verify NUT-10/11/14 spending conditions before touching DB state.
    verify_spending_conditions(
        &req.inputs,
        req.outputs.as_deref().unwrap_or(&[]),
        Some(&req.quote),
        now,
    )?;

    // 3. TX1: Atomically mark quote PENDING and inputs PENDING.
    store
        .reserve_melt(&req.quote, &input_ys, &blank_bs)
        .map_err(|e| match e {
            StoreError::AlreadySpent => SwapError { code: 11001, detail: "proofs already spent".into() },
            StoreError::AlreadyPending => SwapError { code: 11002, detail: "proofs are pending".into() },
            StoreError::OutputAlreadySigned => SwapError { code: 11003, detail: "outputs already signed".into() },
            other => SwapError { code: 10000, detail: format!("{other:?}") },
        })?;

    // 4. Fake Lightning payment settles for `actual_fee = 1` sat (less than `fee_reserve >= 2`).
    let actual_fee: u64 = 1.min(quote.fee_reserve);
    let total_paid = quote.amount.saturating_add(actual_fee);
    let preimage = hex::encode(Sha256::digest(format!("preimage:{}", quote.quote).as_bytes()));

    // 5. NUT-08 change signing: imprint power-of-two change onto leading blank outputs.
    let change_target = input_total.saturating_sub(total_paid).saturating_sub(input_fee);
    let mut change_sigs = Vec::new();
    let mut change_signed_pairs = Vec::new();
    if change_target > 0 && !blank_outputs.is_empty() {
        let split = split_power_of_two(change_target);
        for (idx, &amt) in split.iter().enumerate() {
            let Some((ks_id, b_point)) = blank_outputs.get(idx) else {
                break; // Fewer blank outputs than split amounts: return what fits.
            };
            let ks = keyset_map.get(ks_id).expect("validated keyset");
            let Some(sk) = ks.private_keys.get(&amt) else {
                break; // Stop rather than skipping an index and misaligning subsequent blanks.
            };
            let (c_blinded, dleq) = create_dleq(b_point, sk)
                .map_err(|_| SwapError { code: 10000, detail: "change signing failed".into() })?;
            let sig = WireBlindSignature {
                amount: amt,
                id: ks.id.clone(),
                c_blinded: hex::encode(c_blinded.serialize()),
                dleq: Some(WireBlindSignatureDleq {
                    e: hex::encode(dleq.e),
                    s: hex::encode(dleq.s),
                }),
            };
            change_signed_pairs.push((blank_bs[idx].clone(), sig.clone()));
            change_sigs.push(sig);
        }
    }

    // 6. TX2: Finalize melt quote PAID, inputs SPENT (with witnesses), and persist change sigs.
    let input_witnesses: Vec<(String, Option<String>)> = input_ys
        .iter()
        .cloned()
        .zip(req.inputs.iter().map(|p| p.witness.clone()))
        .collect();
    store
        .finalize_melt(&req.quote, &input_witnesses, &preimage, &change_signed_pairs)
        .map_err(|e| SwapError { code: 10000, detail: format!("finalize melt failed: {e:?}") })?;

    quote.state = "PAID".to_string();
    quote.payment_preimage = Some(preimage);
    quote.change = if change_sigs.is_empty() { None } else { Some(change_sigs) };
    Ok(quote)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dhke::{blind_message, unblind_signature};
    use secp256k1::{Keypair, SecretKey};

    #[test]
    fn nut08_blank_output_counts() {
        assert_eq!(calculate_blank_outputs(0), 0);
        assert_eq!(calculate_blank_outputs(1), 1);
        assert_eq!(calculate_blank_outputs(2), 1);
        assert_eq!(calculate_blank_outputs(3), 2);
        assert_eq!(calculate_blank_outputs(4), 2);
        assert_eq!(calculate_blank_outputs(1000), 10);
    }

    #[test]
    fn nut20_official_test_vector() {
        let pubkey = "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
        let quote = "0192d3c0-7e8a-7c3d-8e9f-1a2b3c4d5e6f";
        let outputs = vec![
            WireBlindedMessage {
                amount: 1,
                id: "009a1f293253e41e".into(),
                b_blinded: "036d6caac248af96f6afa7f904f550253a0f3ef3f5aa2fe6838a95b216691468e2".into(),
            },
            WireBlindedMessage {
                amount: 1,
                id: "009a1f293253e41e".into(),
                b_blinded: "021f8a566c205633d029094747d2e18f44e05993dda7a5f88f496078205f656e59".into(),
            },
        ];
        let sig = "4881093a332ff7c79f3e598ce5b249d64978b47165a0b19c18adf0ced0246228e61e702f0abaf1bf27b92be4336bdbabacfbe4c914076386b3c66fdcd0b3480e";

        let msg = build_nut20_message(quote, &outputs).unwrap();
        let digest_hex = hex::encode(Sha256::digest(&msg));
        assert_eq!(
            digest_hex,
            "c164fd384879f74ab6ea2e7cf13d90ed42e6df9d5de607eeb5c9cc7d36fb1c21"
        );
        assert_eq!(verify_nut20_signature(pubkey, quote, &outputs, sig), Ok(true));
    }

    #[test]
    fn full_bolt11_mint_nut20_and_melt_with_nut08_change() {
        let cfg = MintConfig::default(); // active sat keyset with 100 ppk input fee
        let store = MintStore::open_in_memory().expect("sqlite");
        let ks = &cfg.keysets[0];

        // 1. Create NUT-20 locked mint quote for 20 sats.
        let mut sk_bytes = [0u8; 32];
        sk_bytes[31] = 42;
        let lock_sk = SecretKey::from_slice(&sk_bytes).unwrap();
        let lock_pk = PublicKey::from_secret_key(SECP256K1, &lock_sk);
        let quote = create_mint_quote_bolt11(
            &PostMintQuoteBolt11Request {
                amount: 20,
                unit: "sat".into(),
                description: Some("test mint".into()),
                pubkey: Some(hex::encode(lock_pk.serialize())),
            },
            &cfg,
            &store,
        )
        .expect("mint quote");
        assert_eq!(quote.amount_paid, 20);

        // 2. Mint 16 + 4 = 20 sats with NUT-20 Schnorr signature.
        let r1 = SecretKey::from_slice(&[1u8; 32]).unwrap();
        let r2 = SecretKey::from_slice(&[2u8; 32]).unwrap();
        let b1 = blind_message(b"mint-sec-16", &r1).unwrap();
        let b2 = blind_message(b"mint-sec-4", &r2).unwrap();
        let outputs = vec![
            WireBlindedMessage { amount: 16, id: ks.id.clone(), b_blinded: hex::encode(b1.serialize()) },
            WireBlindedMessage { amount: 4, id: ks.id.clone(), b_blinded: hex::encode(b2.serialize()) },
        ];

        // Missing signature fails with 20008.
        let unsigned = process_mint_bolt11(
            &PostMintBolt11Request { quote: quote.quote.clone(), outputs: outputs.clone(), signature: None },
            &cfg,
            &store,
        );
        assert_eq!(unsigned.unwrap_err().code, 20008);

        // Sign NUT-20 message and mint.
        let msg_bytes = build_nut20_message(&quote.quote, &outputs).unwrap();
        let digest: [u8; 32] = Sha256::digest(&msg_bytes).into();
        let kp = Keypair::from_secret_key(SECP256K1, &lock_sk);
        let sig = SECP256K1.sign_schnorr_no_aux_rand(&Message::from_digest(digest), &kp);

        let mint_resp = process_mint_bolt11(
            &PostMintBolt11Request {
                quote: quote.quote.clone(),
                outputs,
                signature: Some(hex::encode(sig.as_ref())),
            },
            &cfg,
            &store,
        )
        .expect("mint ok");
        assert_eq!(mint_resp.signatures.len(), 2);

        // Unblind the 16-sat proof.
        let c1_ = PublicKey::from_slice(&hex::decode(&mint_resp.signatures[0].c_blinded).unwrap()).unwrap();
        let c1 = unblind_signature(&c1_, &r1, ks.public_keys.get(&16).unwrap()).unwrap();
        let proof16 = WireProof {
            amount: 16,
            id: ks.id.clone(),
            secret: "mint-sec-16".into(),
            c: hex::encode(c1.serialize()),
            witness: None,
        };

        // 3. Melt 10 sats (fee_reserve = 2, input_fee = 1 -> required 13 <= 16).
        // Fake backend settles for actual_fee = 1 (total_paid = 11), so change = 16 - 11 - 1 = 4 sats!
        let melt_quote = create_melt_quote_bolt11(
            &PostMeltQuoteBolt11Request { request: "fake:10:abc".into(), unit: "sat".into(), options: None },
            &cfg,
            &store,
        )
        .expect("melt quote");
        assert_eq!(melt_quote.fee_reserve, 2);

        let blanks: Vec<WireBlindedMessage> = (0..calculate_blank_outputs(6))
            .map(|i| {
                let r = SecretKey::from_slice(&[(10 + i) as u8; 32]).unwrap();
                let b = blind_message(format!("blank-{i}").as_bytes(), &r).unwrap();
                WireBlindedMessage { amount: 0, id: ks.id.clone(), b_blinded: hex::encode(b.serialize()) }
            })
            .collect();

        let melted = process_melt_bolt11(
            &PostMeltBolt11Request {
                quote: melt_quote.quote.clone(),
                inputs: vec![proof16],
                outputs: Some(blanks),
                prefer_async: false,
            },
            &cfg,
            &store,
        )
        .expect("melt ok");
        assert_eq!(melted.state, "PAID");
        assert!(melted.payment_preimage.is_some());
        let change = melted.change.expect("NUT-08 change returned");
        let change_sum: u64 = change.iter().map(|s| s.amount).sum();
        assert_eq!(change_sum, 4);
    }
}
