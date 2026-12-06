use std::collections::{BTreeMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

use secp256k1::PublicKey;
use serde::{Deserialize, Serialize};

use crate::conditions::verify_spending_conditions;
use crate::dhke::{create_dleq, hash_to_curve, verify_proof};
use crate::keyset::calculate_input_fee;
use crate::store::{MintStore, StoreError};
use crate::MintConfig;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WireProof {
    pub amount: u64,
    pub id: String,
    pub secret: String,
    #[serde(rename = "C")]
    pub c: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub witness: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WireBlindedMessage {
    pub amount: u64,
    pub id: String,
    #[serde(rename = "B_")]
    pub b_blinded: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WireBlindSignatureDleq {
    pub e: String,
    pub s: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WireBlindSignature {
    pub amount: u64,
    pub id: String,
    #[serde(rename = "C_")]
    pub c_blinded: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dleq: Option<WireBlindSignatureDleq>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PostSwapRequest {
    pub inputs: Vec<WireProof>,
    pub outputs: Vec<WireBlindedMessage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PostSwapResponse {
    pub signatures: Vec<WireBlindSignature>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PostCheckStateRequest {
    #[serde(rename = "Ys")]
    pub ys: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProofStateEntry {
    #[serde(rename = "Y")]
    pub y: String,
    pub state: String,
    pub witness: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PostCheckStateResponse {
    pub states: Vec<ProofStateEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SwapError {
    pub code: u32,
    pub detail: String,
}

impl SwapError {
    pub(crate) fn new(code: u32, detail: impl Into<String>) -> Self {
        Self {
            code,
            detail: detail.into(),
        }
    }
}

fn parse_pubkey(hex_str: &str) -> Result<PublicKey, SwapError> {
    let bytes = hex::decode(hex_str).map_err(|_| SwapError::new(10001, "invalid point hex"))?;
    PublicKey::from_slice(&bytes).map_err(|_| SwapError::new(10001, "invalid secp256k1 point"))
}

fn current_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// NUT-03 atomic swap: validate -> TX1 reserve PENDING -> blind-sign + DLEQ -> TX2 finalize SPENT.
pub fn process_swap(
    req: &PostSwapRequest,
    config: &MintConfig,
    store: &MintStore,
) -> Result<PostSwapResponse, SwapError> {
    if req.inputs.is_empty() || req.outputs.is_empty() {
        return Err(SwapError::new(11005, "inputs and outputs must be non-empty"));
    }
    if req.inputs.len() > config.max_array_length {
        return Err(SwapError::new(11014, "max inputs exceeded"));
    }
    if req.outputs.len() > config.max_array_length {
        return Err(SwapError::new(11015, "max outputs exceeded"));
    }

    let now = current_unix_secs();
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

    // 1. Validate inputs: duplicate Y, keyset existence/expiry, single unit, BDHKE signature.
    let mut input_ys = Vec::with_capacity(req.inputs.len());
    let mut seen_ys = HashSet::with_capacity(req.inputs.len());
    let mut input_ks_ids: Vec<String> = Vec::with_capacity(req.inputs.len());
    let mut input_unit: Option<&str> = None;
    let mut input_total: u64 = 0;

    for proof in &req.inputs {
        let y_point = hash_to_curve(proof.secret.as_bytes())
            .map_err(|_| SwapError::new(10001, "hash_to_curve failed"))?;
        let y_hex = hex::encode(y_point.serialize());
        if !seen_ys.insert(y_hex.clone()) {
            return Err(SwapError::new(11007, "duplicate inputs provided"));
        }
        input_ys.push(y_hex);

        let ks_id = proof.id.to_ascii_lowercase();
        let ks = keyset_map
            .get(&ks_id)
            .ok_or_else(|| SwapError::new(12001, "keyset is not known"))?;
        if let Some(exp) = ks.final_expiry {
            if exp <= now {
                return Err(SwapError::new(12003, "keyset has expired"));
            }
        }
        match input_unit {
            None => input_unit = Some(ks.unit.as_str()),
            Some(u) if u != ks.unit => {
                return Err(SwapError::new(11009, "inputs of multiple units"));
            }
            _ => {}
        }

        let sk = ks
            .private_keys
            .get(&proof.amount)
            .ok_or_else(|| SwapError::new(10001, "unknown denomination in keyset"))?;
        let c_point = parse_pubkey(&proof.c)?;
        let valid = verify_proof(proof.secret.as_bytes(), &c_point, sk)
            .map_err(|_| SwapError::new(10001, "proof verification failed"))?;
        if !valid {
            return Err(SwapError::new(10001, "proof verification failed"));
        }

        input_total = input_total
            .checked_add(proof.amount)
            .ok_or_else(|| SwapError::new(11005, "input amount overflow"))?;
        input_ks_ids.push(ks_id);
    }

    // 2. Validate outputs: duplicate B_, active & unexpired keyset, matching unit.
    let mut output_bs = Vec::with_capacity(req.outputs.len());
    let mut seen_bs = HashSet::with_capacity(req.outputs.len());
    let mut output_unit: Option<&str> = None;
    let mut output_total: u64 = 0;
    let mut parsed_outputs = Vec::with_capacity(req.outputs.len());

    for out in &req.outputs {
        let b_point = parse_pubkey(&out.b_blinded)?;
        let b_hex = hex::encode(b_point.serialize());
        if !seen_bs.insert(b_hex.clone()) {
            return Err(SwapError::new(11008, "duplicate outputs provided"));
        }
        output_bs.push(b_hex);

        let ks_id = out.id.to_ascii_lowercase();
        let ks = keyset_map
            .get(&ks_id)
            .ok_or_else(|| SwapError::new(12001, "keyset is not known"))?;
        if !ks.active {
            return Err(SwapError::new(12002, "keyset is inactive, cannot sign"));
        }
        if let Some(exp) = ks.final_expiry {
            if exp <= now {
                return Err(SwapError::new(12003, "keyset has expired"));
            }
        }
        match output_unit {
            None => output_unit = Some(ks.unit.as_str()),
            Some(u) if u != ks.unit => {
                return Err(SwapError::new(11009, "outputs of multiple units"));
            }
            _ => {}
        }
        if !ks.private_keys.contains_key(&out.amount) {
            return Err(SwapError::new(12001, "unknown output denomination"));
        }

        output_total = output_total
            .checked_add(out.amount)
            .ok_or_else(|| SwapError::new(11005, "output amount overflow"))?;
        parsed_outputs.push((out.amount, ks_id, b_point));
    }

    if input_unit != output_unit {
        return Err(SwapError::new(
            11010,
            "inputs and outputs not of same unit",
        ));
    }

    // 3. Strict balance check: sum(inputs) - fees == sum(outputs).
    let id_refs: Vec<&str> = input_ks_ids.iter().map(String::as_str).collect();
    let fees = calculate_input_fee(&id_refs, &fee_map)
        .map_err(|_| SwapError::new(11005, "fee calculation failed"))?;
    let expected_out = input_total
        .checked_sub(fees)
        .ok_or_else(|| SwapError::new(11005, "inputs do not cover fees"))?;
    if output_total != expected_out {
        return Err(SwapError::new(
            11005,
            format!("not balanced: inputs({input_total}) - fees({fees}) != outputs({output_total})"),
        ));
    }

    // 3b. Verify NUT-10/11/14 spending conditions before touching DB state.
    verify_spending_conditions(&req.inputs, &req.outputs, None, now)?;

    // 4. TX1: Atomically reserve inputs as PENDING and claim output B_ values.
    store.reserve_swap(&input_ys, &output_bs).map_err(|e| match e {
        StoreError::AlreadySpent => SwapError::new(11001, "proofs already spent"),
        StoreError::AlreadyPending => SwapError::new(11002, "proofs are pending"),
        StoreError::OutputAlreadySigned => SwapError::new(11003, "outputs already signed"),
        StoreError::Db(msg) => SwapError::new(10000, msg),
    })?;

    // 5. Blind-sign outputs + attach NUT-12 DLEQ outside the DB lock; roll back on error.
    let mut signatures = Vec::with_capacity(parsed_outputs.len());
    for (amount, ks_id, b_point) in &parsed_outputs {
        let ks = keyset_map.get(ks_id).expect("validated keyset");
        let sk = ks.private_keys.get(amount).expect("validated amount");
        let (c_blinded, dleq) = match create_dleq(b_point, sk) {
            Ok(pair) => pair,
            Err(_) => {
                let _ = store.rollback_swap(&input_ys, &output_bs);
                return Err(SwapError::new(10000, "signing failed"));
            }
        };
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

    // 6. TX2: Finalize inputs PENDING -> SPENT, persist witnesses & blind signatures.
    let signed_pairs: Vec<(String, WireBlindSignature)> = output_bs
        .iter()
        .cloned()
        .zip(signatures.iter().cloned())
        .collect();
    let input_witnesses: Vec<(String, Option<String>)> = input_ys
        .iter()
        .cloned()
        .zip(req.inputs.iter().map(|p| p.witness.clone()))
        .collect();
    if let Err(err) = store.finalize_swap(&input_witnesses, &signed_pairs) {
        let _ = store.rollback_swap(&input_ys, &output_bs);
        return Err(SwapError::new(10000, format!("finalize failed: {err:?}")));
    }

    Ok(PostSwapResponse { signatures })
}

/// NUT-07 checkstate: look up each Y-point's state in request order.
pub fn process_checkstate(
    req: &PostCheckStateRequest,
    config: &MintConfig,
    store: &MintStore,
) -> Result<PostCheckStateResponse, SwapError> {
    if req.ys.len() > config.max_array_length {
        return Err(SwapError::new(11014, "max Ys exceeded"));
    }
    let normalized: Vec<String> = req.ys.iter().map(|y| y.to_ascii_lowercase()).collect();
    let rows = store
        .check_states(&normalized)
        .map_err(|e| SwapError::new(10000, format!("checkstate failed: {e:?}")))?;

    let states = rows
        .into_iter()
        .zip(req.ys.iter())
        .map(|((_, state, witness), orig_y)| ProofStateEntry {
            y: orig_y.clone(),
            state: state.as_str().to_string(),
            witness,
        })
        .collect();
    Ok(PostCheckStateResponse { states })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dhke::{blind_message, sign_blinded_message, unblind_signature, verify_dleq, BlindSignatureDleq};
    use secp256k1::SecretKey;

    fn scalar(byte: u8) -> SecretKey {
        let mut bytes = [0u8; 32];
        bytes[31] = byte;
        SecretKey::from_slice(&bytes).expect("valid scalar")
    }

    fn issue_proof(cfg: &MintConfig, amount: u64, secret: &str, r_byte: u8) -> WireProof {
        let ks = &cfg.keysets[0];
        let sk = ks.private_keys.get(&amount).expect("denomination");
        let pk = ks.public_keys.get(&amount).expect("pubkey");
        let r = scalar(r_byte);
        let b_ = blind_message(secret.as_bytes(), &r).expect("blind");
        let c_ = sign_blinded_message(&b_, sk).expect("sign");
        let c = unblind_signature(&c_, &r, pk).expect("unblind");
        WireProof {
            amount,
            id: ks.id.clone(),
            secret: secret.to_string(),
            c: hex::encode(c.serialize()),
            witness: None,
        }
    }

    #[test]
    fn swap_end_to_end_double_spend_and_checkstate() {
        let cfg = MintConfig::default(); // active sat keyset with 100 ppk input fee
        let store = MintStore::open_in_memory().expect("in-memory sqlite");
        let ks = &cfg.keysets[0];

        // Mint 4 + 2 = 6 sats; 2 inputs @ 100 ppk = 200 ppk -> 1 sat fee -> 5 sats output (1 + 4).
        let p1 = issue_proof(&cfg, 4, "alice-secret-1", 11);
        let p2 = issue_proof(&cfg, 2, "alice-secret-2", 12);
        let y1 = hex::encode(hash_to_curve(p1.secret.as_bytes()).unwrap().serialize());
        let y2 = hex::encode(hash_to_curve(p2.secret.as_bytes()).unwrap().serialize());

        let r_out1 = scalar(21);
        let r_out2 = scalar(22);
        let b_out1 = blind_message(b"carol-secret-1", &r_out1).expect("blind");
        let b_out2 = blind_message(b"carol-secret-2", &r_out2).expect("blind");

        // Before swap, checkstate reports UNSPENT.
        let before = process_checkstate(
            &PostCheckStateRequest {
                ys: vec![y1.clone(), y2.clone()],
            },
            &cfg,
            &store,
        )
        .expect("checkstate");
        assert_eq!(before.states[0].state, "UNSPENT");
        assert_eq!(before.states[1].state, "UNSPENT");

        // Swap succeeds and attaches valid NUT-12 DLEQ proofs.
        let swap_req = PostSwapRequest {
            inputs: vec![p1.clone(), p2.clone()],
            outputs: vec![
                WireBlindedMessage {
                    amount: 1,
                    id: ks.id.clone(),
                    b_blinded: hex::encode(b_out1.serialize()),
                },
                WireBlindedMessage {
                    amount: 4,
                    id: ks.id.clone(),
                    b_blinded: hex::encode(b_out2.serialize()),
                },
            ],
        };
        let resp = process_swap(&swap_req, &cfg, &store).expect("swap ok");
        assert_eq!(resp.signatures.len(), 2);
        let dleq0 = resp.signatures[0].dleq.as_ref().expect("dleq present");
        let c_out0 = parse_pubkey(&resp.signatures[0].c_blinded).expect("C_");
        let e0: [u8; 32] = hex::decode(&dleq0.e).unwrap().try_into().unwrap();
        let s0: [u8; 32] = hex::decode(&dleq0.s).unwrap().try_into().unwrap();
        assert!(verify_dleq(
            &b_out1,
            &c_out0,
            &BlindSignatureDleq { e: e0, s: s0 },
            ks.public_keys.get(&1).unwrap(),
        )
        .unwrap());

        // Double-spend attempt fails with 11001 (proofs already spent).
        let replay = process_swap(&swap_req, &cfg, &store).expect_err("double spend rejected");
        assert_eq!(replay.code, 11001);

        // Checkstate now reports SPENT for Alice's Ys and UNSPENT for Carol's new Y.
        let y_carol = hex::encode(hash_to_curve(b"carol-secret-1").unwrap().serialize());
        let after = process_checkstate(
            &PostCheckStateRequest {
                ys: vec![y1, y_carol],
            },
            &cfg,
            &store,
        )
        .expect("checkstate");
        assert_eq!(after.states[0].state, "SPENT");
        assert_eq!(after.states[1].state, "UNSPENT");
    }

    #[test]
    fn swap_rejects_duplicate_inputs_and_unbalanced_amounts() {
        let cfg = MintConfig::default();
        let store = MintStore::open_in_memory().expect("sqlite");
        let ks = &cfg.keysets[0];
        let p1 = issue_proof(&cfg, 4, "dup-secret", 31);
        let b_out = blind_message(b"out-secret", &scalar(32)).expect("blind");

        let dup_req = PostSwapRequest {
            inputs: vec![p1.clone(), p1.clone()],
            outputs: vec![WireBlindedMessage {
                amount: 4,
                id: ks.id.clone(),
                b_blinded: hex::encode(b_out.serialize()),
            }],
        };
        assert_eq!(process_swap(&dup_req, &cfg, &store).unwrap_err().code, 11007);

        // Unbalanced: 4 sat input - 1 sat fee = 3 sats, but requesting 4 sats output.
        let unbal_req = PostSwapRequest {
            inputs: vec![p1],
            outputs: vec![WireBlindedMessage {
                amount: 4,
                id: ks.id.clone(),
                b_blinded: hex::encode(b_out.serialize()),
            }],
        };
        assert_eq!(
            process_swap(&unbal_req, &cfg, &store).unwrap_err().code,
            11005
        );
    }
}
