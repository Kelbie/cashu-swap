import test from "node:test";
import assert from "node:assert/strict";

import {
  blindMessage,
  createDleq,
  decodePaymentRequest,
  decodeTokenV4,
  deriveKeysetIdV2,
  encodePaymentRequestCreqA,
  encodeTokenV4,
  encodeXCashuHeader,
  parseXCashuHeader,
  pointMul,
  pointToCompressedHex,
  SECP_G,
  verifyDleq,
  verifyKeysetId,
  verifyXCashuPayment,
} from "../dist/index.js";

test("forged DLEQ proof and tampered keyset ID are rejected", () => {
  const mintSk = 0x123456789abcdef1n;
  const mintPk = pointMul(mintSk, SECP_G);
  const r = 0x9988776655443322n;
  const B_ = blindMessage(new TextEncoder().encode("adv-dleq-secret"), r);
  const { C_, dleq } = createDleq(B_, mintSk);

  assert.equal(verifyDleq(B_, C_, dleq, mintPk), true);

  // Flip a single hex character in dleq.e -> verification must fail.
  const flippedE = (dleq.e[0] === "0" ? "1" : "0") + dleq.e.slice(1);
  assert.equal(verifyDleq(B_, C_, { e: flippedE, s: dleq.s }, mintPk), false);

  // Key-pinning: mint substitutes a different pubkey under an existing V2 ID.
  const honestKeys = { "1": pointToCompressedHex(mintPk) };
  const honestId = deriveKeysetIdV2(honestKeys, "sat", 100);
  assert.equal(
    verifyKeysetId({ id: honestId, unit: "sat", keys: honestKeys, input_fee_ppk: 100 }),
    true
  );

  const roguePk = pointMul(0xdeadbeefn, SECP_G);
  const rogueKeys = { "1": pointToCompressedHex(roguePk) };
  assert.equal(
    verifyKeysetId({ id: honestId, unit: "sat", keys: rogueKeys, input_fee_ppk: 100 }),
    false
  );
});

test("malformed cashuB tokens and corrupted creqB checksums fail cleanly", () => {
  assert.throws(() => decodeTokenV4("cashuB!!!not-base64!!!"));
  assert.throws(() => decodeTokenV4("cashuAeyJ0b2tlbiI6W119"));

  const creqB = encodeXCashuHeader(
    { a: 10, u: "sat", m: ["https://mint.example"] },
    "creqB"
  );
  // Flip the last character of the Bech32m checksum -> must reject.
  const last = creqB[creqB.length - 1];
  const badCreqB = creqB.slice(0, -1) + (last === "q" ? "p" : "q");
  assert.throws(() => decodePaymentRequest(badCreqB));
});

