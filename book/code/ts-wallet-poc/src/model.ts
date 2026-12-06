/** NUT-00 BlindedMessage ("output"): sent by a wallet to request a blind signature. */
export interface BlindedMessage {
  amount: number;
  id: string;
  B_: string;
}

/** NUT-00 BlindSignature ("promise"): returned by the Mint after signing `B_`. */
export interface BlindSignature {
  amount: number;
  id: string;
  C_: string;
}

/** NUT-00 Proof ("input"): an unblinded bearer ecash coin. */
export interface Proof {
  amount: number;
  id: string;
  secret: string;
  C: string;
  witness?: string;
}

/** Flat single-mint Token container (matching cashu-ts's Token shape). */
export interface Token {
  mint: string;
  proofs: Proof[];
  unit?: string;
  memo?: string;
}

/**
 * Decompose a non-negative integer into ascending distinct power-of-two
 * denominations (matches NUT-03's ascending output ordering recommendation).
 * Uses BigInt because JS bitwise operators truncate to 32 bits.
 */
export function splitAmount(amount: number): number[] {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new RangeError(`amount must be a non-negative safe integer, got ${amount}`);
  }
  const out: number[] = [];
  let remaining = BigInt(amount);
  let denom = 1n;
  while (remaining > 0n) {
    if ((remaining & 1n) === 1n) {
      out.push(Number(denom));
    }
    remaining >>= 1n;
    denom <<= 1n;
  }
  return out;
}

/**
 * Validate proof amounts and sum them while rejecting duplicate secrets.
 */
export function totalProofAmount(proofs: readonly Proof[]): number {
  const seen = new Set<string>();
  let total = 0;
  for (const p of proofs) {
    if (!Number.isSafeInteger(p.amount) || p.amount <= 0) {
      throw new RangeError(`Proof amount must be a positive safe integer, got ${p.amount}`);
    }
    if (seen.has(p.secret)) {
      throw new Error(`Duplicate proof secret: ${p.secret}`);
    }
    seen.add(p.secret);
    total += p.amount;
    if (!Number.isSafeInteger(total)) {
      throw new RangeError("Total proof amount exceeds Number.MAX_SAFE_INTEGER");
    }
  }
  return total;
}

function isValidProof(value: unknown): value is Proof {
  if (typeof value !== "object" || value === null) return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.id === "string" &&
    typeof p.secret === "string" &&
    typeof p.C === "string" &&
    typeof p.amount === "number" &&
    Number.isSafeInteger(p.amount) &&
    p.amount > 0
  );
}

function toBase64Url(utf8: string): string {
  const bytes = new TextEncoder().encode(utf8);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(encoded: string): string {
  const std = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const pad = std.length % 4 === 0 ? "" : "=".repeat(4 - (std.length % 4));
  const bin = atob(std + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/**
 * Encode a Token as a NUT-00 V3 (`cashuA`) string.
 * V4 CBOR (`cashuB`) encoding is added in Chapter 6.
 */
export function encodeTokenV3(token: Token): string {
  totalProofAmount(token.proofs);
  const mint = token.mint.replace(/\/+$/, "");
  const payload: Record<string, unknown> = {
    token: [{ mint, proofs: token.proofs }],
  };
  if (token.unit !== undefined) payload.unit = token.unit;
  if (token.memo !== undefined) payload.memo = token.memo;
  return `cashuA${toBase64Url(JSON.stringify(payload))}`;
}

/**
 * Decode a single-mint NUT-00 V3 (`cashuA`) token (bare or `cashu:` URI,
 * padded or unpadded base64url) and validate proof structure and uniqueness.
 */
export function decodeTokenV3(raw: string): Token {
  const trimmed = raw.startsWith("cashu:") ? raw.slice("cashu:".length) : raw;
  if (!trimmed.startsWith("cashuA")) {
    throw new Error("Expected cashuA V3 token prefix");
  }
  const parsed = JSON.parse(fromBase64Url(trimmed.slice("cashuA".length))) as {
    token?: Array<{ mint?: unknown; proofs?: unknown }>;
    unit?: unknown;
    memo?: unknown;
  };
  if (!Array.isArray(parsed.token) || parsed.token.length !== 1) {
    throw new Error("Expected single-mint token entry");
  }
  const entry = parsed.token[0]!;
  if (typeof entry.mint !== "string" || !Array.isArray(entry.proofs)) {
    throw new Error("Malformed V3 token entry");
  }
  if (!entry.proofs.every(isValidProof)) {
    throw new Error("Malformed proof inside V3 token");
  }
  // Reject duplicate secrets or overflowing totals before returning.
  totalProofAmount(entry.proofs);
  return {
    mint: entry.mint.replace(/\/+$/, ""),
    proofs: entry.proofs,
    ...(typeof parsed.unit === "string" ? { unit: parsed.unit } : {}),
    ...(typeof parsed.memo === "string" ? { memo: parsed.memo } : {}),
  };
}
