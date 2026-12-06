import test from "node:test";
import assert from "node:assert/strict";
import {
  splitAmount,
  totalProofAmount,
  encodeTokenV3,
  decodeTokenV3,
} from "../dist/index.js";

const sampleProof = (amount, secret) => ({
  amount,
  id: "009a1f293253e41e",
  secret,
  C: "02698c4e2b5f9534cd0687d87513c759790cf829aa5739184a3e3735471fbda904",
});

test("splitAmount returns ascending distinct powers of two", () => {
  assert.deepEqual(splitAmount(0), []);
  assert.deepEqual(splitAmount(13), [1, 4, 8]);
  assert.deepEqual(splitAmount(42), [2, 8, 32]);
  assert.deepEqual(splitAmount(75), [1, 2, 8, 64]);
  assert.deepEqual(splitAmount(1000), [8, 32, 64, 128, 256, 512]);
});

test("totalProofAmount validates positive amounts and rejects duplicate secrets", () => {
  const proofs = [sampleProof(1, "s1"), sampleProof(4, "s2"), sampleProof(8, "s3")];
  assert.equal(totalProofAmount(proofs), 13);

  assert.throws(
    () => totalProofAmount([sampleProof(8, "dup"), sampleProof(8, "dup")]),
    /Duplicate proof secret/
  );
  assert.throws(
    () => totalProofAmount([sampleProof(-1, "neg")]),
    /positive safe integer/
  );
  assert.throws(
    () => totalProofAmount([sampleProof(0, "zero")]),
    /positive safe integer/
  );
});

test("encodeTokenV3 and decodeTokenV3 handle bare, URI-prefixed, and padded forms", () => {
  const original = {
    mint: "https://mint.example///",
    unit: "sat",
    memo: "coffee",
    proofs: [sampleProof(1, "a"), sampleProof(4, "b"), sampleProof(8, "c")],
  };
  const bare = encodeTokenV3(original);
  assert.ok(bare.startsWith("cashuA"));
  assert.ok(!bare.endsWith("="));

  // 1. Bare unpadded form
  const fromBare = decodeTokenV3(bare);
  assert.equal(fromBare.mint, "https://mint.example");
  assert.equal(totalProofAmount(fromBare.proofs), 13);

  // 2. URI-prefixed form
  const fromUri = decodeTokenV3(`cashu:${bare}`);
  assert.equal(fromUri.memo, "coffee");

  // 3. Explicitly padded base64url form
  const payload = bare.slice("cashuA".length);
  const padLen = (4 - (payload.length % 4)) % 4;
  const padded = `cashuA${payload}${"=".repeat(padLen)}`;
  const fromPadded = decodeTokenV3(padded);
  assert.equal(fromPadded.unit, "sat");
  assert.equal(totalProofAmount(fromPadded.proofs), 13);
});
