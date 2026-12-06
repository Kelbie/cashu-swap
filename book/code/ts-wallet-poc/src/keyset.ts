import { createHash } from "node:crypto";
import { pointFromCompressedHex } from "./dhke.js";
import type { MintClient } from "./mint.js";

export type KeysetKeys = Record<string, string>;

export interface KeysetInfo {
  id: string;
  unit: string;
  active: boolean;
  input_fee_ppk?: number;
  final_expiry?: number | null;
}

export interface KeysetEntry extends KeysetInfo {
  keys: KeysetKeys;
}

function normalizeExpiry(expiry?: number | null): number | null {
  if (expiry === undefined || expiry === null || expiry === 0) return null;
  if (!Number.isSafeInteger(expiry) || expiry < 0) {
    throw new Error(`Invalid final_expiry: ${expiry}`);
  }
  return expiry;
}

function normalizeFeePpk(ppk?: number): number {
  const val = ppk ?? 0;
  if (!Number.isSafeInteger(val) || val < 0) {
    throw new Error(`Invalid input_fee_ppk: ${val}`);
  }
  return val;
}

/** Validate a 33-byte compressed secp256k1 pubkey hex string AND verify curve membership. */
export function parseCompressedPubkeyHex(hex: string): Uint8Array {
  if (!/^(02|03)[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error(`Invalid compressed secp256k1 pubkey: ${hex}`);
  }
  // Verify x < p and y² ≡ x³ + 7 (mod p) via the secp256k1 decoder from Chapter 04.
  pointFromCompressedHex(hex);
  const out = new Uint8Array(33);
  for (let i = 0; i < 33; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function sortedEntries(keys: KeysetKeys): Array<[bigint, string, string]> {
  const seen = new Set<bigint>();
  const rows: Array<[bigint, string, string]> = [];
  for (const [rawAmt, hex] of Object.entries(keys)) {
    if (!/^\d+$/.test(rawAmt)) {
      throw new Error(`Invalid denomination amount: ${rawAmt}`);
    }
    const amt = BigInt(rawAmt);
    if (amt <= 0n) {
      throw new Error(`Denomination must be positive: ${rawAmt}`);
    }
    if (seen.has(amt)) {
      throw new Error(`Duplicate numeric denomination: ${rawAmt}`);
    }
    seen.add(amt);
    parseCompressedPubkeyHex(hex);
    rows.push([amt, amt.toString(), hex.toLowerCase()]);
  }
  rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return rows;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Derive deprecated NUT-02 V1 keyset ID (`00` + first 7 bytes of SHA-256 over raw 33-byte pubkeys). */
export function deriveKeysetIdV1(keys: KeysetKeys): string {
  const rows = sortedEntries(keys);
  const hash = createHash("sha256");
  for (const [, , hex] of rows) {
    hash.update(parseCompressedPubkeyHex(hex));
  }
  return "00" + bytesToHex(hash.digest().subarray(0, 7));
}

/** Derive NUT-02 V2 keyset ID (`01` + 32-byte SHA-256 over the UTF-8 metadata preimage). */
export function deriveKeysetIdV2(
  keys: KeysetKeys,
  unit: string,
  inputFeePpk = 0,
  finalExpiry?: number | null
): string {
  const rows = sortedEntries(keys);
  const fee = normalizeFeePpk(inputFeePpk);
  const expiry = normalizeExpiry(finalExpiry);
  let preimage = rows.map(([, amtStr, hex]) => `${amtStr}:${hex}`).join(",");
  preimage += `|unit:${unit.toLowerCase()}`;
  if (fee > 0) {
    preimage += `|input_fee_ppk:${fee}`;
  }
  if (expiry !== null) {
    preimage += `|final_expiry:${expiry}`;
  }
  const digest = createHash("sha256").update(new TextEncoder().encode(preimage)).digest();
  return "01" + bytesToHex(digest);
}

/** Recompute and verify a keyset's advertised ID against its keys and metadata. */
export function verifyKeysetId(entry: KeysetEntry): boolean {
  const id = entry.id.toLowerCase();
  if (id.startsWith("00") && id.length === 16) {
    return deriveKeysetIdV1(entry.keys) === id;
  }
  if (id.startsWith("01") && id.length === 66) {
    return (
      deriveKeysetIdV2(
        entry.keys,
        entry.unit,
        entry.input_fee_ppk ?? 0,
        entry.final_expiry ?? null
      ) === id
    );
  }
  return false;
}

/**
 * Exact integer input fee formula from NUT-02: `(sum(input_fee_ppk) + 999) / 1000`.
 * Enforces JavaScript safe-integer bounds (`<= Number.MAX_SAFE_INTEGER`) on inputs and result.
 */
export function calculateInputFee(
  proofKeysetIds: readonly string[],
  feeLookup: ReadonlyMap<string, number>
): number {
  let sumPpk = 0n;
  for (const id of proofKeysetIds) {
    const ppk = feeLookup.get(id);
    if (ppk === undefined) {
      throw new Error(`Unknown keyset for fee calculation: ${id}`);
    }
    if (!Number.isSafeInteger(ppk) || ppk < 0) {
      throw new Error(`Unsafe or invalid input_fee_ppk for ${id}: ${ppk}`);
    }
    sumPpk += BigInt(ppk);
  }
  if (sumPpk === 0n) return 0;
  const fee = (sumPpk + 999n) / 1000n;
  if (fee > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`Computed input fee exceeds safe integer range: ${fee}`);
  }
  return Number(fee);
}

/** Local wallet keyset cache implementing atomic NUT-02 sync and V2 metadata verification. */
export class KeyChain {
  private keysets = new Map<string, KeysetEntry>();

  /** Sync keyset metadata from `/v1/keysets` and fetch `/v1/keys/{id}` for unseen keysets. */
  async sync(client: MintClient): Promise<void> {
    const { keysets: remote } = await client.getKeysets();
    const seenIds = new Set<string>();
    for (const meta of remote) {
      const canonicalId = meta.id.toLowerCase();
      if (seenIds.has(canonicalId)) {
        throw new Error(`Duplicate keyset ID in /v1/keysets response: ${meta.id}`);
      }
      seenIds.add(canonicalId);
    }

    // Stage all updates into a fresh map so a failed fetch/verification never mutates live state.
    const staged = new Map<string, KeysetEntry>();
    for (const [id, entry] of this.keysets) {
      staged.set(id, { ...entry });
    }

    for (const meta of remote) {
      const canonicalId = meta.id.toLowerCase();
      const nextFee = normalizeFeePpk(meta.input_fee_ppk);
      const nextExpiry = normalizeExpiry(meta.final_expiry);
      const existing = staged.get(canonicalId);

      if (existing) {
        const candidate: KeysetEntry = {
          ...existing,
          id: canonicalId,
          unit: meta.unit,
          active: meta.active,
          input_fee_ppk: nextFee,
          final_expiry: nextExpiry,
        };
        // Re-verify committed metadata (unit, fee, expiry) before staging.
        if (!verifyKeysetId(candidate)) {
          throw new Error(`Keyset metadata mismatch on sync for ${meta.id}`);
        }
        staged.set(canonicalId, candidate);
        continue;
      }

      const { keysets: fetched } = await client.getKeysById(meta.id);
      const entry = fetched.find((k) => k.id.toLowerCase() === canonicalId);
      if (!entry) {
        throw new Error(`Mint did not return keyset ${meta.id}`);
      }
      if (entry.unit.toLowerCase() !== meta.unit.toLowerCase()) {
        throw new Error(`Unit mismatch between /v1/keysets and /v1/keys/${meta.id}`);
      }
      if (
        entry.input_fee_ppk !== undefined &&
        normalizeFeePpk(entry.input_fee_ppk) !== nextFee
      ) {
        throw new Error(`Fee mismatch between /v1/keysets and /v1/keys/${meta.id}`);
      }
      if (
        entry.final_expiry !== undefined &&
        normalizeExpiry(entry.final_expiry) !== nextExpiry
      ) {
        throw new Error(`Expiry mismatch between /v1/keysets and /v1/keys/${meta.id}`);
      }

      const merged: KeysetEntry = {
        ...entry,
        id: canonicalId,
        active: meta.active,
        input_fee_ppk: nextFee,
        final_expiry: nextExpiry,
      };
      if (!verifyKeysetId(merged)) {
        throw new Error(`Keyset ID verification failed for ${meta.id}`);
      }
      staged.set(canonicalId, merged);
    }

    // Mark cached keysets no longer listed by the Mint as inactive to avoid ghost-keyset bugs.
    for (const [id, entry] of staged) {
      if (!seenIds.has(id)) {
        entry.active = false;
      }
    }

    // Publish atomically only after the entire sync succeeds.
    this.keysets = staged;
  }

  /** Resolve a full keyset ID or unambiguous 16-hex-char short keyset ID (`s_id`). */
  resolveKeyset(idOrShort: string): KeysetEntry {
    const query = idOrShort.toLowerCase();
    const exact = this.keysets.get(query);
    if (exact) return exact;
    if (query.length === 16) {
      const matches = [...this.keysets.values()].filter((k) => k.id.startsWith(query));
      if (matches.length === 1 && matches[0]) return matches[0];
      if (matches.length > 1) {
        throw new Error(`Ambiguous short keyset ID: ${idOrShort}`);
      }
    }
    throw new Error(`Unknown keyset ID: ${idOrShort}`);
  }

  /** Pick the cheapest active, unexpired keyset for `unit`. */
  getActiveKeyset(unit: string, nowUnix = Math.floor(Date.now() / 1000)): KeysetEntry {
    const lower = unit.toLowerCase();
    const candidates = [...this.keysets.values()].filter((k) => {
      const exp = normalizeExpiry(k.final_expiry);
      return (
        k.active &&
        k.unit.toLowerCase() === lower &&
        (exp === null || exp > nowUnix)
      );
    });
    candidates.sort((a, b) => (a.input_fee_ppk ?? 0) - (b.input_fee_ppk ?? 0));
    const best = candidates[0];
    if (!best) {
      throw new Error(`No active keyset for unit ${unit}`);
    }
    return best;
  }

  /** Compute the exact integer input fee for a list of proof keyset IDs. */
  feeForProofIds(proofKeysetIds: readonly string[]): number {
    const feeMap = new Map<string, number>();
    for (const [id, entry] of this.keysets) {
      feeMap.set(id, entry.input_fee_ppk ?? 0);
    }
    const resolved = proofKeysetIds.map((id) => this.resolveKeyset(id).id);
    return calculateInputFee(resolved, feeMap);
  }
}
