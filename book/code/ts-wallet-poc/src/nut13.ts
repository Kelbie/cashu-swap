import { createHmac, pbkdf2Sync } from "node:crypto";
import {
  SECP_G,
  SECP_N,
  bigintToBytes32,
  blindMessage,
  bytesToBigint,
  bytesToHex,
  hashToCurve,
  hexToBytes,
  pointFromCompressedHex,
  pointMul,
  pointToCompressedHex,
  unblindSignature,
  verifyDleq,
} from "./dhke.js";
import type { KeyChain } from "./keyset.js";
import type { MintClient } from "./mint.js";
import type { Proof } from "./model.js";

const HARDENED = 0x80000000;
const KEYSET_INT_MOD = 2147483647n; // 2^31 - 1 (NOT 2^31!)
const NUT13_V2_DST = new TextEncoder().encode("Cashu_KDF_HMAC_SHA256");

export interface DerivedOutputKeys {
  secret: string; // 64-char lowercase hex string (UTF-8 encoded when hashed to curve)
  r: bigint;
  rHex: string; // 64-char lowercase hex scalar
}

export interface Bip32Node {
  key: bigint;
  chainCode: Uint8Array;
}

/** BIP-39 mnemonic -> 64-byte seed via PBKDF2-HMAC-SHA512 (2048 iterations). */
export function mnemonicToSeed(mnemonic: string, passphrase = ""): Uint8Array {
  const enc = new TextEncoder();
  const normMnemonic = enc.encode(mnemonic.normalize("NFKD"));
  const normSalt = enc.encode(("mnemonic" + passphrase).normalize("NFKD"));
  return new Uint8Array(pbkdf2Sync(normMnemonic, normSalt, 2048, 64, "sha512"));
}

function assertSeed64(seed: Uint8Array): void {
  if (seed.length !== 64) {
    throw new RangeError(`NUT-13 seed must be 64 bytes, got ${seed.length}`);
  }
}

function hmacSha512(key: Uint8Array | string, data: Uint8Array): Uint8Array {
  return new Uint8Array(createHmac("sha512", key).update(data).digest());
}

function hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array {
  return new Uint8Array(createHmac("sha256", key).update(data).digest());
}

export function bip32Master(seed: Uint8Array): Bip32Node {
  assertSeed64(seed);
  const I = hmacSha512("Bitcoin seed", seed);
  const key = bytesToBigint(I.subarray(0, 32));
  if (key === 0n || key >= SECP_N) {
    throw new Error("Invalid BIP-32 master key");
  }
  return { key, chainCode: I.subarray(32, 64) };
}

export function bip32DeriveChild(parent: Bip32Node, index: number): Bip32Node {
  if (!Number.isInteger(index) || index < 0 || index > 0xffffffff) {
    throw new RangeError(`Invalid BIP-32 child index: ${index}`);
  }
  const data = new Uint8Array(37);
  if (index >= HARDENED) {
    data[0] = 0x00;
    data.set(bigintToBytes32(parent.key), 1);
  } else {
    const pub = hexToBytes(pointToCompressedHex(pointMul(parent.key, SECP_G)));
    data.set(pub, 0);
  }
  const view = new DataView(data.buffer);
  view.setUint32(33, index >>> 0, false);

  const I = hmacSha512(parent.chainCode, data);
  const il = bytesToBigint(I.subarray(0, 32));
  if (il >= SECP_N) {
    throw new Error(`Invalid BIP-32 scalar at index ${index}`);
  }
  const childKey = (il + parent.key) % SECP_N;
  if (childKey === 0n) {
    throw new Error(`Zero BIP-32 child key at index ${index}`);
  }
  return { key: childKey, chainCode: I.subarray(32, 64) };
}

/** NUT-13 V1: map a 16-char hex `00...` keyset ID to a 31-bit integer mod (2^31 - 1). */
export function keysetIdToInt(keysetId: string): number {
  const clean = keysetId.toLowerCase();
  if (!/^00[0-9a-f]{14}$/.test(clean)) {
    throw new Error(`Expected 16-char hex V1 keyset ID starting with '00', got: ${keysetId}`);
  }
  return Number(BigInt("0x" + clean) % KEYSET_INT_MOD);
}

