import test from "node:test";
import assert from "node:assert/strict";
import {
  SECP_G,
  pointFromCompressedHex,
  pointToCompressedHex,
  blindMessage,
  signBlindedMessage,
  unblindSignature,
  verifyProof,
  createDleq,
  verifyDleq,
  verifyProofDleq,
} from "../dist/index.js";

test("NUT-00 blindMessage and signBlindedMessage official vectors", () => {
  const x = Buffer.from("d341ee4871f1f889041e63cf0d3823c713eea6aff01e80f1719f08f9e5be98f6", "hex");
  const r = BigInt("0x99fce58439fc37412ab3468b73db0569322588f62fb3a49182d67e23d877824a");
  const B_ = blindMessage(x, r);
  assert.equal(
    pointToCompressedHex(B_),
    "033b1a9737a40cc3fd9b6af4b723632b76a67a36782596304612a6c2bfb5197e6d"
  );

  const k = BigInt("0x" + "7f".repeat(32));
  const B2 = pointFromCompressedHex(
    "02a9acc1e48c25eeeb9289b5031cc57da9fe72f3fe2861d264bdc074209b107ba2"
  );
  const C_ = signBlindedMessage(B2, k);
  assert.equal(
    pointToCompressedHex(C_),
    "0398bc70ce8184d27ba89834d19f5199c84443c31131e48d3c1214db24247d005d"
  );
});

test("NUT-12 deterministic nonce and offline Proof DLEQ official vectors", () => {
  const a = 2n;
  const A = pointFromCompressedHex(
    "02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5"
  );
  const B_ = pointFromCompressedHex(
    "02a9acc1e48c25eeeb9289b5031cc57da9fe72f3fe2861d264bdc074209b107ba2"
  );
  const { C_, dleq } = createDleq(B_, a);
  assert.equal(
    pointToCompressedHex(C_),
    "0244eccfc7a348274458bb38044c7f3c389b3c2086c7ec18b5812d2877ab937787"
  );
  assert.equal(dleq.e, "2a16ffee280aff3c429045607f9b8e0bf8b35910c44c1b20b9dfaf01b263d7b3");
  assert.equal(dleq.s, "9df27731238334718d120d4f74611a7c668233f988e687ac3fb188f0a34a2dab");
  assert.equal(verifyDleq(B_, C_, dleq, A), true);

  // Proof DLEQ vector (secret hashed as 64 UTF-8 ASCII bytes)
  const secretBytes = new TextEncoder().encode(
    "daf4dd00a2b68a0858a80450f52c8a7d2ccf87d375e43e216e0c571f089f63e9"
  );
  const C = pointFromCompressedHex(
    "024369d2d22a80ecf78f3937da9d5f30c1b9f74f0c32684d583cca0fa6a61cdcfc"
  );
  const proofDleq = {
    e: "b31e58ac6527f34975ffab13e70a48b6d2b0d35abc4b03f0151f09ee1a9763d4",
    s: "8fbae004c59e754d71df67e392b6ae4e29293113ddc2ec86592a0431d16306d8",
    r: "a6d13fcd7a18442e6076f5e1e7c887ad5de40a019824bdfa9fe740d302e8d861",
  };
  assert.equal(verifyProofDleq(secretBytes, C, proofDleq, SECP_G), true);
  assert.equal(verifyProofDleq(secretBytes, C, proofDleq, A), false);
});

test("rejects r = 0 and tampered DLEQ", () => {
  const secret = new TextEncoder().encode("test-secret");
  assert.throws(() => blindMessage(secret, 0n), /1 <= scalar < n/);

  const k = 7n;
  const K = signBlindedMessage(SECP_G, k);
  const r = 3n;
  const B_ = blindMessage(secret, r);
  const { C_, dleq } = createDleq(B_, k);
  const C = unblindSignature(C_, r, K);
  assert.equal(verifyProof(secret, C, k), true);

  const tampered = { ...dleq, s: "0".repeat(63) + "1" };
  assert.equal(verifyDleq(B_, C_, tampered, K), false);
});
