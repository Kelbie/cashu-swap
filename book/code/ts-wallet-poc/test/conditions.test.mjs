import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  SECP_G,
  pointMul,
  pointToCompressedHex,
  schnorrSignDigest,
  schnorrVerifyDigest,
  createP2pkSecret,
  createHtlcHash,
  createHtlcSecret,
  buildSigAllMessage,
  signP2pkProof,
  signSigAllInputs,
  attachHtlcPreimage,
} from "../dist/index.js";

function keypairFromByte(b) {
  const privHex = b.toString(16).padStart(2, "0").repeat(32);
  const pubHex = pointToCompressedHex(pointMul(BigInt("0x" + privHex), SECP_G));
  return { privHex, pubHex };
}

describe("NUT-10 / NUT-11 / NUT-14 spending conditions", () => {
  it("BIP-340 Schnorr signs and verifies 32-byte digests and rejects tampering", () => {
    const { privHex, pubHex } = keypairFromByte(0x11);
    const msg = new Uint8Array(createHash("sha256").update("cashu-nut11-test").digest());
    const sig = schnorrSignDigest(msg, privHex);
    assert.equal(sig.length, 128);
    assert.equal(schnorrVerifyDigest(msg, sig, pubHex), true);

    // Flipped parity prefix (02 <-> 03) still verifies (BIP-340 x-only).
    const flipped = (pubHex.startsWith("02") ? "03" : "02") + pubHex.slice(2);
    assert.equal(schnorrVerifyDigest(msg, sig, flipped), true);

    // Tampered digest fails.
    const badMsg = new Uint8Array(msg);
    badMsg[0] ^= 0xff;
    assert.equal(schnorrVerifyDigest(badMsg, sig, pubHex), false);
  });

  it("matches official NUT-14 HTLC preimage vector (tests/11-test.md)", () => {
    const preimage = "0000000000000000000000000000000000000000000000000000000000000001";
    const { hash } = createHtlcHash(preimage);
    assert.equal(
      hash,
      "ec4916dd28fc4c10d78e287ca5d9cc51ee1ae73cbfde08c6b37324cbfaac8bc5"
    );
  });

  it("builds P2PK multisig secrets, rejects duplicate x-only pubkeys, and signs SIG_INPUTS", () => {
    const k1 = keypairFromByte(0x01);
    const k2 = keypairFromByte(0x02);
    const kRef = keypairFromByte(0x09);

    const secret = createP2pkSecret({
      pubkeys: [k1.pubHex, k2.pubHex],
      nSigs: 2,
      locktime: 1800000000,
      refundPubkeys: [kRef.pubHex],
      nonce: "deadbeef",
    });
    const parsed = JSON.parse(secret);
    assert.equal(parsed[0], "P2PK");
    assert.equal(parsed[1].data, k1.pubHex);

    // Parity-flipped duplicate pubkey in same pathway must throw.
    const flipped1 = (k1.pubHex.startsWith("02") ? "03" : "02") + k1.pubHex.slice(2);
    assert.throws(() =>
      createP2pkSecret({ pubkeys: [k1.pubHex, flipped1], nSigs: 2 })
    );

    const proof = { id: "01aa", amount: 8, secret, C: "02" + "11".repeat(32) };
    const signed = signP2pkProof(proof, [k1.privHex, k2.privHex]);
    const witness = JSON.parse(signed.witness);
    assert.equal(witness.signatures.length, 2);

    const digest = new Uint8Array(createHash("sha256").update(secret).digest());
    assert.equal(schnorrVerifyDigest(digest, witness.signatures[0], k1.pubHex), true);
    assert.equal(schnorrVerifyDigest(digest, witness.signatures[1], k2.pubHex), true);
  });

  it("signs SIG_ALL swap/melt messages on input[0] only and attaches HTLC preimage", () => {
    const k1 = keypairFromByte(0x05);
    const { preimage, hash } = createHtlcHash(
      "0000000000000000000000000000000000000000000000000000000000000001"
    );
    const secret0 = createHtlcSecret({
      hashlock: hash,
      pubkeys: [k1.pubHex],
      sigflag: "SIG_ALL",
      nonce: "abcd",
    });
    const secret1 = createHtlcSecret({
      hashlock: hash,
      pubkeys: [k1.pubHex],
      sigflag: "SIG_ALL",
      nonce: "ef01",
    });
    const inputs = [
      attachHtlcPreimage(
        { id: "01aa", amount: 4, secret: secret0, C: "02" + "aa".repeat(32) },
        preimage
      ),
      { id: "01aa", amount: 4, secret: secret1, C: "02" + "bb".repeat(32) },
    ];
    const outputs = [{ id: "01aa", amount: 0, B_: "03" + "cc".repeat(32) }];

    const signed = signSigAllInputs(inputs, outputs, [k1.privHex], "melt-quote-7");
    assert.equal(signed[1].witness, undefined);
    const w0 = JSON.parse(signed[0].witness);
    assert.equal(w0.preimage, preimage);
    assert.equal(w0.signatures.length, 1);

    const expectedMsg = buildSigAllMessage(inputs, outputs, "melt-quote-7");
    const digest = new Uint8Array(createHash("sha256").update(expectedMsg).digest());
    assert.equal(schnorrVerifyDigest(digest, w0.signatures[0], k1.pubHex), true);
  });

  it("pins official tests/11-test.md SIG_ALL swap and melt digests and builder guards", () => {
    // Official SIG_ALL Swap vector (tests/11-test.md)
    const swapSecret =
      '["P2PK",{"nonce":"c7f280eb55c1e8564e03db06973e94bc9b666d9e1ca42ad278408fe625950303","data":"030d8acedfe072c9fa449a1efe0817157403fbec460d8e79f957966056e5dd76c1","tags":[["sigflag","SIG_ALL"]]}]';
    const swapMsg = buildSigAllMessage(
      [
        {
          amount: 2,
          id: "00bfa73302d12ffd",
          secret: swapSecret,
          C: "02c97ee3d1db41cf0a3ddb601724be8711a032950811bf326f8219c50c4808d3cd",
        },
      ],
      [
        {
          amount: 2,
          id: "00bfa73302d12ffd",
          B_: "038ec853d65ae1b79b5cdbc2774150b2cb288d6d26e12958a16fb33c32d9a86c39",
        },
      ]
    );
    const swapDigest = createHash("sha256").update(swapMsg).digest();
    assert.equal(
      Buffer.from(swapDigest).toString("hex"),
      "de7f9e3ca0fcc5ed3258fcf83dbf1be7fa78a5ed6da7bf2aa60d61e9dc6eb09a"
    );
    assert.equal(
      schnorrVerifyDigest(
        new Uint8Array(swapDigest),
        "ce017ca25b1b97df2f72e4b49f69ac26a240ce14b3690a8fe619d41ccc42d3c1282e073f85acd36dc50011638906f35b56615f24e4d03e8effe8257f6a808538",
        "030d8acedfe072c9fa449a1efe0817157403fbec460d8e79f957966056e5dd76c1"
      ),
      true
    );

    // Official SIG_ALL Melt vector (tests/11-test.md)
    const meltSecret =
      '["P2PK",{"nonce":"bbf9edf441d17097e39f5095a3313ba24d3055ab8a32f758ff41c10d45c4f3de","data":"029116d32e7da635c8feeb9f1f4559eb3d9b42d400f9d22a64834d89cde0eb6835","tags":[["sigflag","SIG_ALL"]]}]';
    const meltMsg = buildSigAllMessage(
      [
        {
          amount: 2,
          id: "00bfa73302d12ffd",
          secret: meltSecret,
          C: "02a9d461ff36448469dccf828fa143833ae71c689886ac51b62c8d61ddaa10028b",
        },
      ],
      [
        {
          amount: 0,
          id: "00bfa73302d12ffd",
          B_: "038ec853d65ae1b79b5cdbc2774150b2cb288d6d26e12958a16fb33c32d9a86c39",
        },
      ],
      "cF8911fzT88aEi1d-6boZZkq5lYxbUSVs-HbJxK0"
    );
    const meltDigest = createHash("sha256").update(meltMsg).digest();
    assert.equal(
      Buffer.from(meltDigest).toString("hex"),
      "9efa1067cc7dc870f4074f695115829c3cd817a6866c3b84e9814adf3c3cf262"
    );
    assert.equal(
      schnorrVerifyDigest(
        new Uint8Array(meltDigest),
        "478224fbe715e34f78cb33451db6fcf8ab948afb8bd04ff1a952c92e562ac0f7c1cb5e61809410635be0aa94d0448f7f7959bd5762cc3802b0a00ff58b2da747",
        "029116d32e7da635c8feeb9f1f4559eb3d9b42d400f9d22a64834d89cde0eb6835"
      ),
      true
    );

    // Builder validation guards: reject impossible thresholds or bad locktimes.
    const { hash } = createHtlcHash(
      "0000000000000000000000000000000000000000000000000000000000000001"
    );
    assert.throws(() => createHtlcSecret({ hashlock: hash, nSigs: 1 }));
    assert.throws(() => createHtlcSecret({ hashlock: hash, nSigsRefund: 1 }));
    assert.throws(() => createHtlcSecret({ hashlock: hash, locktime: -5 }));
    assert.throws(() => createHtlcSecret({ hashlock: hash, locktime: 1.5 }));
    assert.throws(() => createHtlcSecret({ hashlock: hash, locktime: 1000, refundPubkeys: [] }));
    assert.throws(() => createHtlcSecret({ hashlock: hash, pubkeys: [] }));
    assert.throws(() => createHtlcHash(""));
    assert.throws(() => createHtlcSecret({ hashlock: hash, sigflag: "SIG_BOGUS" }));
    assert.throws(() => createHtlcSecret({ hashlock: hash, nonce: "" }));
  });
});
