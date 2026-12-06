import assert from "node:assert/strict";
import test from "node:test";
import {
  KeyChain,
  SECP_G,
  buildNut20Message,
  calculateBlankOutputCount,
  createBlankOutputs,
  createDleq,
  deriveKeysetIdV2,
  nut20MessageDigest,
  pointFromCompressedHex,
  pointToCompressedHex,
  signBlindedMessage,
  unblindMeltChange,
  verifyProof,
} from "../dist/index.js";

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

test("NUT-08 blank output count formula", () => {
  assert.equal(calculateBlankOutputCount(0), 0);
  assert.equal(calculateBlankOutputCount(1), 1);
  assert.equal(calculateBlankOutputCount(2), 1);
  assert.equal(calculateBlankOutputCount(3), 2);
  assert.equal(calculateBlankOutputCount(4), 2);
  assert.equal(calculateBlankOutputCount(1000), 10);
});

test("NUT-20 official message transcript and SHA-256 test vector", () => {
  const quote = "0192d3c0-7e8a-7c3d-8e9f-1a2b3c4d5e6f";
  const outputs = [
    {
      amount: 1,
      B_: "036d6caac248af96f6afa7f904f550253a0f3ef3f5aa2fe6838a95b216691468e2",
    },
    {
      amount: 1,
      B_: "021f8a566c205633d029094747d2e18f44e05993dda7a5f88f496078205f656e59",
    },
  ];
  const expectedMsg =
    "43617368755f4d696e7451756f74655369675f76310000002430313932643363302d376538612d376333642d386539662d316132623363346435653666000000010100000021036d6caac248af96f6afa7f904f550253a0f3ef3f5aa2fe6838a95b216691468e2000000010100000021021f8a566c205633d029094747d2e18f44e05993dda7a5f88f496078205f656e59";
  assert.equal(bytesToHex(buildNut20Message(quote, outputs)), expectedMsg);
  assert.equal(
    bytesToHex(nut20MessageDigest(quote, outputs)),
    "c164fd384879f74ab6ea2e7cf13d90ed42e6df9d5de607eeb5c9cc7d36fb1c21"
  );
});

test("NUT-08 blank output creation and change unblinding (including DLEQ)", () => {
  const privKeys = { "1": 201n, "2": 202n, "4": 204n, "8": 208n };
  const pubKeys = Object.fromEntries(
    Object.entries(privKeys).map(([amt, k]) => [
      amt,
      pointToCompressedHex(signBlindedMessage(SECP_G, k)),
    ])
  );
  const ksId = deriveKeysetIdV2(pubKeys, "sat", 0, null);
  const chain = new KeyChain();
  chain["keysets"].set(ksId, {
    id: ksId,
    unit: "sat",
    active: false, // Even if keyset rotated inactive mid-melt, change must still unblind!
    input_fee_ppk: 0,
    final_expiry: null,
    keys: pubKeys,
  });

  // 10 blank outputs sent, Mint imprints [1, 4] (5 sats change) onto leading two blanks.
  const blanks = createBlankOutputs(10, ksId);
  const changeSigs = [1, 4].map((amount, idx) => {
    const B_ = pointFromCompressedHex(blanks[idx].B_);
    const { C_, dleq } = createDleq(B_, privKeys[String(amount)]);
    return { amount, id: ksId, C_: pointToCompressedHex(C_), dleq };
  });

  const changeProofs = unblindMeltChange(blanks, changeSigs, chain);
  assert.equal(changeProofs.length, 2);
  assert.equal(
    changeProofs.reduce((s, p) => s + p.amount, 0),
    5
  );
  const utf8 = new TextEncoder();
  assert.equal(
    verifyProof(
      utf8.encode(changeProofs[1].secret),
      pointFromCompressedHex(changeProofs[1].C),
      privKeys["4"]
    ),
    true
  );
});
