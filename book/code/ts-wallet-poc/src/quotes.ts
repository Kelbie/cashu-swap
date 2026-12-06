import { createHash, randomBytes } from "node:crypto";
import {
  blindMessage,
  pointFromCompressedHex,
  pointToCompressedHex,
  unblindSignature,
  verifyDleq,
} from "./dhke.js";
import type { TokenV4Proof } from "./cbor.js";
import type { KeyChain } from "./keyset.js";

const utf8 = new TextEncoder();
const SECP_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error(`Invalid hex: ${hex}`);
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * NUT-08 blank output count: `0` when `amount == 0`, else `max(ceil(log2(amount)), 1)`.
 * Uses exact BigInt bit-length arithmetic (no floating-point `Math.log2`).
 */
export function calculateBlankOutputCount(amount: number): number {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new Error(`Invalid blank output basis: ${amount}`);
  }
  if (amount === 0) return 0;
  if (amount === 1) return 1;
  return (BigInt(amount) - 1n).toString(2).length;
}

function minimalBigEndianBytes(amount: number): Uint8Array {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new Error(`Invalid NUT-20 output amount: ${amount}`);
  }
  if (amount === 0) return new Uint8Array(0);
  let hex = BigInt(amount).toString(16);
  if (hex.length % 2 !== 0) hex = "0" + hex;
  return hexToBytes(hex);
}

function len32Prefix(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + bytes.length);
  const len = bytes.length >>> 0;
  out[0] = (len >>> 24) & 0xff;
  out[1] = (len >>> 16) & 0xff;
  out[2] = (len >>> 8) & 0xff;
  out[3] = len & 0xff;
  out.set(bytes, 4);
  return out;
}

/** Build the NUT-20 domain-separated, length-framed message (`Cashu_MintQuoteSig_v1`). */
export function buildNut20Message(
  quote: string,
  outputs: ReadonlyArray<{ amount: number; B_: string }>
): Uint8Array {
  const parts: Uint8Array[] = [
    utf8.encode("Cashu_MintQuoteSig_v1"),
    len32Prefix(utf8.encode(quote)),
  ];
  for (const out of outputs) {
    parts.push(len32Prefix(minimalBigEndianBytes(out.amount)));
    parts.push(len32Prefix(hexToBytes(out.B_)));
  }
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** Compute the 32-byte SHA-256 digest signed with BIP-340 Schnorr in NUT-20. */
export function nut20MessageDigest(
  quote: string,
  outputs: ReadonlyArray<{ amount: number; B_: string }>
): Uint8Array {
  return createHash("sha256").update(buildNut20Message(quote, outputs)).digest();
}

export interface PendingBlankOutput {
  id: string;
  secret: string;
  r: bigint;
  rHex: string;
  B_: string;
}

/** Generate `count` NUT-08 blank outputs (`amount: 0`) for an active keyset. */
export function createBlankOutputs(count: number, keysetId: string): PendingBlankOutput[] {
  const blanks: PendingBlankOutput[] = [];
  for (let i = 0; i < count; i++) {
    const secBytes = randomBytes(32);
    const secret = Array.from(secBytes, (b) => b.toString(16).padStart(2, "0")).join("");
    const rBytes = randomBytes(32);
    let r = 0n;
    for (const b of rBytes) r = (r << 8n) | BigInt(b);
    r = (r % (SECP_N - 1n)) + 1n;
    const rHex = r.toString(16).padStart(64, "0");
    const B_ = pointToCompressedHex(blindMessage(utf8.encode(secret), r));
    blanks.push({ id: keysetId, secret, r, rHex, B_ });
  }
  return blanks;
}

/**
 * Unblind NUT-08 melt change signatures paired by index to the leading blank outputs.
 * Uses each signature's `id` and Mint-imprinted `amount` (even if that keyset rotated inactive).
 */
export function unblindMeltChange(
  blanks: readonly PendingBlankOutput[],
  changeSignatures: ReadonlyArray<{
    amount: number;
    id: string;
    C_: string;
    dleq?: { e: string; s: string };
  }>,
  keyChain: KeyChain
): TokenV4Proof[] {
  if (changeSignatures.length > blanks.length) {
    throw new Error("Mint returned more change signatures than blank outputs sent");
  }
  const proofs: TokenV4Proof[] = [];
  for (let i = 0; i < changeSignatures.length; i++) {
    const sig = changeSignatures[i]!;
    if (sig.amount <= 0) continue; // Ignore zero-amount signatures defensively.
    const blank = blanks[i]!;
    const ks = keyChain.resolveKeyset(sig.id);
    const keyHex = ks.keys[String(sig.amount)];
    if (!keyHex) {
      throw new Error(`Missing key for change amount ${sig.amount} in keyset ${ks.id}`);
    }
    const K = pointFromCompressedHex(keyHex);
    const C_ = pointFromCompressedHex(sig.C_);
    if (sig.dleq) {
      const ok = verifyDleq(pointFromCompressedHex(blank.B_), C_, sig.dleq, K);
      if (!ok) throw new Error(`Invalid Mint DLEQ on change output ${i}`);
    }
    const C = unblindSignature(C_, blank.r, K);
    const proof: TokenV4Proof = {
      amount: sig.amount,
      id: ks.id,
      secret: blank.secret,
      C: pointToCompressedHex(C),
    };
    if (sig.dleq) {
      proof.dleq = { e: sig.dleq.e, s: sig.dleq.s, r: blank.rHex };
    }
    proofs.push(proof);
  }
  return proofs;
}