/** NUT-13 V1 (BIP-32): m/129372'/0'/{keyset_id_int}'/{counter}'/{0|1}. */
export function deriveNut13V1(
  seed: Uint8Array,
  keysetId: string,
  counter: number
): DerivedOutputKeys {
  if (!Number.isInteger(counter) || counter < 0 || counter >= HARDENED) {
    throw new RangeError(`V1 counter must be an integer in [0, 2^31), got ${counter}`);
  }
  const ksInt = keysetIdToInt(keysetId);
  let node = bip32Master(seed);
  node = bip32DeriveChild(node, 129372 + HARDENED);
  node = bip32DeriveChild(node, 0 + HARDENED);
  node = bip32DeriveChild(node, ksInt + HARDENED);
  node = bip32DeriveChild(node, counter + HARDENED);

  const secretNode = bip32DeriveChild(node, 0);
  const rNode = bip32DeriveChild(node, 1);
  return {
    secret: bytesToHex(bigintToBytes32(secretNode.key)),
    r: rNode.key,
    rHex: bytesToHex(bigintToBytes32(rNode.key)),
  };
}

/** NUT-13 V2 (HMAC-SHA256): "Cashu_KDF_HMAC_SHA256" || keyset_id_bytes || u64_BE(counter) || type. */
export function deriveNut13V2(
  seed: Uint8Array,
  keysetId: string,
  counter: number
): DerivedOutputKeys {
  assertSeed64(seed);
  const clean = keysetId.toLowerCase();
  if (!/^01[0-9a-f]{64}$/.test(clean)) {
    throw new Error(`Expected 66-char hex V2 keyset ID, got: ${keysetId}`);
  }
  if (!Number.isSafeInteger(counter) || counter < 0) {
    throw new RangeError(`V2 counter must be a safe uint, got ${counter}`);
  }

  const idBytes = hexToBytes(clean);
  const offset = NUT13_V2_DST.length + idBytes.length;
  const msg = new Uint8Array(offset + 8 + 1);
  msg.set(NUT13_V2_DST, 0);
  msg.set(idBytes, NUT13_V2_DST.length);
  const view = new DataView(msg.buffer);
  view.setBigUint64(offset, BigInt(counter), false);

  msg[msg.length - 1] = 0x00;
  const secretBytes = hmacSha256(seed, msg);

  msg[msg.length - 1] = 0x01;
  const rRaw = bytesToBigint(hmacSha256(seed, msg));
  const r = rRaw >= SECP_N ? rRaw - SECP_N : rRaw;
  if (r === 0n) {
    throw new Error(`Zero blinding factor derived at counter ${counter}`);
  }
  return {
    secret: bytesToHex(secretBytes),
    r,
    rHex: bytesToHex(bigintToBytes32(r)),
  };
}

/** Dispatch NUT-13 derivation by keyset ID version byte (`00` -> BIP-32, `01` -> HMAC-SHA256). */
export function deriveSecretAndR(
  seed: Uint8Array,
  keysetId: string,
  counter: number
): DerivedOutputKeys {
  const clean = keysetId.toLowerCase();
  if (clean.startsWith("01")) {
    return deriveNut13V2(seed, clean, counter);
  }
  if (clean.startsWith("00")) {
    return deriveNut13V1(seed, clean, counter);
  }
  throw new Error(`Unsupported keyset ID version for NUT-13: ${keysetId}`);
}

