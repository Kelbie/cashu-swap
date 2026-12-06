import {
  SECP_G,
  SECP_N,
  bigintToBytes32,
  bytesToBigint,
  pointAdd,
  pointFromCompressedHex,
  pointMul,
  pointToCompressedHex,
} from './dhke.js';
import {
  bytesToHex,
  concatArrays,
  concatBytes,
  decodeLowercaseHex,
  minimalBe,
  sha256,
  taggedHash,
  tlvRecord,
} from './v3.js';

export const NUMS_H_HEX =
  '0250929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0';

export function encodeAfterLeaf(
  n: number,
  keysHex: string[],
  time: bigint,
): Uint8Array {
  if (!Number.isInteger(n) || n < 1 || n > keysHex.length) {
    throw new Error('invalid threshold n');
  }
  if (time < 0n || time > (1n << 53n) - 1n) {
    throw new Error('after time out of range');
  }
  const seenX = new Set<bigint>();
  const keyChunks: Uint8Array[] = [];
  for (const k of keysHex) {
    const pt = pointFromCompressedHex(k);
    if (seenX.has(pt.x)) {
      throw new Error('duplicate x-coordinate in leaf keys');
    }
    seenX.add(pt.x);
    keyChunks.push(decodeLowercaseHex(k));
  }
  const keyBytes = concatArrays(keyChunks);
  const leaf = concatBytes(
    new Uint8Array([0x00, 0x02]),
    tlvRecord(0x02, new Uint8Array([n])),
    tlvRecord(0x04, keyBytes),
    tlvRecord(0x06, minimalBe(time)),
  );
  if (leaf.length - 1 > 512) {
    throw new Error('leaf body exceeds 512 bytes');
  }
  return leaf;
}

export function encodeCommitLeaf(hash32: Uint8Array): Uint8Array {
  if (hash32.length !== 32) {
    throw new Error('commit hash must be 32 bytes');
  }
  return concatBytes(new Uint8Array([0x00, 0x04]), tlvRecord(0x08, hash32));
}

export function leafHash(leafBytes: Uint8Array): Uint8Array {
  return taggedHash('Cashu_NutrootLeaf', leafBytes);
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const diff = a[i]! - b[i]!;
    if (diff !== 0) {
      return diff;
    }
  }
  return a.length - b.length;
}

export function branchHash(a: Uint8Array, b: Uint8Array): Uint8Array {
  return taggedHash(
    'Cashu_NutrootBranch',
    compareBytes(a, b) <= 0 ? concatBytes(a, b) : concatBytes(b, a),
  );
}

export function merkleRoot(leaves: Uint8Array[]): Uint8Array {
  if (leaves.length === 0 || leaves.length > 8) {
    throw new Error('nutroot tree requires 1..=8 leaves');
  }
  let level = leaves.map((l) => leafHash(l)).sort(compareBytes);
  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i]!;
      const right = level[i + 1];
      if (right !== undefined) {
        next.push(branchHash(left, right));
      } else {
        next.push(left);
      }
    }
    level = next;
  }
  return level[0]!;
}

export function nutrootTweak(
  internalKeyHex: string,
  root?: Uint8Array,
): { tweak: Uint8Array; secretHex: string } {
  if (root && root.length !== 32) {
    throw new Error('merkle root must be 32 bytes');
  }
  const kBytes = decodeLowercaseHex(internalKeyHex);
  const msg = root ? concatBytes(kBytes, root) : kBytes;
  const tweak = taggedHash('Cashu_NutrootTweak', msg);
  const tScalar = bytesToBigint(tweak) % SECP_N;
  const kPt = pointFromCompressedHex(internalKeyHex);
  const pPt = pointAdd(kPt, pointMul(tScalar, SECP_G));
  if (!pPt) {
    throw new Error('tweaked point at infinity');
  }
  return { tweak, secretHex: pointToCompressedHex(pPt) };
}

