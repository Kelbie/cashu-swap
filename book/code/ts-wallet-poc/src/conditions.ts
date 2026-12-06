import { createHash, randomBytes } from "node:crypto";
import {
  SECP_G,
  SECP_N,
  SECP_P,
  bigintToBytes32,
  bytesToBigint,
  bytesToHex,
  hexToBytes,
  pointAdd,
  pointFromCompressedHex,
  pointMul,
  pointNeg,
} from "./dhke.js";
import type { BlindedMessage, Proof } from "./model.js";
import { modPow } from "./toyCurve.js";

function sha256(...parts: Uint8Array[]): Uint8Array {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
}

function taggedHash(tag: string, ...parts: Uint8Array[]): Uint8Array {
  const tagHash = sha256(new TextEncoder().encode(tag));
  return sha256(tagHash, tagHash, ...parts);
}

function mod(a: bigint, m: bigint): bigint {
  return ((a % m) + m) % m;
}

function liftX(xBytes: Uint8Array): { x: bigint; y: bigint } | null {
  if (xBytes.length !== 32) return null;
  const x = bytesToBigint(xBytes);
  if (x >= SECP_P) return null;
  const c = mod(x * x * x + 7n, SECP_P);
  const y = modPow(c, (SECP_P + 1n) / 4n, SECP_P);
  if (mod(y * y, SECP_P) !== c) return null;
  return { x, y: (y & 1n) === 0n ? y : SECP_P - y };
}

/** BIP-340 Schnorr sign over a 32-byte digest `msg32`, returning 64-byte hex signature. */
export function schnorrSignDigest(
  msg32: Uint8Array,
  privKeyHex: string,
  auxRand32: Uint8Array = randomBytes(32)
): string {
  if (msg32.length !== 32) throw new RangeError("msg32 must be 32 bytes");
  if (auxRand32.length !== 32) throw new RangeError("auxRand32 must be 32 bytes");
  const d0 = bytesToBigint(hexToBytes(privKeyHex));
  if (d0 <= 0n || d0 >= SECP_N) throw new RangeError("invalid private key");

  const P = pointMul(d0, SECP_G);
  const d = (P.y & 1n) === 0n ? d0 : SECP_N - d0;
  const px = bigintToBytes32(P.x);

  const auxHash = taggedHash("BIP0340/aux", auxRand32);
  const dBytes = bigintToBytes32(d);
  const t = new Uint8Array(32);
  for (let i = 0; i < 32; i++) t[i] = dBytes[i]! ^ auxHash[i]!;

  const rand = taggedHash("BIP0340/nonce", t, px, msg32);
  const k0 = bytesToBigint(rand) % SECP_N;
  if (k0 === 0n) throw new Error("zero BIP-340 nonce");

  const R = pointMul(k0, SECP_G);
  const k = (R.y & 1n) === 0n ? k0 : SECP_N - k0;
  const rx = bigintToBytes32(R.x);

  const e = bytesToBigint(taggedHash("BIP0340/challenge", rx, px, msg32)) % SECP_N;
  const s = mod(k + e * d, SECP_N);

  const sig = new Uint8Array(64);
  sig.set(rx, 0);
  sig.set(bigintToBytes32(s), 32);
  return bytesToHex(sig);
}

/** BIP-340 Schnorr verify over a 32-byte digest `msg32` against a compressed or x-only pubkey. */
export function schnorrVerifyDigest(
  msg32: Uint8Array,
  sigHex: string,
  pubkeyHex: string
): boolean {
  try {
    if (msg32.length !== 32) return false;
    const sigBytes = hexToBytes(sigHex);
    if (sigBytes.length !== 64) return false;
    const cleanPk = pubkeyHex.toLowerCase();
    const xHex = cleanPk.length === 66 ? cleanPk.slice(2) : cleanPk;
    if (xHex.length !== 64) return false;

    const P = liftX(hexToBytes(xHex));
    if (!P) return false;
    const rx = sigBytes.subarray(0, 32);
    const r = bytesToBigint(rx);
    const s = bytesToBigint(sigBytes.subarray(32, 64));
    if (r >= SECP_P || s >= SECP_N) return false;

    const e = bytesToBigint(taggedHash("BIP0340/challenge", rx, bigintToBytes32(P.x), msg32)) % SECP_N;
    const sG = pointMul(s, SECP_G);
    const R = e === 0n ? sG : pointAdd(sG, pointNeg(pointMul(e, P)));
    if (!R || (R.y & 1n) !== 0n || R.x !== r) return false;
    return true;
  } catch {
    return false;
  }
}

