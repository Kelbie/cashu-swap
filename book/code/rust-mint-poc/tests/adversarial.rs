//! Chapter 14: End-to-end adversarial test suite against `rust-mint-poc`.
//!
//! Exercises four real attack classes against `process_swap` and `MintStore`:
//! 1. Concurrent 8-thread double-spend race behind a `Barrier`.
//! 2. Forged P2PK signatures and wrong HTLC preimages (with valid controls).
//! 3. Unknown/inactive keysets, fee evasion, unbalanced swaps, and duplicates.
//! 4. `SIG_ALL` output substitution (man-in-the-middle output swap).

use std::sync::{Arc, Barrier};
use std::thread;

use rust_mint_poc::dhke::{blind_message, hash_to_curve, sign_blinded_message, unblind_signature};
use rust_mint_poc::store::MintStore;
use rust_mint_poc::swap::{
    process_checkstate, process_swap, PostCheckStateRequest, PostSwapRequest, WireBlindedMessage,
    WireProof,
};
use rust_mint_poc::MintConfig;
use secp256k1::{Keypair, Message, PublicKey, Secp256k1, SecretKey};
use sha2::{Digest, Sha256};

fn sk_from_tag(tag: &[u8]) -> SecretKey {
    let digest = Sha256::digest(tag);
    SecretKey::from_slice(&digest).expect("valid secp256k1 scalar")
}

fn compressed_hex(sk: &SecretKey) -> String {
    let secp = Secp256k1::new();
    hex::encode(PublicKey::from_secret_key(&secp, sk).serialize())
}

fn mint_valid_proof(
    config: &MintConfig,
    amount: u64,
    secret: &str,
    blinding_tag: &[u8],
) -> WireProof {
    let ks = &config.keysets[0];
    let mint_sk = ks.private_keys.get(&amount).expect("denomination exists");
    let mint_pk = ks.public_keys.get(&amount).expect("pubkey exists");
    let r = sk_from_tag(blinding_tag);
    let b_ = blind_message(secret.as_bytes(), &r).expect("blind");
    let c_ = sign_blinded_message(&b_, mint_sk).expect("sign");
    let c = unblind_signature(&c_, &r, mint_pk).expect("unblind");
    WireProof {
        amount,
        id: ks.id.clone(),
        secret: secret.to_string(),
        c: hex::encode(c.serialize()),
        witness: None,
    }
}

fn make_output(config: &MintConfig, amount: u64, secret: &str, tag: &[u8]) -> WireBlindedMessage {
    let ks = &config.keysets[0];
    let r = sk_from_tag(tag);
    let b_ = blind_message(secret.as_bytes(), &r).expect("blind");
    WireBlindedMessage {
        amount,
        id: ks.id.clone(),
        b_blinded: hex::encode(b_.serialize()),
    }
}

fn sign_schnorr(sk: &SecretKey, msg: &[u8]) -> String {
    let secp = Secp256k1::new();
    let kp = Keypair::from_secret_key(&secp, sk);
    let digest = Sha256::digest(msg);
    let m = Message::from_digest_slice(&digest).expect("32-byte digest");
    let sig = secp.sign_schnorr_no_aux_rand(&m, &kp);
    hex::encode(sig.serialize())
}

#[test]
fn test_concurrent_double_spend_race() {
    let config = Arc::new(MintConfig::default());
    let store = Arc::new(MintStore::open_in_memory().expect("store"));
    // Default keyset has input_fee_ppk = 100 -> 1 input incurs 1 sat fee.
    let proof = mint_valid_proof(
        &config,
        8,
        "race-secret-01",
        b"r-race-in",
    );

    let threads = 8usize;
    let barrier = Arc::new(Barrier::new(threads));
    let mut handles = Vec::with_capacity(threads);

    for i in 0..threads {
        let cfg = Arc::clone(&config);
        let st = Arc::clone(&store);
        let bar = Arc::clone(&barrier);
        let p = proof.clone();
        handles.push(thread::spawn(move || {
            let t = i as u8;
            let o1 = make_output(&cfg, 4, &format!("race-a-{i}"), &[t, 1]);
            let o2 = make_output(&cfg, 2, &format!("race-b-{i}"), &[t, 2]);
            let o3 = make_output(&cfg, 1, &format!("race-c-{i}"), &[t, 3]);
            let req = PostSwapRequest {
                inputs: vec![p],
                outputs: vec![o1, o2, o3],
            };
            bar.wait();
            process_swap(&req, &cfg, &st)
        }));
    }

    let mut wins = 0usize;
    let mut losses = 0usize;
    for h in handles {
        match h.join().expect("thread finished") {
            Ok(resp) => {
                assert_eq!(resp.signatures.len(), 3);
                wins += 1;
            }
            Err(err) => {
                assert!(err.code == 11001 || err.code == 11002);
                losses += 1;
            }
        }
    }
    assert_eq!(wins, 1, "exactly one racer may win a double-spend");
    assert_eq!(losses, threads - 1);
}