test("NUT-24 HTTP 402 X-Cashu round-trip, NUT-10 lock, and HTTP 400 rejections", () => {
  const challenge = {
    a: 8,
    u: "sat",
    m: ["https://mint.example/"],
  };

  // Both creqA and creqB challenges must round-trip cleanly.
  const headerA = encodeXCashuHeader(challenge, "creqA");
  const headerB = encodeXCashuHeader(challenge, "creqB");
  assert.deepEqual(parseXCashuHeader(headerA), challenge);
  assert.deepEqual(parseXCashuHeader(headerB), challenge);

  // NUT-24 forbids transport `t` on HTTP 402 challenges (both encode & parse).
  assert.throws(() => encodeXCashuHeader({ ...challenge, t: [] }));
  const withTransport = encodePaymentRequestCreqA({
    ...challenge,
    t: [{ t: "post", a: "https://api.example/pay" }],
  });
  assert.throws(() => parseXCashuHeader(withTransport));

  const makeToken = (mint, unit, amount, secret = "sec-402") =>
    encodeTokenV4({
      mint,
      unit,
      proofs: [
        {
          id: "0001020304050607",
          amount,
          secret,
          C: "02" + "11".repeat(32),
        },
      ],
    });

  // Preflight passes (trailing slash on mint URL normalized).
  const ok = verifyXCashuPayment(makeToken("https://mint.example", "sat", 8), challenge);
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.total, 8);

  // Duplicate proof secret in same token -> returned status 400.
  const dupToken = encodeTokenV4({
    mint: "https://mint.example",
    unit: "sat",
    proofs: [
      { id: "0001020304050607", amount: 4, secret: "dup-sec", C: "02" + "11".repeat(32) },
      { id: "0001020304050607", amount: 4, secret: "dup-sec", C: "02" + "11".repeat(32) },
    ],
  });
  const dupRes = verifyXCashuPayment(dupToken, challenge);
  assert.equal(dupRes.ok, false);
  if (!dupRes.ok) assert.equal(dupRes.status, 400);

  // Malformed token -> returned status 400.
  const badTok = verifyXCashuPayment("cashuB!!!", challenge);
  assert.equal(badTok.ok, false);
  if (!badTok.ok) assert.equal(badTok.status, 400);

  // Wrong mint -> returned status 400.
  const badMint = verifyXCashuPayment(makeToken("https://evil.mint", "sat", 8), challenge);
  assert.equal(badMint.ok, false);
  if (!badMint.ok) assert.equal(badMint.status, 400);

  // Wrong unit -> returned status 400.
  const badUnit = verifyXCashuPayment(makeToken("https://mint.example", "usd", 8), challenge);
  assert.equal(badUnit.ok, false);
  if (!badUnit.ok) assert.equal(badUnit.status, 400);

  // Insufficient amount -> returned status 400.
  const shortPay = verifyXCashuPayment(makeToken("https://mint.example", "sat", 4), challenge);
  assert.equal(shortPay.ok, false);
  if (!shortPay.ok) assert.equal(shortPay.status, 400);

  // Malformed nut10 in challenge rejected at validation time.
  assert.throws(() => verifyXCashuPayment(makeToken("https://mint.example", "sat", 8), { ...challenge, nut10: null }));
  assert.throws(() =>
    verifyXCashuPayment(makeToken("https://mint.example", "sat", 8), {
      ...challenge,
      nut10: { k: "P2PK", d: "02" + "aa".repeat(32), t: [null] },
    })
  );

  // NUT-10 lock enforcement: unlocked, missing nonce, and expired locktime all rejected (400).
  const nowSecs = 1_700_000_000;
  const lockedChallenge = {
    ...challenge,
    nut10: { k: "P2PK", d: "02" + "aa".repeat(32) },
  };
  const unlocked = verifyXCashuPayment(
    makeToken("https://mint.example", "sat", 8, "plain-secret"),
    lockedChallenge,
    nowSecs
  );
  assert.equal(unlocked.ok, false);
  if (!unlocked.ok) assert.equal(unlocked.status, 400);

  const noNonce = verifyXCashuPayment(
    makeToken(
      "https://mint.example",
      "sat",
      8,
      JSON.stringify(["P2PK", { data: "02" + "aa".repeat(32), tags: [] }])
    ),
    lockedChallenge,
    nowSecs
  );
  assert.equal(noNonce.ok, false);
  if (!noNonce.ok) assert.equal(noNonce.status, 400);

  const expiredLock = verifyXCashuPayment(
    makeToken(
      "https://mint.example",
      "sat",
      8,
      JSON.stringify([
        "P2PK",
        { nonce: "n1", data: "02" + "aa".repeat(32), tags: [["locktime", "1699999999"]] },
      ])
    ),
    lockedChallenge,
    nowSecs
  );
  assert.equal(expiredLock.ok, false);
  if (!expiredLock.ok) assert.equal(expiredLock.status, 400);

  const lockedSecret = JSON.stringify([
    "P2PK",
    { nonce: "n1", data: "02" + "aa".repeat(32), tags: [] },
  ]);
  const lockedOk = verifyXCashuPayment(
    makeToken("https://mint.example", "sat", 8, lockedSecret),
    lockedChallenge,
    nowSecs
  );
  assert.equal(lockedOk.ok, true);
});
