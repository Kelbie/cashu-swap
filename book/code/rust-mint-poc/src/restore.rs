use std::collections::HashSet;

use secp256k1::PublicKey;
use serde::{Deserialize, Serialize};

use crate::store::MintStore;
use crate::swap::{SwapError, WireBlindSignature, WireBlindedMessage};
use crate::MintConfig;

#[derive(Debug, Clone, Deserialize)]
pub struct PostRestoreRequest {
    pub outputs: Vec<WireBlindedMessage>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PostRestoreResponse {
    pub outputs: Vec<WireBlindedMessage>,
    pub signatures: Vec<WireBlindSignature>,
}

/// NUT-09: Look up previously issued blind signatures by `B_` point alone.
/// Returns an order-preserving filtered subset of `(outputs, signatures)` for
/// outputs that were actually signed (including inactive/expired keysets).
/// Unsigned or pending `B_` rows (`c_ IS NULL`) are omitted.
pub fn process_restore(
    req: &PostRestoreRequest,
    config: &MintConfig,
    store: &MintStore,
) -> Result<PostRestoreResponse, SwapError> {
    if req.outputs.is_empty() {
        return Ok(PostRestoreResponse {
            outputs: Vec::new(),
            signatures: Vec::new(),
        });
    }
    if req.outputs.len() > config.max_array_length {
        return Err(SwapError::new(11015, "max outputs exceeded"));
    }

    let mut normalized_bs = Vec::with_capacity(req.outputs.len());
    let mut seen_bs = HashSet::with_capacity(req.outputs.len());
    for out in &req.outputs {
        let bytes = hex::decode(&out.b_blinded)
            .map_err(|_| SwapError::new(10001, "invalid B_ hex"))?;
        let point = PublicKey::from_slice(&bytes)
            .map_err(|_| SwapError::new(10001, "invalid B_ point"))?;
        let b_hex = hex::encode(point.serialize());
        if !seen_bs.insert(b_hex.clone()) {
            return Err(SwapError::new(11008, "duplicate outputs provided"));
        }
        normalized_bs.push(b_hex);
    }

    let found = store
        .get_blind_signatures(&normalized_bs)
        .map_err(|e| {
            SwapError::new(10000, format!("restore failed: {e:?}"))
        })?;

    let mut outputs = Vec::new();
    let mut signatures = Vec::new();
    for (orig_out, maybe_sig) in req.outputs.iter().zip(found.into_iter()) {
        if let Some(sig) = maybe_sig {
            outputs.push(orig_out.clone());
            signatures.push(sig);
        }
    }

    Ok(PostRestoreResponse {
        outputs,
        signatures,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dhke::blind_message;
    use crate::http::route_request;
    use crate::quotes::{
        create_mint_quote_bolt11, process_mint_bolt11, PostMintBolt11Request,
        PostMintQuoteBolt11Request,
    };

    #[test]
    fn restore_returns_filtered_subset_across_rotated_keysets() {
        let mut cfg = MintConfig::default();
        let store = MintStore::open_in_memory().expect("sqlite");
        let old_ks_id = cfg.keysets[0].id.clone();

        // Mint 2 outputs (4 + 8 = 12 sats) on the initial keyset.
        let quote = create_mint_quote_bolt11(
            &PostMintQuoteBolt11Request {
                amount: 12,
                unit: "sat".into(),
                description: None,
                pubkey: None,
            },
            &cfg,
            &store,
        )
        .expect("mint quote");

        let r0 = secp256k1::SecretKey::from_slice(&[1u8; 32]).expect("r0");
        let r1 = secp256k1::SecretKey::from_slice(&[2u8; 32]).expect("r1");
        let r_unknown = secp256k1::SecretKey::from_slice(&[3u8; 32]).expect("r_u");
        let b0 = blind_message(b"restore-secret-0", &r0).expect("b0");
        let b1 = blind_message(b"restore-secret-1", &r1).expect("b1");
        let b_unknown = blind_message(b"restore-unknown", &r_unknown).expect("b_u");

        let mint_resp = process_mint_bolt11(
            &PostMintBolt11Request {
                quote: quote.quote,
                outputs: vec![
                    WireBlindedMessage {
                        amount: 4,
                        id: old_ks_id.clone(),
                        b_blinded: hex::encode(b0.serialize()),
                    },
                    WireBlindedMessage {
                        amount: 8,
                        id: old_ks_id.clone(),
                        b_blinded: hex::encode(b1.serialize()),
                    },
                ],
                signature: None,
            },
            &cfg,
            &store,
        )
        .expect("mint ok");
        assert_eq!(mint_resp.signatures.len(), 2);

        // Rotate keyset so old_ks_id is now inactive.
        let _new_ks_id = cfg.rotate_keyset(b"mastering-cashu-seed-v2", "sat", 16, 100, None);
        assert!(!cfg.keysets[0].active);

        // Query /v1/restore with placeholder amount=0, mixing unknown and known B_ points.
        let req_body = serde_json::to_string(&serde_json::json!({
            "outputs": [
                { "amount": 0, "id": old_ks_id, "B_": hex::encode(b_unknown.serialize()) },
                { "amount": 0, "id": old_ks_id, "B_": hex::encode(b1.serialize()) },
                { "amount": 0, "id": old_ks_id, "B_": hex::encode(b0.serialize()) }
            ]
        }))
        .expect("json");

        let http_res = route_request("POST", "/v1/restore", &req_body, &cfg, &store);
        assert_eq!(http_res.status, 200);
        let restored: PostRestoreResponse =
            serde_json::from_str(&http_res.body).expect("parse restore");

        // Unknown output omitted; order of matched outputs preserved (b1 then b0).
        assert_eq!(restored.outputs.len(), 2);
        assert_eq!(restored.signatures.len(), 2);
        assert_eq!(restored.outputs[0].b_blinded, hex::encode(b1.serialize()));
        assert_eq!(restored.signatures[0], mint_resp.signatures[1]);
        assert_eq!(restored.outputs[1].b_blinded, hex::encode(b0.serialize()));
        assert_eq!(restored.signatures[1], mint_resp.signatures[0]);
    }
}
