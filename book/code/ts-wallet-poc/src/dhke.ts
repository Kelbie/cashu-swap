import { createHash, createHmac } from "node:crypto";
import { modPow, modInv } from "./toyCurve.js";

export const SECP_P = (1n << 256n) - (1n << 32n) - 977n;
export const SECP_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
export const SECP_G: Point = {
  x: 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  y: 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
};

const DOMAIN_SEPARATOR = new TextEncoder().encode("Secp256k1_HashToCurve_Cashu_");
const DLEQ_NONCE_DST = new TextEncoder().encode("Cashu_DLEQ_R_v1");

export type Point = { x: bigint; y: bigint };

export interface BlindSignatureDleq {
  e: string; // 64-char hex
  s: string; // 64-char hex
}

export interface ProofDleq extends BlindSignatureDleq {
  r: string; // 64-char hex
}

function mod(a: bigint, m: bigint): bigint {
  return ((a % m) + m) % m;
}

export function assertValidScalar(k: bigint, label = "scalar"): void {
  if (k <= 0n || k >= SECP_N) {
    throw new RangeError(`${label} must satisfy 1 <= scalar < n`);
  }
}

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error(`Invalid hex string: ${hex}`);
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

export function bigintToBytes32(n: bigint): Uint8Array {
  return hexToBytes(n.toString(16).padStart(64, "0"));
}