#[test]
fn test_forged_p2pk_and_wrong_htlc_preimage() {
    let config = MintConfig::default();
    let store = MintStore::open_in_memory().expect("store");

    let carol_sk = sk_from_tag(b"carol-p2pk-key");
    let eve_sk = sk_from_tag(b"eve-attacker-key");
    let carol_pk_hex = compressed_hex(&carol_sk);

    let p2pk_secret = format!(
        r#"["P2PK",{{"nonce":"n1","data":"{}","tags":[]}}]"#,
        carol_pk_hex
    );
    let mut p2pk_proof = mint_valid_proof(&config, 4, &p2pk_secret, b"r-p2pk");
    let out = vec![
        make_output(&config, 2, "p2pk-out-2", b"r-out-2"),
        make_output(&config, 1, "p2pk-out-1", b"r-out-1"),
    ];

    // 1. Missing witness -> rejected (10001).
    let err = process_swap(
        &PostSwapRequest {
            inputs: vec![p2pk_proof.clone()],
            outputs: out.clone(),
        },
        &config,
        &store,
    )
    .unwrap_err();
    assert_eq!(err.code, 10001);

    // 2. Signed by Eve instead of Carol -> rejected (10001).
    let eve_sig = sign_schnorr(&eve_sk, p2pk_secret.as_bytes());
    p2pk_proof.witness = Some(format!(r#"{{"signatures":["{}"]}}"#, eve_sig));
    let err = process_swap(
        &PostSwapRequest {
            inputs: vec![p2pk_proof.clone()],
            outputs: out.clone(),
        },
        &config,
        &store,
    )
    .unwrap_err();
    assert_eq!(err.code, 10001);

    // 3. Carol's signature with a single flipped hex character -> rejected (10001).
    let valid_sig = sign_schnorr(&carol_sk, p2pk_secret.as_bytes());
    let mut bad_sig = valid_sig.clone();
    let flipped = if bad_sig.starts_with('0') { '1' } else { '0' };
    bad_sig.replace_range(0..1, &flipped.to_string());
    p2pk_proof.witness = Some(format!(r#"{{"signatures":["{}"]}}"#, bad_sig));
    let err = process_swap(
        &PostSwapRequest {
            inputs: vec![p2pk_proof.clone()],
            outputs: out.clone(),
        },
        &config,
        &store,
    )
    .unwrap_err();
    assert_eq!(err.code, 10001);

    // Control: valid Carol signature succeeds.
    p2pk_proof.witness = Some(format!(r#"{{"signatures":["{}"]}}"#, valid_sig));
    assert!(process_swap(
        &PostSwapRequest {
            inputs: vec![p2pk_proof],
            outputs: out,
        },
        &config,
        &store,
    )
    .is_ok());

    // 4. HTLC with wrong preimage -> rejected (10001); valid preimage succeeds.
    let preimage = [0x42u8; 32];
    let hashlock = hex::encode(Sha256::digest(preimage));
    let htlc_secret = format!(
        r#"["HTLC",{{"nonce":"n2","data":"{}","tags":[]}}]"#,
        hashlock
    );
    let mut htlc_proof = mint_valid_proof(&config, 4, &htlc_secret, b"r-htlc");
    let htlc_out = vec![
        make_output(&config, 2, "htlc-out-2", b"r-hout-2"),
        make_output(&config, 1, "htlc-out-1", b"r-hout-1"),
    ];
    let wrong_preimage = hex::encode([0x99u8; 32]);
    htlc_proof.witness = Some(format!(r#"{{"preimage":"{}"}}"#, wrong_preimage));
    let err = process_swap(
        &PostSwapRequest {
            inputs: vec![htlc_proof.clone()],
            outputs: htlc_out.clone(),
        },
        &config,
        &store,
    )
    .unwrap_err();
    assert_eq!(err.code, 10001);

    htlc_proof.witness = Some(format!(r#"{{"preimage":"{}"}}"#, hex::encode(preimage)));
    assert!(process_swap(
        &PostSwapRequest {
            inputs: vec![htlc_proof],
            outputs: htlc_out,
        },
        &config,
        &store,
    )
    .is_ok());
}

#[test]
fn test_wrong_keyset_and_balance_attacks() {
    let mut config = MintConfig::default();
    let store = MintStore::open_in_memory().expect("store");
    let proof4 = mint_valid_proof(&config, 4, "bal-secret-04", b"r-bal4");
    let proof8 = mint_valid_proof(&config, 8, "bal-secret-08", b"r-bal8");

    // 1. Unknown input keyset (balanced 4 - 1 = 3) -> 12001.
    let mut bad_ks = proof4.clone();
    bad_ks.id = "00deadbeefcafeba".to_string();
    let err = process_swap(
        &PostSwapRequest {
            inputs: vec![bad_ks],
            outputs: vec![
                make_output(&config, 2, "u-out-2", b"r-u2"),
                make_output(&config, 1, "u-out-1", b"r-u1"),
            ],
        },
        &config,
        &store,
    )
    .unwrap_err();
    assert_eq!(err.code, 12001);

    // 2. Fee evasion (claiming 4 out of 4 when 1 sat fee is owed) -> 11005.
    let err = process_swap(
        &PostSwapRequest {
            inputs: vec![proof4.clone()],
            outputs: vec![make_output(&config, 4, "fee-evade", b"r-fe")],
        },
        &config,
        &store,
    )
    .unwrap_err();
    assert_eq!(err.code, 11005);

    // 3. Duplicate input Y (balanced 4 + 4 - 1 = 7) -> 11007.
    let err = process_swap(
        &PostSwapRequest {
            inputs: vec![proof4.clone(), proof4.clone()],
            outputs: vec![
                make_output(&config, 4, "dup-in-4", b"r-di4"),
                make_output(&config, 2, "dup-in-2", b"r-di2"),
                make_output(&config, 1, "dup-in-1", b"r-di1"),
            ],
        },
        &config,
        &store,
    )
    .unwrap_err();
    assert_eq!(err.code, 11007);

    // 4. Duplicate output B_ (balanced 8 - 1 fee = 2 + 2 + 2 + 1) -> 11008.
    let dup_out = make_output(&config, 2, "dup-out", b"r-do");
    let err = process_swap(
        &PostSwapRequest {
            inputs: vec![proof8],
            outputs: vec![
                dup_out.clone(),
                dup_out,
                make_output(&config, 2, "dup-out-c", b"r-doc"),
                make_output(&config, 1, "dup-out-d", b"r-dod"),
            ],
        },
        &config,
        &store,
    )
    .unwrap_err();
    assert_eq!(err.code, 11008);

    // 5. Inactive output keyset after rotation (balanced 4 - 1 = 3) -> 12002.
    let old_ks_id = config.keysets[0].id.clone();
    config.rotate_keyset(b"mastering-cashu-seed-v2", "sat", 16, 100, None);
    let mut old_2 = make_output(&config, 2, "old-ks-2", b"r-old2");
    let mut old_1 = make_output(&config, 1, "old-ks-1", b"r-old1");
    old_2.id = old_ks_id.clone();
    old_1.id = old_ks_id;
    let err = process_swap(
        &PostSwapRequest {
            inputs: vec![proof4],
            outputs: vec![old_2, old_1],
        },
        &config,
        &store,
    )
    .unwrap_err();
    assert_eq!(err.code, 12002);
}

#[test]
fn test_sig_all_output_substitution_rejected() {
    let config = MintConfig::default();
    let store = MintStore::open_in_memory().expect("store");

    let carol_sk = sk_from_tag(b"carol-sigall-key");
    let carol_pk_hex = compressed_hex(&carol_sk);
    let secret = format!(
        r#"["P2PK",{{"nonce":"sa1","data":"{}","tags":[["sigflag","SIG_ALL"]]}}]"#,
        carol_pk_hex
    );
    let mut proof = mint_valid_proof(&config, 4, &secret, b"r-sa-in");
    let proof_y = hex::encode(hash_to_curve(secret.as_bytes()).unwrap().serialize());

    let carol_out_a = make_output(&config, 2, "carol-sa-2", b"r-sa-c2");
    let carol_out_b = make_output(&config, 1, "carol-sa-1", b"r-sa-c1");
    let eve_out_a = make_output(&config, 2, "eve-stolen-2", b"r-sa-e2");

    // NUT-11 SIG_ALL binds input secret + C and every output amount + B_.
    let mut msg = String::new();
    msg.push_str(&proof.secret);
    msg.push_str(&proof.c);
    msg.push_str(&carol_out_a.amount.to_string());
    msg.push_str(&carol_out_a.b_blinded);
    msg.push_str(&carol_out_b.amount.to_string());
    msg.push_str(&carol_out_b.b_blinded);
    let sig = sign_schnorr(&carol_sk, msg.as_bytes());
    proof.witness = Some(format!(r#"{{"signatures":["{}"]}}"#, sig));

    // Eve swaps carol_out_a for eve_out_a (same amount, different B_).
    let tampered = PostSwapRequest {
        inputs: vec![proof.clone()],
        outputs: vec![eve_out_a, carol_out_b.clone()],
    };
    let err = process_swap(&tampered, &config, &store).unwrap_err();
    assert_eq!(err.code, 10001);

    // Proof state stays UNSPENT after rejection.
    let st = process_checkstate(
        &PostCheckStateRequest { ys: vec![proof_y] },
        &config,
        &store,
    )
    .unwrap();
    assert_eq!(st.states[0].state, "UNSPENT");

    // Carol's untampered request still succeeds.
    let honest = PostSwapRequest {
        inputs: vec![proof],
        outputs: vec![carol_out_a, carol_out_b],
    };
    let resp = process_swap(&honest, &config, &store)
        .expect("honest SIG_ALL swap succeeds");
    assert_eq!(resp.signatures.len(), 2);
}