function normalizeCompressedPubkey(hex: string): string {
  const clean = hex.toLowerCase();
  if (!/^0[23][0-9a-f]{64}$/.test(clean)) {
    throw new Error(`Expected 33-byte compressed SEC1 pubkey, got: ${hex}`);
  }
  pointFromCompressedHex(clean);
  return clean;
}

function assertUniqueXOnly(keys: readonly string[], label: string): void {
  const seen = new Set<string>();
  for (const k of keys) {
    const x = k.slice(2);
    if (seen.has(x)) {
      throw new Error(`Duplicate x-only pubkey in ${label} pathway: ${k}`);
    }
    seen.add(x);
  }
}

export interface P2pkLockOptions {
  pubkeys: string[];
  nSigs?: number;
  locktime?: number;
  refundPubkeys?: string[];
  nSigsRefund?: number;
  sigflag?: "SIG_INPUTS" | "SIG_ALL";
  nonce?: string;
}

/** Build a NUT-10/NUT-11 P2PK well-known secret JSON string. */
export function createP2pkSecret(opts: P2pkLockOptions): string {
  if (opts.pubkeys.length === 0) {
    throw new Error("P2PK requires at least one pubkey");
  }
  const mainKeys = opts.pubkeys.map(normalizeCompressedPubkey);
  assertUniqueXOnly(mainKeys, "primary");
  const nSigs = opts.nSigs ?? 1;
  if (!Number.isInteger(nSigs) || nSigs < 1 || nSigs > mainKeys.length) {
    throw new RangeError(`nSigs must be in [1, ${mainKeys.length}], got ${nSigs}`);
  }

  const tags: string[][] = [];
  if (opts.locktime !== undefined) {
    if (!Number.isSafeInteger(opts.locktime) || opts.locktime < 0) {
      throw new RangeError("locktime must be a non-negative safe Unix timestamp");
    }
    tags.push(["locktime", String(opts.locktime)]);
  }
  if (mainKeys.length > 1) {
    tags.push(["pubkeys", ...mainKeys.slice(1)]);
  }
  if (nSigs > 1) {
    tags.push(["n_sigs", String(nSigs)]);
  }
  if (opts.refundPubkeys !== undefined) {
    if (opts.refundPubkeys.length === 0) {
      throw new Error("refundPubkeys cannot be empty (omit it for anyone-can-spend)");
    }
    if (opts.locktime === undefined) {
      throw new Error("refundPubkeys requires a locktime");
    }
    const refundKeys = opts.refundPubkeys.map(normalizeCompressedPubkey);
    assertUniqueXOnly(refundKeys, "refund");
    tags.push(["refund", ...refundKeys]);
    const nRef = opts.nSigsRefund ?? 1;
    if (!Number.isInteger(nRef) || nRef < 1 || nRef > refundKeys.length) {
      throw new RangeError(`nSigsRefund must be in [1, ${refundKeys.length}]`);
    }
    if (nRef > 1) {
      tags.push(["n_sigs_refund", String(nRef)]);
    }
  } else if (opts.nSigsRefund !== undefined) {
    throw new Error("nSigsRefund requires refundPubkeys");
  }
  if (
    opts.sigflag !== undefined &&
    opts.sigflag !== "SIG_INPUTS" &&
    opts.sigflag !== "SIG_ALL"
  ) {
    throw new Error(`Invalid sigflag: ${String(opts.sigflag)}`);
  }
  if (opts.sigflag === "SIG_ALL") {
    tags.push(["sigflag", "SIG_ALL"]);
  }

  if (opts.nonce !== undefined && opts.nonce.length === 0) {
    throw new Error("nonce cannot be empty");
  }
  const nonce = opts.nonce ?? bytesToHex(randomBytes(32));
  return JSON.stringify(["P2PK", { nonce, data: mainKeys[0]!, tags }]);
}