/** NUT-13 P2PK key derivation: m/129373'/10'/0'/0'/{counter} (preview for Ch. 09). */
export function deriveP2pkKey(
  seed: Uint8Array,
  counter: number
): { privkeyHex: string; pubkeyHex: string } {
  if (!Number.isInteger(counter) || counter < 0 || counter >= HARDENED) {
    throw new RangeError(`P2PK counter must be an integer in [0, 2^31), got ${counter}`);
  }
  let node = bip32Master(seed);
  node = bip32DeriveChild(node, 129373 + HARDENED);
  node = bip32DeriveChild(node, 10 + HARDENED);
  node = bip32DeriveChild(node, 0 + HARDENED);
  node = bip32DeriveChild(node, 0 + HARDENED);
  node = bip32DeriveChild(node, counter);
  return {
    privkeyHex: bytesToHex(bigintToBytes32(node.key)),
    pubkeyHex: pointToCompressedHex(pointMul(node.key, SECP_G)),
  };
}

/** Monotonic per-keyset counter store. Reservations advance before I/O and never roll back. */
export class CounterStore {
  private readonly counters = new Map<string, number>();

  peek(keysetId: string): number {
    return this.counters.get(keysetId.toLowerCase()) ?? 0;
  }

  /** Atomically reserve `[start, start + count)` and advance the stored cursor. */
  reserve(keysetId: string, count: number): { start: number; count: number; next: number } {
    if (!Number.isInteger(count) || count < 0) {
      throw new RangeError(`count must be a non-negative integer, got ${count}`);
    }
    const id = keysetId.toLowerCase();
    const start = this.counters.get(id) ?? 0;
    const next = start + count;
    if (!Number.isSafeInteger(next)) {
      throw new RangeError("Counter overflow");
    }
    this.counters.set(id, next);
    return { start, count, next };
  }

  /** Monotonically advance the cursor after recovery; never rolls a higher cursor backward. */
  advanceTo(keysetId: string, nextCounter: number): number {
    if (!Number.isSafeInteger(nextCounter) || nextCounter < 0) {
      throw new RangeError(`Invalid nextCounter: ${nextCounter}`);
    }
    const id = keysetId.toLowerCase();
    const updated = Math.max(this.counters.get(id) ?? 0, nextCounter);
    this.counters.set(id, updated);
    return updated;
  }
}

export interface RestoreKeysetOptions {
  batchSize?: number;
  maxEmptyBatches?: number;
}

export interface RestoreKeysetResult {
  unspent: Proof[];
  pending: Proof[];
  spentCount: number;
  highestFound: number;
  nextCounter: number | null;
}

/**
 * NUT-13 + NUT-09 + NUT-07 recovery scan for one keyset (active or inactive):
 * - Scans in batches of `batchSize` (default 100) starting at counter 0.
 * - Stops after `maxEmptyBatches` (default 3) consecutive empty restore responses.
 * - Matches returned signatures by `B_` (never positional index) and unblinds with `sig.id`/`sig.amount`.
 * - Filters `SPENT` proofs via `POST /v1/checkstate` while preserving `highestFound` across spent outputs.
 */
