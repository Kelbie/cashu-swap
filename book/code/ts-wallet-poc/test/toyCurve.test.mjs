import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  TOY_SECP,
  modPow,
  modInv,
  isOnCurve,
  negatePoint,
  addPoints,
  scalarMul,
  compressPoint,
} from "../dist/index.js";

test("toy secp256k1 (p=43) doubling, order, and compression", () => {
  const G = { x: 2n, y: 12n };
  assert.equal(isOnCurve(G, TOY_SECP), true);
  assert.equal(modInv(24n, 43n), 9n);
  assert.deepEqual(addPoints(G, G, TOY_SECP), { x: 7n, y: 7n });
  assert.deepEqual(scalarMul(7n, G, TOY_SECP), { x: 25n, y: 18n });
  assert.equal(scalarMul(31n, G, TOY_SECP), null);
  assert.deepEqual(compressPoint(G), [0x02, 2n]);
  assert.deepEqual(compressPoint({ x: 7n, y: 7n }), [0x03, 7n]);
});

test("toy secp256k1 full BDHKE round-trip", () => {
  const G = { x: 2n, y: 12n };
  const k = 7n;
  const K = scalarMul(k, G);
  const Y = { x: 12n, y: 12n };
  const r = 3n;

  const B_ = addPoints(Y, scalarMul(r, G));
  const C_ = scalarMul(k, B_);
  const C = addPoints(C_, negatePoint(scalarMul(r, K)));
  const expected = scalarMul(k, Y);

  assert.deepEqual(B_, { x: 32n, y: 40n });
  assert.deepEqual(C_, { x: 29n, y: 12n });
  assert.deepEqual(C, { x: 21n, y: 18n });
  assert.deepEqual(C, expected);
});

test("NUT-00 hash_to_curve vectors on real secp256k1 prime p", () => {
  const SECP_P = (1n << 256n) - (1n << 32n) - 977n;
  const DST = Buffer.from("Secp256k1_HashToCurve_Cashu_", "utf8");

  function hashToCurveHex(msgBytes) {
    const msgHash = createHash("sha256").update(DST).update(msgBytes).digest();
    const ctrBuf = Buffer.alloc(4);
    for (let counter = 0; counter < 65536; counter++) {
      ctrBuf.writeUInt32LE(counter, 0);
      const xBytes = createHash("sha256").update(msgHash).update(ctrBuf).digest();
      const x = BigInt("0x" + xBytes.toString("hex"));
      if (x >= SECP_P) continue;
      const rhs = (modPow(x, 3n, SECP_P) + 7n) % SECP_P;
      // Euler's criterion: rhs is a square mod p iff rhs^((p-1)/2) == 1 (or 0)
      if (rhs === 0n || modPow(rhs, (SECP_P - 1n) >> 1n, SECP_P) === 1n) {
        return { counter, hex: "02" + xBytes.toString("hex") };
      }
    }
    throw new Error("No valid point found");
  }

  const v1 = hashToCurveHex(Buffer.from("00".repeat(32), "hex"));
  assert.equal(v1.counter, 0);
  assert.equal(v1.hex, "024cce997d3b518f739663b757deaec95bcd9473c30a14ac2fd04023a739d1a725");

  const v2 = hashToCurveHex(Buffer.from("00".repeat(31) + "01", "hex"));
  assert.equal(v2.counter, 3);
  assert.equal(v2.hex, "022e7158e11c9506f1aa4248bf531298daa7febd6194f003edcd9b93ade6253acf");

  const v3 = hashToCurveHex(Buffer.from("00".repeat(31) + "02", "hex"));
  assert.equal(v3.counter, 3);
  assert.equal(v3.hex, "026cdbe15362df59cd1dd3c9c11de8aedac2106eca69236ecd9fbe117af897be4f");
});