/** Hash a 32-byte hex preimage (decoded raw bytes) into a NUT-14 SHA-256 hashlock. */
export function createHtlcHash(preimageHex?: string): { preimage: string; hash: string } {
  const preimageBytes =
    preimageHex !== undefined ? hexToBytes(preimageHex) : randomBytes(32);
  if (preimageBytes.length !== 32) {
    throw new RangeError("HTLC preimage must be exactly 32 bytes (64 hex chars)");
  }
  return {
    preimage: bytesToHex(preimageBytes),
    hash: bytesToHex(sha256(preimageBytes)),
  };
}

export interface HtlcLockOptions {
  hashlock: string;
  pubkeys?: string[];
  nSigs?: number;
  locktime?: number;
  refundPubkeys?: string[];
  nSigsRefund?: number;
  sigflag?: "SIG_INPUTS" | "SIG_ALL";
  nonce?: string;
}

/** Build a NUT-10/NUT-14 HTLC well-known secret JSON string. */
export function createHtlcSecret(opts: HtlcLockOptions): string {
  const hashlock = opts.hashlock.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hashlock)) {
    throw new Error("HTLC hashlock must be 64 hex chars (32 bytes)");
  }
  const tags: string[][] = [];
  if (opts.locktime !== undefined) {
    if (!Number.isSafeInteger(opts.locktime) || opts.locktime < 0) {
      throw new RangeError("locktime must be a non-negative safe Unix timestamp");
    }
    tags.push(["locktime", String(opts.locktime)]);
  }
  if (opts.pubkeys !== undefined) {
    if (opts.pubkeys.length === 0) {
      throw new Error("pubkeys cannot be empty (omit it for keyless HTLC)");
    }
    const mainKeys = opts.pubkeys.map(normalizeCompressedPubkey);
    assertUniqueXOnly(mainKeys, "primary");
    tags.push(["pubkeys", ...mainKeys]);
    const nSigs = opts.nSigs ?? 1;
    if (!Number.isInteger(nSigs) || nSigs < 1 || nSigs > mainKeys.length) {
      throw new RangeError(`nSigs must be in [1, ${mainKeys.length}]`);
    }
    if (nSigs > 1) tags.push(["n_sigs", String(nSigs)]);
  } else if (opts.nSigs !== undefined) {
    throw new Error("nSigs requires pubkeys on HTLC");
  }
  if (opts.refundPubkeys !== undefined) {
    if (opts.refundPubkeys.length === 0) {
      throw new Error("refundPubkeys cannot be empty (omit it for anyone-can-spend)");
    }
    if (opts.locktime === undefined) {
      throw new Error("refundPubkeys requires a locktime");
    }
    const refundKeys = opts.refundPubkeys.map(normalizeCompressedPubkey);
    assertUniqueXOnly(refundKeys, "refund");
    tags.push(["refund", ...refundKeys]);
    const nRef = opts.nSigsRefund ?? 1;
    if (!Number.isInteger(nRef) || nRef < 1 || nRef > refundKeys.length) {
      throw new RangeError(`nSigsRefund must be in [1, ${refundKeys.length}]`);
    }
    if (nRef > 1) tags.push(["n_sigs_refund", String(nRef)]);
  } else if (opts.nSigsRefund !== undefined) {
    throw new Error("nSigsRefund requires refundPubkeys");
  }
  if (
    opts.sigflag !== undefined &&
    opts.sigflag !== "SIG_INPUTS" &&
    opts.sigflag !== "SIG_ALL"
  ) {
    throw new Error(`Invalid sigflag: ${String(opts.sigflag)}`);
  }
  if (opts.sigflag === "SIG_ALL") {
    tags.push(["sigflag", "SIG_ALL"]);
  }
  if (opts.nonce !== undefined && opts.nonce.length === 0) {
    throw new Error("nonce cannot be empty");
  }
  const nonce = opts.nonce ?? bytesToHex(randomBytes(32));
  return JSON.stringify(["HTLC", { nonce, data: hashlock, tags }]);
}