export function p2bkSlotBlinding(
  ephemeralSk: bigint,
  recipientPkHex: string,
  slot: number,
): { r: Uint8Array; blindedPkHex: string } {
  if (ephemeralSk <= 0n || ephemeralSk >= SECP_N) {
    throw new Error('ephemeral scalar out of range');
  }
  if (!Number.isInteger(slot) || slot < 0 || slot > 255) {
    throw new Error('P2BK slot must be in 0..=255');
  }
  const recipientPt = pointFromCompressedHex(recipientPkHex);
  const shared = pointMul(ephemeralSk, recipientPt);
  const zx = bigintToBytes32(shared.x);
  const prefix = new TextEncoder().encode('Cashu_P2BK_v1');

  let rBytes = sha256(concatBytes(prefix, zx, new Uint8Array([slot])));
  let rScalar = bytesToBigint(rBytes);
  if (rScalar === 0n || rScalar >= SECP_N) {
    rBytes = sha256(concatBytes(prefix, zx, new Uint8Array([slot, 0xff])));
    rScalar = bytesToBigint(rBytes);
    if (rScalar === 0n || rScalar >= SECP_N) {
      throw new Error('P2BK blinding scalar out of range');
    }
  }
  const blindedPt = pointAdd(recipientPt, pointMul(rScalar, SECP_G));
  if (!blindedPt) {
    throw new Error('blinded point at infinity');
  }
  return { r: rBytes, blindedPkHex: pointToCompressedHex(blindedPt) };
}

export function scriptDigest(
  inputDigest: Uint8Array,
  leafBytes: Uint8Array,
): Uint8Array {
  if (inputDigest.length !== 32) {
    throw new Error('inputDigest must be 32 bytes');
  }
  return taggedHash(
    'Cashu_NutrootScript',
    concatBytes(inputDigest, leafHash(leafBytes)),
  );
}

export interface NutspASpend {
  input: number;
  secret: string;
  leaf: string;
  control: { K: string; path: string[] };
  E?: string;
  slots?: number[];
  signatures: string[];
}

export interface NutspAPackage {
  version: 'nutspA';
  transcript: string;
  spends: NutspASpend[];
}

export function encodeNutspA(pkg: NutspAPackage): string {
  // Explicitly project defined fields so a runtime `preimage` never leaks.
  const clean: NutspAPackage = {
    version: 'nutspA',
    transcript: pkg.transcript,
    spends: pkg.spends.map((s) => ({
      input: s.input,
      secret: s.secret,
      leaf: s.leaf,
      control: { K: s.control.K, path: [...s.control.path] },
      ...(s.E !== undefined ? { E: s.E } : {}),
      ...(s.slots !== undefined ? { slots: [...s.slots] } : {}),
      signatures: [...s.signatures],
    })),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(clean));
  let binary = '';
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  const b64url = btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  return `nutspA${b64url}`;
}

function isLowerHex(s: unknown): s is string {
  return typeof s === 'string' && s.length > 0 && s.length % 2 === 0 && /^[0-9a-f]+$/.test(s);
}

export function decodeNutspA(encoded: string): NutspAPackage {
  if (!encoded.startsWith('nutspA')) {
    throw new Error('signing package must start with nutspA');
  }
  const body = encoded.slice(6);
  if (!/^[A-Za-z0-9_-]+$/.test(body) || body.length % 4 === 1) {
    throw new Error('nutspA must use unpadded base64url');
  }
  const b64 = body.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const parsed = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(bytes),
  ) as Partial<NutspAPackage>;
  if (
    parsed.version !== 'nutspA' ||
    !isLowerHex(parsed.transcript) ||
    !Array.isArray(parsed.spends)
  ) {
    throw new Error('invalid nutspA payload');
  }
  for (const s of parsed.spends as Partial<NutspASpend>[]) {
    if (
      typeof s.input !== 'number' ||
      !Number.isSafeInteger(s.input) ||
      s.input < 0 ||
      !isLowerHex(s.secret) ||
      s.secret.length !== 66 ||
      !isLowerHex(s.leaf) ||
      !s.control ||
      !isLowerHex(s.control.K) ||
      s.control.K.length !== 66 ||
      !Array.isArray(s.control.path) ||
      s.control.path.length > 3 ||
      !s.control.path.every((p) => isLowerHex(p) && p.length === 64) ||
      !Array.isArray(s.signatures) ||
      !s.signatures.every((sig) => isLowerHex(sig) && sig.length === 128) ||
      (s.E !== undefined && (!isLowerHex(s.E) || s.E.length !== 66)) ||
      (s.slots !== undefined &&
        (!Array.isArray(s.slots) ||
          !s.slots.every((slot) => Number.isInteger(slot) && slot >= 0 && slot <= 255)))
    ) {
      throw new Error('invalid nutspA spend entry');
    }
  }
  return parsed as NutspAPackage;
}
