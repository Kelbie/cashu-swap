export type ToyPoint = { x: bigint; y: bigint } | null; // null represents the point at infinity (O)

export interface ToyCurveParams {
  p: bigint;
  b: bigint;
}

/** Toy secp256k1: y^2 = x^3 + 7 (mod 43), prime group order n = 31. */
export const TOY_SECP: ToyCurveParams = { p: 43n, b: 7n };

function mod(a: bigint, p: bigint): bigint {
  return ((a % p) + p) % p;
}

export function modPow(base: bigint, exp: bigint, m: bigint): bigint {
  let acc = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) === 1n) acc = (acc * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return acc;
}

/** Modular inverse a^(-1) mod p for prime p via Fermat's Little Theorem. */
export function modInv(a: bigint, p: bigint): bigint {
  const n = mod(a, p);
  if (n === 0n) throw new RangeError("Zero has no modular inverse");
  return modPow(n, p - 2n, p);
}

export function isOnCurve(pt: ToyPoint, curve: ToyCurveParams = TOY_SECP): boolean {
  if (pt === null) return true;
  const lhs = mod(pt.y * pt.y, curve.p);
  const rhs = mod(pt.x * pt.x * pt.x + curve.b, curve.p);
  return lhs === rhs;
}

export function negatePoint(pt: ToyPoint, curve: ToyCurveParams = TOY_SECP): ToyPoint {
  if (pt === null) return null;
  return { x: pt.x, y: mod(-pt.y, curve.p) };
}

export function addPoints(a: ToyPoint, b: ToyPoint, curve: ToyCurveParams = TOY_SECP): ToyPoint {
  if (a === null) return b;
  if (b === null) return a;
  const { p } = curve;
  if (a.x === b.x && mod(a.y + b.y, p) === 0n) return null;

  const lambda =
    a.x === b.x && a.y === b.y
      ? mod(3n * a.x * a.x * modInv(2n * a.y, p), p)
      : mod((b.y - a.y) * modInv(b.x - a.x, p), p);

  const x3 = mod(lambda * lambda - a.x - b.x, p);
  const y3 = mod(lambda * (a.x - x3) - a.y, p);
  return { x: x3, y: y3 };
}

/** Double-and-add scalar multiplication: k · pt. */
export function scalarMul(k: bigint, pt: ToyPoint, curve: ToyCurveParams = TOY_SECP): ToyPoint {
  if (k < 0n) throw new RangeError("Scalar k must be non-negative");
  let acc: ToyPoint = null;
  let base: ToyPoint = pt;
  let rem = k;
  while (rem > 0n) {
    if ((rem & 1n) === 1n) acc = addPoints(acc, base, curve);
    base = addPoints(base, base, curve);
    rem >>= 1n;
  }
  return acc;
}

/** SEC1-style compressed encoding: [0x02 if y even else 0x03, x]. */
export function compressPoint(pt: ToyPoint): [number, bigint] | null {
  if (pt === null) return null;
  return [pt.y % 2n === 0n ? 0x02 : 0x03, pt.x];
}