export function bytesToBigint(bytes: Uint8Array): bigint {
  return BigInt("0x" + bytesToHex(bytes));
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function sha256(data: Uint8Array): Uint8Array {
  return new Uint8Array(createHash("sha256").update(data).digest());
}

export function pointAdd(a: Point | null, b: Point | null): Point | null {
  if (a === null) return b;
  if (b === null) return a;
  if (a.x === b.x && mod(a.y + b.y, SECP_P) === 0n) return null;
  const lambda =
    a.x === b.x && a.y === b.y
      ? mod(3n * a.x * a.x * modInv(2n * a.y, SECP_P), SECP_P)
      : mod((b.y - a.y) * modInv(b.x - a.x, SECP_P), SECP_P);
  const x3 = mod(lambda * lambda - a.x - b.x, SECP_P);
  const y3 = mod(lambda * (a.x - x3) - a.y, SECP_P);
  return { x: x3, y: y3 };
}

export function pointNeg(p: Point): Point {
  return { x: p.x, y: mod(-p.y, SECP_P) };
}

export function pointMul(k: bigint, pt: Point): Point {
  assertValidScalar(k, "k");
  let acc: Point | null = null;
  let base: Point | null = pt;
  let rem = k;
  while (rem > 0n) {
    if ((rem & 1n) === 1n) acc = pointAdd(acc, base);
    base = pointAdd(base, base);
    rem >>= 1n;
  }
  if (acc === null) throw new Error("Result is point at infinity");
  return acc;
}

export function pointToCompressedHex(pt: Point): string {
  const prefix = pt.y % 2n === 0n ? "02" : "03";
  return prefix + pt.x.toString(16).padStart(64, "0");
}

export function pointToUncompressedBytes(pt: Point): Uint8Array {
  const out = new Uint8Array(65);
  out[0] = 0x04;
  out.set(bigintToBytes32(pt.x), 1);
  out.set(bigintToBytes32(pt.y), 33);
  return out;
}

export function pointFromCompressedHex(hex: string): Point {
  if (hex.length !== 66 || (!hex.startsWith("02") && !hex.startsWith("03"))) {
    throw new Error(`Invalid compressed secp256k1 point hex: ${hex}`);
  }
  const x = BigInt("0x" + hex.slice(2));
  if (x >= SECP_P) throw new Error("Point x-coordinate >= p");
  const rhs = mod(modPow(x, 3n, SECP_P) + 7n, SECP_P);
  // secp256k1 p ≡ 3 (mod 4), so sqrt(rhs) = rhs^((p+1)/4) mod p
  let y = modPow(rhs, (SECP_P + 1n) >> 2n, SECP_P);
  if (mod(y * y, SECP_P) !== rhs) throw new Error("Point is not on secp256k1");
  const wantOdd = hex.startsWith("03");
  if ((y % 2n === 1n) !== wantOdd) y = SECP_P - y;
  return { x, y };
}

/** NUT-00 hash_to_curve(x): maps arbitrary bytes to an even-y secp256k1 point. */
export function hashToCurve(secretBytes: Uint8Array): Point {
  const msgHash = sha256(concatBytes(DOMAIN_SEPARATOR, secretBytes));
  const ctrBytes = new Uint8Array(4);
  const view = new DataView(ctrBytes.buffer);
  for (let counter = 0; counter < 65_536; counter++) {
    view.setUint32(0, counter, true);
    const digest = sha256(concatBytes(msgHash, ctrBytes));
    try {
      return pointFromCompressedHex("02" + bytesToHex(digest));
    } catch {
      // Candidate x not on curve; try next counter.
    }
  }
  throw new Error("No valid point found in hashToCurve");
}

/** Alice blinds a secret byte array: B_ = hash_to_curve(secret) + r · G. */
export function blindMessage(secretBytes: Uint8Array, r: bigint): Point {
  assertValidScalar(r, "blinding factor r");
  const Y = hashToCurve(secretBytes);
  const B_ = pointAdd(Y, pointMul(r, SECP_G));
  if (B_ === null) throw new Error("Blinded message is point at infinity");
  return B_;
}

/** Bob signs Alice's blinded message: C_ = k · B_. */
export function signBlindedMessage(B_: Point, k: bigint): Point {
  return pointMul(k, B_);
}

/** Alice unblinds Bob's signature: C = C_ - r · K. */
export function unblindSignature(C_: Point, r: bigint, mintPubkey: Point): Point {
  assertValidScalar(r, "blinding factor r");
  const C = pointAdd(C_, pointNeg(pointMul(r, mintPubkey)));
  if (C === null) throw new Error("Unblinded signature is point at infinity");
  return C;
}

/** Bob verifies a redeemed coin: k · hash_to_curve(secretBytes) == C. */
export function verifyProof(secretBytes: Uint8Array, C: Point, k: bigint): boolean {
  const expected = pointMul(k, hashToCurve(secretBytes));
  return expected.x === C.x && expected.y === C.y;
}

/** NUT-12 hash_e(R1, R2, A, C'): SHA-256 of concatenated 130-char lowercase uncompressed hex. */
export function hashE(points: [Point, Point, Point, Point]): Uint8Array {
  const asciiHex = points.map((p) => bytesToHex(pointToUncompressedBytes(p))).join("");
  return sha256(new TextEncoder().encode(asciiHex));
}

/** NUT-12 deterministic DLEQ nonce via rejection-sampled HMAC-SHA256. */
export function deriveDleqNonce(mintKey: bigint, A: Point, B_: Point, C_: Point): bigint {
  assertValidScalar(mintKey, "mintKey");
  const keyBytes = bigintToBytes32(mintKey);
  const base = concatBytes(
    DLEQ_NONCE_DST,
    pointToUncompressedBytes(A),
    pointToUncompressedBytes(B_),
    pointToUncompressedBytes(C_)
  );
  for (let ctr = 0; ctr < 256; ctr++) {
    const h = new Uint8Array(
      createHmac("sha256", keyBytes).update(concatBytes(base, new Uint8Array([ctr]))).digest()
    );
    const r = bytesToBigint(h);
    if (r > 0n && r < SECP_N) return r;
  }
  throw new Error("DLEQ nonce derivation failed");
}

/** Bob creates a NUT-12 DLEQ proof {e, s} for C_ = a · B_. */
export function createDleq(B_: Point, mintKey: bigint): { C_: Point; dleq: BlindSignatureDleq } {
  const A = pointMul(mintKey, SECP_G);
  const C_ = pointMul(mintKey, B_);
  const rDleq = deriveDleqNonce(mintKey, A, B_, C_);
  const R1 = pointMul(rDleq, SECP_G);
  const R2 = pointMul(rDleq, B_);
  const eBytes = hashE([R1, R2, A, C_]);
  const e = bytesToBigint(eBytes);
  assertValidScalar(e, "challenge e");
  const s = mod(rDleq + e * mintKey, SECP_N);
  assertValidScalar(s, "response s");
  return {
    C_,
    dleq: {
      e: bytesToHex(eBytes),
      s: s.toString(16).padStart(64, "0"),
    },
  };
}

/** Alice verifies Bob's DLEQ {e, s} on (B_, C_) against Mint public key A. */
export function verifyDleq(B_: Point, C_: Point, dleq: BlindSignatureDleq, A: Point): boolean {
  try {
    const e = BigInt("0x" + dleq.e);
    const s = BigInt("0x" + dleq.s);
    assertValidScalar(e, "e");
    assertValidScalar(s, "s");
    const R1 = pointAdd(pointMul(s, SECP_G), pointNeg(pointMul(e, A)));
    const R2 = pointAdd(pointMul(s, B_), pointNeg(pointMul(e, C_)));
    if (R1 === null || R2 === null) return false;
    return bytesToHex(hashE([R1, R2, A, C_])) === dleq.e.toLowerCase();
  } catch {
    return false;
  }
}

/** Carol verifies a received Proof offline by reblinding with dleq.r. */
export function verifyProofDleq(
  secretBytes: Uint8Array,
  C: Point,
  dleq: ProofDleq,
  A: Point
): boolean {
  try {
    const r = BigInt("0x" + dleq.r);
    assertValidScalar(r, "r");
    const B_ = blindMessage(secretBytes, r);
    const C_ = pointAdd(C, pointMul(r, A));
    if (C_ === null) return false;
    return verifyDleq(B_, C_, { e: dleq.e, s: dleq.s }, A);
  } catch {
    return false;
  }
}
