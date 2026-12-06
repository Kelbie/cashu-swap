use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::store::MintStore;

#[derive(Debug, Clone, Deserialize)]
pub struct JsonRpcRequest {
    pub jsonrpc: String,
    pub method: String,
    pub params: Value,
    pub id: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SubscribeParams {
    kind: String,
    sub_id: String,
    filters: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UnsubscribeParams {
    sub_id: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Subscription {
    pub kind: String,
    pub filters: Vec<String>,
}

/// NUT-17 JSON-RPC 2.0 subscription router for `/v1/ws`.
#[derive(Debug, Default)]
pub struct WsSession {
    subs: HashMap<String, Subscription>,
}

impl WsSession {
    pub fn new() -> Self {
        Self::default()
    }

    /// Process one incoming JSON-RPC 2.0 text frame.
    /// Returns the JSON-RPC response plus any initial-state NUT-17 notifications.
    pub fn handle_message(&mut self, raw: &str, store: &MintStore) -> Vec<String> {
        let req = match serde_json::from_str::<JsonRpcRequest>(raw) {
            Ok(r) if r.jsonrpc == "2.0" => r,
            _ => {
                return vec![json!({
                    "jsonrpc": "2.0",
                    "error": { "code": -32600, "message": "Invalid Request" },
                    "id": null
                })
                .to_string()];
            }
        };

        match req.method.as_str() {
            "subscribe" => {
                let Ok(params) = serde_json::from_value::<SubscribeParams>(req.params) else {
                    return vec![json!({
                        "jsonrpc": "2.0",
                        "error": { "code": -32602, "message": "Invalid params" },
                        "id": req.id
                    })
                    .to_string()];
                };
                if !matches!(
                    params.kind.as_str(),
                    "proof_state" | "bolt11_mint_quote" | "bolt11_melt_quote"
                ) {
                    return vec![json!({
                        "jsonrpc": "2.0",
                        "error": { "code": -32602, "message": "Unsupported kind" },
                        "id": req.id
                    })
                    .to_string()];
                }

                let sub_id = params.sub_id.clone();
                let kind = params.kind.clone();
                let filters = params.filters.clone();
                self.subs.insert(sub_id.clone(), Subscription { kind: kind.clone(), filters: filters.clone() });

                let mut frames = Vec::new();
                // 1. Send JSON-RPC OK acknowledgement first.
                frames.push(
                    json!({
                        "jsonrpc": "2.0",
                        "result": { "status": "OK", "subId": sub_id },
                        "id": req.id
                    })
                    .to_string(),
                );

                // 2. Immediately send current-state notifications per NUT-17.
                if kind == "proof_state" {
                    let norm: Vec<String> = filters.iter().map(|y| y.to_ascii_lowercase()).collect();
                    if let Ok(rows) = store.check_states(&norm) {
                        for (orig_y, (_, state, witness)) in filters.iter().zip(rows) {
                            frames.push(
                                json!({
                                    "jsonrpc": "2.0",
                                    "method": "subscribe",
                                    "params": {
                                        "subId": sub_id,
                                        "payload": {
                                            "Y": orig_y,
                                            "state": state.as_str(),
                                            "witness": witness
                                        }
                                    }
                                })
                                .to_string(),
                            );
                        }
                    }
                } else if kind == "bolt11_mint_quote" {
                    for qid in &filters {
                        if let Ok(Some(q)) = store.get_mint_quote(qid) {
                            frames.push(
                                json!({
                                    "jsonrpc": "2.0",
                                    "method": "subscribe",
                                    "params": { "subId": sub_id, "payload": q }
                                })
                                .to_string(),
                            );
                        }
                    }
                } else if kind == "bolt11_melt_quote" {
                    for qid in &filters {
                        if let Ok(Some(q)) = store.get_melt_quote(qid) {
                            frames.push(
                                json!({
                                    "jsonrpc": "2.0",
                                    "method": "subscribe",
                                    "params": { "subId": sub_id, "payload": q }
                                })
                                .to_string(),
                            );
                        }
                    }
                }
                frames
            }
            "unsubscribe" => {
                let Ok(params) = serde_json::from_value::<UnsubscribeParams>(req.params) else {
                    return vec![json!({
                        "jsonrpc": "2.0",
                        "error": { "code": -32602, "message": "Invalid params" },
                        "id": req.id
                    })
                    .to_string()];
                };
                self.subs.remove(&params.sub_id);
                vec![json!({
                    "jsonrpc": "2.0",
                    "result": { "status": "OK", "subId": params.sub_id },
                    "id": req.id
                })
                .to_string()]
            }
            _ => vec![json!({
                "jsonrpc": "2.0",
                "error": { "code": -32601, "message": "Method not found" },
                "id": req.id
            })
            .to_string()],
        }
    }

    /// Emit live NUT-17 `proof_state` notifications to any active matching subscription.
    pub fn emit_proof_state(&self, y: &str, state: &str, witness: Option<&str>) -> Vec<String> {
        let target = y.to_ascii_lowercase();
        let mut out = Vec::new();
        for (sub_id, sub) in &self.subs {
            if sub.kind == "proof_state"
                && sub.filters.iter().any(|f| f.to_ascii_lowercase() == target)
            {
                out.push(
                    json!({
                        "jsonrpc": "2.0",
                        "method": "subscribe",
                        "params": {
                            "subId": sub_id,
                            "payload": {
                                "Y": y,
                                "state": state,
                                "witness": witness
                            }
                        }
                    })
                    .to_string(),
                );
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nut17_subscribe_emits_ack_initial_state_live_update_and_unsubscribe() {
        let store = MintStore::open_in_memory().expect("sqlite");
        let mut ws = WsSession::new();
        let y = "02aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

        let sub_req = json!({
            "jsonrpc": "2.0",
            "method": "subscribe",
            "params": { "kind": "proof_state", "subId": "sub-1", "filters": [y] },
            "id": 1
        })
        .to_string();

        let frames = ws.handle_message(&sub_req, &store);
        assert_eq!(frames.len(), 2);
        assert!(frames[0].contains(r#""status":"OK""#));
        assert!(frames[1].contains(r#""method":"subscribe""#));
        assert!(frames[1].contains(r#""state":"UNSPENT""#));

        // Live transition notification reaches subscriber.
        let live = ws.emit_proof_state(y, "SPENT", Some(r#"{"preimage":"00"}"#));
        assert_eq!(live.len(), 1);
        assert!(live[0].contains(r#""state":"SPENT""#));

        // After unsubscribe, no more notifications are emitted.
        let unsub_req = json!({
            "jsonrpc": "2.0",
            "method": "unsubscribe",
            "params": { "subId": "sub-1" },
            "id": 2
        })
        .to_string();
        let ack = ws.handle_message(&unsub_req, &store);
        assert!(ack[0].contains(r#""status":"OK""#));
        assert!(ws.emit_proof_state(y, "SPENT", None).is_empty());
    }
}