export async function restoreKeyset(
  client: MintClient,
  keyChain: KeyChain,
  seed: Uint8Array,
  keysetId: string,
  opts: RestoreKeysetOptions = {}
): Promise<RestoreKeysetResult> {
  const batchSize = opts.batchSize ?? 100;
  const maxEmptyBatches = opts.maxEmptyBatches ?? 3;
  if (!Number.isInteger(batchSize) || batchSize <= 0) {
    throw new RangeError(`batchSize must be a positive integer, got ${batchSize}`);
  }
  if (!Number.isInteger(maxEmptyBatches) || maxEmptyBatches <= 0) {
    throw new RangeError(`maxEmptyBatches must be a positive integer, got ${maxEmptyBatches}`);
  }
  const normalizedId = keysetId.toLowerCase();
  const maxCounter = normalizedId.startsWith("00")
    ? HARDENED - 1
    : Number.MAX_SAFE_INTEGER;

  let counter = 0;
  let emptyBatches = 0;
  let highestFound = -1;
  const seenReturnedB = new Set<string>();
  const candidates: Array<{ proof: Proof; yHex: string }> = [];

  while (emptyBatches < maxEmptyBatches && counter <= maxCounter) {
    const count = Math.min(batchSize, maxCounter - counter + 1);
    const batchOutputs: Array<{ amount: number; id: string; B_: string }> = [];
    const byB = new Map<string, { secret: string; r: bigint; counter: number }>();

    for (let i = 0; i < count; i++) {
      const idx = counter + i;
      const derived = deriveSecretAndR(seed, normalizedId, idx);
      const bPoint = blindMessage(new TextEncoder().encode(derived.secret), derived.r);
      const bHex = pointToCompressedHex(bPoint);
      batchOutputs.push({ amount: 0, id: normalizedId, B_: bHex });
      byB.set(bHex, { secret: derived.secret, r: derived.r, counter: idx });
    }

    const resp = await client.postRestore(batchOutputs);
    if (resp.outputs.length !== resp.signatures.length) {
      throw new Error("Mint returned mismatched outputs/signatures lengths on /v1/restore");
    }

    if (resp.signatures.length === 0) {
      emptyBatches += 1;
      counter += count;
      continue;
    }

    emptyBatches = 0;
    for (let i = 0; i < resp.signatures.length; i++) {
      const outB = resp.outputs[i]!.B_.toLowerCase();
      const sig = resp.signatures[i]!;
      const local = byB.get(outB);
      if (!local) {
        throw new Error(`Mint returned unrecognized B_ on /v1/restore: ${outB}`);
      }
      if (seenReturnedB.has(outB)) {
        throw new Error(`Mint returned duplicate B_ on /v1/restore: ${outB}`);
      }
      seenReturnedB.add(outB);
      if (local.counter > highestFound) {
        highestFound = local.counter;
      }

      const sigKeyset = keyChain.resolveKeyset(sig.id);
      const mintPubkeyHex = sigKeyset.keys[String(sig.amount)];
      if (!mintPubkeyHex) {
        throw new Error(`Missing key for amount ${sig.amount} in keyset ${sig.id}`);
      }
      const mintPubkey = pointFromCompressedHex(mintPubkeyHex);
      const cBlinded = pointFromCompressedHex(sig.C_);
      if (sig.dleq) {
        const bPoint = pointFromCompressedHex(outB);
        if (!verifyDleq(bPoint, cBlinded, sig.dleq, mintPubkey)) {
          throw new Error(`Invalid DLEQ on restored signature at counter ${local.counter}`);
        }
      }

      const cPoint = unblindSignature(cBlinded, local.r, mintPubkey);
      const yHex = pointToCompressedHex(hashToCurve(new TextEncoder().encode(local.secret)));
      candidates.push({
        proof: {
          id: sig.id,
          amount: sig.amount,
          secret: local.secret,
          C: pointToCompressedHex(cPoint),
        },
        yHex,
      });
    }

    counter += count;
  }

  // Filter spent proofs via NUT-07 while keeping highestFound across all signed outputs.
  const unspent: Proof[] = [];
  const pending: Proof[] = [];
  let spentCount = 0;

  for (let i = 0; i < candidates.length; i += batchSize) {
    const chunk = candidates.slice(i, i + batchSize);
    const states = await client.checkState(chunk.map((c) => c.yHex));
    if (states.states.length !== chunk.length) {
      throw new Error("Mint /v1/checkstate response length mismatch");
    }
    for (let j = 0; j < chunk.length; j++) {
      const entry = states.states[j]!;
      if (entry.Y.toLowerCase() !== chunk[j]!.yHex) {
        throw new Error(`Mint /v1/checkstate Y mismatch at index ${j}`);
      }
      const st = entry.state;
      if (st === "UNSPENT") {
        unspent.push(chunk[j]!.proof);
      } else if (st === "PENDING") {
        pending.push(chunk[j]!.proof);
      } else if (st === "SPENT") {
        spentCount += 1;
      } else {
        throw new Error(`Mint /v1/checkstate returned unknown state: ${String(st)}`);
      }
    }
  }

  return {
    unspent,
    pending,
    spentCount,
    highestFound,
    nextCounter:
      highestFound < 0 ? 0 : highestFound < maxCounter ? highestFound + 1 : null,
  };
}