/** Build the NUT-11 `SIG_ALL` aggregate message string for swap or melt. */
export function buildSigAllMessage(
  inputs: readonly Proof[],
  outputs: readonly BlindedMessage[],
  quoteId?: string
): string {
  let msg = "";
  for (const inp of inputs) {
    msg += inp.secret + inp.C;
  }
  for (const out of outputs) {
    msg += String(out.amount) + out.B_;
  }
  if (quoteId !== undefined) {
    msg += quoteId;
  }
  return msg;
}

/** Sign one proof under `SIG_INPUTS` (`SHA256(UTF-8(proof.secret))`), preserving any preimage. */
export function signP2pkProof(proof: Proof, privKeysHex: readonly string[]): Proof {
  const digest = sha256(new TextEncoder().encode(proof.secret));
  const existing: { preimage?: string; signatures?: string[] } = proof.witness
    ? (JSON.parse(proof.witness) as { preimage?: string; signatures?: string[] })
    : {};
  const sigs = [...(existing.signatures ?? [])];
  for (const pk of privKeysHex) {
    sigs.push(schnorrSignDigest(digest, pk));
  }
  const nextWitness =
    existing.preimage !== undefined
      ? { preimage: existing.preimage, signatures: sigs }
      : { signatures: sigs };
  return { ...proof, witness: JSON.stringify(nextWitness) };
}

/** Sign a `SIG_ALL` swap or melt transaction, attaching the witness only to `inputs[0]`. */
export function signSigAllInputs(
  inputs: readonly Proof[],
  outputs: readonly BlindedMessage[],
  privKeysHex: readonly string[],
  quoteId?: string
): Proof[] {
  if (inputs.length === 0) {
    throw new Error("SIG_ALL requires at least one input");
  }
  const msg = buildSigAllMessage(inputs, outputs, quoteId);
  const digest = sha256(new TextEncoder().encode(msg));
  const first = inputs[0]!;
  type WitnessObj = { preimage?: string; signatures?: string[] };
  const existing: WitnessObj = first.witness
    ? (JSON.parse(first.witness) as WitnessObj)
    : {};
  const sigs = [...(existing.signatures ?? [])];
  for (const pk of privKeysHex) {
    sigs.push(schnorrSignDigest(digest, pk));
  }
  const nextWitness =
    existing.preimage !== undefined
      ? { preimage: existing.preimage, signatures: sigs }
      : { signatures: sigs };
  const signedFirst: Proof = {
    ...first,
    witness: JSON.stringify(nextWitness),
  };
  const rest = inputs.slice(1).map(({ witness: _w, ...p }) => p);
  return [signedFirst, ...rest];
}

/** Attach a 32-byte lowercase hex preimage to an HTLC proof witness, preserving existing signatures. */
export function attachHtlcPreimage(proof: Proof, preimageHex: string): Proof {
  const clean = preimageHex.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) {
    throw new RangeError("preimage must be 64 hex chars (32 bytes)");
  }
  const existing: { signatures?: string[] } = proof.witness
    ? (JSON.parse(proof.witness) as { signatures?: string[] })
    : {};
  const witness =
    existing.signatures && existing.signatures.length > 0
      ? { preimage: clean, signatures: existing.signatures }
      : { preimage: clean };
  return { ...proof, witness: JSON.stringify(witness) };
}
