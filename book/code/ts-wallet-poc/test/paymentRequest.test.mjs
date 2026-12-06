import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  encodePaymentRequestCreqA,
  decodePaymentRequestCreqA,
  encodePaymentRequestCreqB,
  decodePaymentRequestCreqB,
  decodePaymentRequest,
  validatePaymentPayload,
  buildSubscribeRpc,
  buildUnsubscribeRpc,
} from "../dist/index.js";

describe("NUT-18 creqA & NUT-26 creqB payment requests", () => {
  it("decodes official NUT-18 tests/18-tests.md Basic & Complete creqA vectors", () => {
    const basicCreqA =
      "creqApWF0gaNhdGVub3N0cmFheKlucHJvZmlsZTFxcXNnbTZxZmEzYzhkdHoyZnZ6aHZmcWVhY213bTBlNTBwZTNrNXRmbXZwamptbjB2ajdtMnRncHozbWh4dWU2OXVoaHlldHZ2OXVqdWVycGQ0Nmh4dG5mZHVxM3dhbW53dmF6N3RtanY0a3h6N2Z3OHFlbnh2ZXd3ZGN4emNtOTl1cXM2YW1ud3Zhejd0bXdkYWVqdW1yMGRzNGxqaDduYWeBgmFuYjE3YWloYjdhOTAxNzZhYQphdWNzYXRhbYF3aHR0cHM6Ly84MzMzLnNwYWNlOjMzMzg";
    const basic = decodePaymentRequest(basicCreqA);
    assert.equal(basic.i, "b7a90176");
    assert.equal(basic.a, 10);
    assert.equal(basic.u, "sat");
    assert.deepEqual(basic.m, ["https://8333.space:3338"]);
    assert.equal(basic.t?.[0]?.t, "nostr");

    const completeCreqA =
      "creqAqGF0gaJhdGRwb3N0YWF4G2h0dHBzOi8vYXBpLmV4YW1wbGUuY29tL3BheWFpaDQ4NDBmNTFlYWEZA-hhdWNzYXRhbYF4GGh0dHBzOi8vbWludC5leGFtcGxlLmNvbWFkcFByb2R1Y3QgcHVyY2hhc2Vhc_VlbnV0MTCjYWtkUDJQS2FkeEIwM2JhZjBjM2FjMjIwMzY2YzJjMzk3YmY5MzA1NzljNDE2MzQzNTU4NGY1NzNiMTA5MTA5ODdjNTQ0YzU5ZTYxZjFhdIGCZ3B1cnBvc2Vnb2ZmbGluZQ==";
    const complete = decodePaymentRequestCreqA(completeCreqA);
    assert.equal(complete.i, "4840f51e");
    assert.equal(complete.a, 1000);
    assert.equal(complete.s, true);
    assert.equal(complete.d, "Product purchase");
    assert.equal(complete.nut10?.k, "P2PK");

    // Round-trip creqA encode/decode
    const reencoded = encodePaymentRequestCreqA(complete);
    assert.deepEqual(decodePaymentRequestCreqA(reencoded), complete);
  });

  it("decodes and round-trips official NUT-26 tests/26-test.md creqB Bech32m vectors", () => {
    const minimalCreqB =
      "CREQB1QYQQSDMXX3SNYC3N8YPSQQGQQ5QPS6R5W3C8XW309AKKJMN59EJHSCTDWPKX2TNRDAKSYP0LHG";
    const minimal = decodePaymentRequest(minimalCreqB);
    assert.equal(minimal.i, "7f4a2b39");
    assert.equal(minimal.u, "sat");
    assert.deepEqual(minimal.m, ["https://mint.example.com"]);
    assert.equal(encodePaymentRequestCreqB(minimal), minimalCreqB);

    const nut10CreqB =
      "CREQB1QYQQSCEEV56R2EPJVYPQQZQQQQQQQQQQQ86QXQQPQQZSQXRGW368QUE69UHK66TWWSHX27RPD4CXCEFWVDHK6ZQQTYQSQQGQQGQYYVPJVVEKYDTZVGERWEFNXCCNGDFHVVUNYEPEXDJRWWRYVSMNXEPNVS6NXDENXGCNZVRZXF3KVEFCVG6NQENZVVCXZCNRXCCN2EFEVVENXVGRQQXSWARFD4JK7AT5QSENVVPS2N5FAS";
    const locked = decodePaymentRequestCreqB(nut10CreqB);
    assert.equal(locked.i, "c9e45d2a");
    assert.equal(locked.a, 500);
    assert.equal(locked.u, "sat");
    assert.equal(locked.nut10?.k, "P2PK");
    assert.deepEqual(locked.nut10?.t, [["timeout", "3600"]]);
    assert.equal(encodePaymentRequestCreqB(locked), nut10CreqB);

    // Round-trip HTTP POST transport (0x07) and supported melt methods (0x0a)
    const withPostAndSm = {
      i: "cafe-42",
      a: 500,
      u: "sat",
      m: ["https://mint.example.com"],
      mp: true,
      sm: [{ mn: "bolt11", mf: 2 }],
      t: [{ t: "post", a: "https://cafe.example.com/pay" }],
    };
    const encodedPost = encodePaymentRequestCreqB(withPostAndSm);
    assert.deepEqual(decodePaymentRequestCreqB(encodedPost), withPostAndSm);
  });

  it("enforces strict vs preferred mint lists and net-of-fee amount rules", () => {
    const strictReq = {
      i: "order-1",
      a: 21,
      u: "sat",
      m: ["https://mintA.example"],
    };
    const proofs21 = [{ id: "01aa", amount: 21, secret: "s1", C: "02aa" }];
    const proofs22 = [
      { id: "01aa", amount: 16, secret: "s1", C: "02aa" },
      { id: "01aa", amount: 6, secret: "s2", C: "02bb" },
    ];

    // Wrong mint rejected when mp is absent/false (strict).
    assert.throws(() =>
      validatePaymentPayload(
        strictReq,
        { mint: "https://mintB.example", unit: "sat", proofs: proofs22 },
        1
      )
    );
    // Underfunded after input fee (21 - 1 = 20 < 21) rejected!
    assert.throws(() =>
      validatePaymentPayload(
        strictReq,
        { mint: "https://mintA.example", unit: "sat", proofs: proofs21 },
        1
      )
    );
    // Net 22 - 1 = 21 >= 21 passes.
    validatePaymentPayload(
      strictReq,
      { mint: "https://mintA.example", unit: "sat", proofs: proofs22 },
      1
    );
    // With mp: true (preferred), another mint is allowed.
    validatePaymentPayload(
      { ...strictReq, mp: true },
      { mint: "https://mintB.example", unit: "sat", proofs: proofs22 },
      1
    );
  });

  it("builds valid NUT-17 JSON-RPC 2.0 subscribe and unsubscribe messages", () => {
    const sub = JSON.parse(buildSubscribeRpc(1, "proof_state", "sub-uuid", ["02aa"]));
    assert.equal(sub.jsonrpc, "2.0");
    assert.equal(sub.method, "subscribe");
    assert.equal(sub.params.kind, "proof_state");
    assert.equal(sub.params.subId, "sub-uuid");

    const unsub = JSON.parse(buildUnsubscribeRpc(2, "sub-uuid"));
    assert.equal(unsub.method, "unsubscribe");
    assert.equal(unsub.params.subId, "sub-uuid");
  });
});
