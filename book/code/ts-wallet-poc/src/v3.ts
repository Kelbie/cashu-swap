import { createHash } from 'node:crypto';

export function sha256(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(createHash('sha256').update(bytes).digest());
}

export function concatArrays(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) {
    total += c.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  return concatArrays(chunks);
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function decodeLowercaseHex(hex: string): Uint8Array {
  if (!/^[0-9a-f]*$/.test(hex) || hex.length % 2 !== 0) {
    throw new Error('v3 hex must be even-length lowercase hex');
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Minimal big-endian u64 encoding; 0 encodes as empty bytes. */
export function minimalBe(value: bigint): Uint8Array {
  if (value < 0n || value > 0xffffffffffffffffn) {
    throw new Error('integer out of u64 range');
  }
  if (value === 0n) {
    return new Uint8Array(0);
  }
  const bytes: number[] = [];
  let v = value;
  while (v > 0n) {
    bytes.push(Number(v & 0xffn));
    v >>= 8n;
  }
  bytes.reverse();
  return new Uint8Array(bytes);
}

function len32Frame(bytes: Uint8Array): Uint8Array {
  const header = new Uint8Array(4);
  const view = new DataView(header.buffer);
  view.setUint32(0, bytes.length, false);
  return concatBytes(header, bytes);
}

/**
 * Draft NUT-02 Keyset v3 ID: `02 || hex(SHA256(preimage))`.
 * Amounts are sorted numerically; `final_expiry` is NOT committed.
 */
export function deriveKeysetIdV3(
  keys: Record<string, string>,
  unit: string,
  inputFeePpk = 0n,
): string {
  if (!/^[a-z0-9_-]+$/.test(unit)) {
    throw new Error(`invalid v3 unit: ${unit}`);
  }
  const seenAmounts = new Set<bigint>();
  const entries = Object.entries(keys)
    .map(([amt, pk]) => {
      if (!/^(0|[1-9][0-9]*)$/.test(amt)) {
        throw new Error(`amount key must be canonical decimal: ${amt}`);
      }
      const val = BigInt(amt);
      if (seenAmounts.has(val)) {
        throw new Error(`duplicate denomination: ${amt}`);
      }
      seenAmounts.add(val);
      return [val, pk] as const;
    })
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const keyChunks: Uint8Array[] = [];
  for (const [amount, pkHex] of entries) {
    const pkBytes = decodeLowercaseHex(pkHex);
    if (pkBytes.length !== 96) {
      throw new Error(`v3 G2 pubkey must be 96 bytes, got ${pkBytes.length}`);
    }
    keyChunks.push(len32Frame(minimalBe(amount)), len32Frame(pkBytes));
  }

  const preimage = concatBytes(
    len32Frame(concatArrays(keyChunks)),
    len32Frame(new TextEncoder().encode(unit)),
    len32Frame(minimalBe(inputFeePpk)),
  );
  return `02${bytesToHex(sha256(preimage))}`;
}

/** Encode one draft NUT-00 TLV record: `type(1B) || len(2B BE) || value`. */
export function tlvRecord(tag: number, value: Uint8Array): Uint8Array {
  if (!Number.isInteger(tag) || tag < 0 || tag > 0xff || value.length > 0xffff) {
    throw new Error('invalid TLV tag or length');
  }
  const header = new Uint8Array([tag, (value.length >> 8) & 0xff, value.length & 0xff]);
  return concatBytes(header, value);
}

/** BIP-340 tagged hash: `SHA256(SHA256(tag) || SHA256(tag) || msg)`. */
export function taggedHash(tag: string, msg: Uint8Array): Uint8Array {
  const th = sha256(new TextEncoder().encode(tag));
  return sha256(concatBytes(th, th, msg));
}

export interface V3ProofInput {
  amount: bigint;
  keysetId: string;
  yHex: string;
  cHex: string;
}

export interface V3BlindedOutput {
  amount: bigint;
  keysetId: string;
  bBlindedHex: string;
}

function encodeKeysetIdBytes(id: string): Uint8Array {
  if (id.length === 0) {
    throw new Error('keyset id must not be empty');
  }
  if (/^[0-9a-fA-F]+$/.test(id) && id.length % 2 === 0) {
    return decodeLowercaseHex(id);
  }
  return new TextEncoder().encode(id);
}

function expectedPointLen(keysetId: string): number {
  return /^[0-9a-f]+$/.test(keysetId) &&
    keysetId.startsWith('02') &&
    (keysetId.length === 66 || keysetId.length === 16)
    ? 48
    : 33;
}

export function buildSwapTranscript(
  inputs: V3ProofInput[],
  outputs: V3BlindedOutput[],
): {
  transcript: Uint8Array;
  digest: Uint8Array;
  inputContainers: Uint8Array[];
} {
  if (inputs.length === 0 || outputs.length === 0) {
    throw new Error('transaction requires at least one input and one output');
  }
  const seenY = new Set<string>();
  const inputContainers = inputs.map((inp) => {
    if (seenY.has(inp.yHex)) {
      throw new Error('duplicate proof Y in transcript');
    }
    seenY.add(inp.yHex);
    const ksBytes = encodeKeysetIdBytes(inp.keysetId);
    const expected = expectedPointLen(inp.keysetId);
    const yBytes = decodeLowercaseHex(inp.yHex);
    const cBytes = decodeLowercaseHex(inp.cHex);
    if (yBytes.length !== expected || cBytes.length !== expected) {
      throw new Error(`expected ${expected}-byte Y and C for keyset ${inp.keysetId}`);
    }
    const body = concatBytes(
      tlvRecord(0x01, minimalBe(inp.amount)),
      tlvRecord(0x02, ksBytes),
      tlvRecord(0x03, yBytes),
      tlvRecord(0x04, cBytes),
    );
    return tlvRecord(0x11, body);
  });

  const seenB = new Set<string>();
  const outputContainers = outputs.map((out) => {
    if (seenB.has(out.bBlindedHex)) {
      throw new Error('duplicate blinded output in transcript');
    }
    seenB.add(out.bBlindedHex);
    const ksBytes = encodeKeysetIdBytes(out.keysetId);
    const expected = expectedPointLen(out.keysetId);
    const bBytes = decodeLowercaseHex(out.bBlindedHex);
    if (bBytes.length !== expected) {
      throw new Error(`expected ${expected}-byte B_ for keyset ${out.keysetId}`);
    }
    const bHash = sha256(bBytes);
    const body = concatBytes(
      tlvRecord(0x01, minimalBe(out.amount)),
      tlvRecord(0x02, ksBytes),
      tlvRecord(0x03, bHash),
    );
    return tlvRecord(0x21, body);
  });

  const transcript = concatArrays([...inputContainers, ...outputContainers]);
  return { transcript, digest: sha256(transcript), inputContainers };
}

export function computeInputDigest(
  txDigest: Uint8Array,
  inputContainer: Uint8Array,
): { inputId: Uint8Array; inputDigest: Uint8Array } {
  if (txDigest.length !== 32) {
    throw new Error(`txDigest must be 32 bytes, got ${txDigest.length}`);
  }
  const inputId = sha256(inputContainer);
  const inputDigest = taggedHash(
    'Cashu_TransactionInput',
    concatBytes(txDigest, inputId),
  );
  return { inputId, inputDigest };
}
