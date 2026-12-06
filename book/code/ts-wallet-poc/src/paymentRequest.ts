import { decodeCbor, encodeCbor, type CborValue } from "./cbor.js";
import type { Proof } from "./model.js";

export interface PaymentTransport {
  t: "nostr" | "post" | string;
  a: string;
  g?: string[][];
}

export interface SupportedMethod {
  mn: string;
  mf?: number;
}

export interface Nut10RequestOption {
  k: string;
  d: string;
  t?: string[][];
}

export interface PaymentRequest {
  i?: string;
  a?: number;
  u?: string;
  s?: boolean;
  m?: string[];
  mp?: boolean;
  sm?: SupportedMethod[];
  d?: string;
  t?: PaymentTransport[];
  nut10?: Nut10RequestOption;
}

export interface PaymentRequestPayload {
  id?: string;
  memo?: string;
  mint: string;
  unit: string;
  proofs: Proof[];
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(b64: string): Uint8Array {
  let std = b64.replace(/-/g, "+").replace(/_/g, "/");
  while (std.length % 4 !== 0) std += "=";
  const bin = atob(std);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function assertValidAmount(a: number, label = "amount"): void {
  if (!Number.isSafeInteger(a) || a < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer, got ${a}`);
  }
}

function validateDecodedRequest(req: PaymentRequest): PaymentRequest {
  if (req.a !== undefined) {
    assertValidAmount(req.a, "request amount `a`");
  }
  if (req.sm !== undefined) {
    for (const s of req.sm) {
      if (typeof s.mn !== "string" || s.mn.length === 0) {
        throw new Error("Supported method `mn` must be a non-empty string");
      }
      if (s.mf !== undefined) assertValidAmount(s.mf, "method fee `mf`");
    }
  }
  if ((req.a !== undefined || (req.sm && req.sm.length > 0)) && !req.u) {
    throw new Error("Payment request requires unit `u` whenever `a` or `sm` is set");
  }
  return req;
}

/** Encode a PaymentRequest as NUT-18 `creqA` (base64url CBOR). */
export function encodePaymentRequestCreqA(req: PaymentRequest): string {
  validateDecodedRequest(req);
  const obj: Record<string, CborValue> = {};
  if (req.i !== undefined) obj.i = req.i;
  if (req.a !== undefined) obj.a = req.a;
  if (req.u !== undefined) obj.u = req.u;
  if (req.s !== undefined) obj.s = req.s;
  if (req.m !== undefined) obj.m = req.m;
  if (req.mp !== undefined) obj.mp = req.mp;
  if (req.sm !== undefined) {
    obj.sm = req.sm.map((s): Record<string, CborValue> =>
      s.mf !== undefined ? { mn: s.mn, mf: s.mf } : { mn: s.mn }
    );
  }
  if (req.d !== undefined) obj.d = req.d;
  if (req.t !== undefined) {
    obj.t = req.t.map((tr): Record<string, CborValue> =>
      tr.g !== undefined ? { t: tr.t, a: tr.a, g: tr.g } : { t: tr.t, a: tr.a }
    );
  }
  if (req.nut10 !== undefined) {
    obj.nut10 =
      req.nut10.t !== undefined
        ? { k: req.nut10.k, d: req.nut10.d, t: req.nut10.t }
        : { k: req.nut10.k, d: req.nut10.d };
  }
  return "creqA" + toBase64Url(encodeCbor(obj));
}

/** Decode a NUT-18 `creqA` string into a validated PaymentRequest. */
export function decodePaymentRequestCreqA(encoded: string): PaymentRequest {
  if (!encoded.slice(0, 5).toLowerCase().startsWith("creqa")) {
    throw new Error("Expected creqA prefix");
  }
  const bytes = fromBase64Url(encoded.slice(5));
  const raw = decodeCbor(bytes);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("NUT-18 CBOR root must be a map");
  }
  const m = raw as Record<string, unknown>;
  if (m.a !== undefined && typeof m.a !== "number") {
    throw new Error("NUT-18 `a` must be a safe integer");
  }
  if (m.u !== undefined && typeof m.u !== "string") {
    throw new Error("NUT-18 `u` must be a string");
  }
  if (m.m !== undefined && (!Array.isArray(m.m) || !m.m.every((x) => typeof x === "string"))) {
    throw new Error("NUT-18 `m` must be an array of strings");
  }
  if (m.nut10 !== undefined) {
    if (typeof m.nut10 !== "object" || m.nut10 === null || Array.isArray(m.nut10)) {
      throw new Error("NUT-18 `nut10` must be an object");
    }
    const n10 = m.nut10 as Record<string, unknown>;
    if (typeof n10.k !== "string" || !n10.k || typeof n10.d !== "string" || !n10.d) {
      throw new Error("NUT-18 `nut10` requires non-empty string `k` and `d`");
    }
    if (n10.t !== undefined) {
      if (
        !Array.isArray(n10.t) ||
        !n10.t.every(
          (row) =>
            Array.isArray(row) && row.length > 0 && row.every((cell) => typeof cell === "string")
        )
      ) {
        throw new Error("NUT-18 `nut10.t` must be an array of string tuples");
      }
    }
  }
  return validateDecodedRequest(raw as unknown as PaymentRequest);
}

// --- NUT-26 Bech32m + TLV codec (zero third-party deps) ---

const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32M_CONST = 0x2bc830a3;

function bech32Polymod(values: readonly number[]): number {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((top >>> i) & 1) chk ^= GEN[i]!;
    }
  }
  return chk >>> 0;
}

function hrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >>> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}

function convertBits(
  data: readonly number[] | Uint8Array,
  fromBits: number,
  toBits: number,
  pad: boolean
): number[] {
  let acc = 0;
  let bits = 0;
  const maxv = (1 << toBits) - 1;
  const ret: number[] = [];
  for (const value of data) {
    acc = (acc << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      ret.push((acc >>> bits) & maxv);
    }
  }
  if (pad) {
    if (bits > 0) ret.push((acc << (toBits - bits)) & maxv);
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv) !== 0) {
    throw new Error("Invalid Bech32m bit padding");
  }
  return ret;
}

export function bech32mEncode(hrp: string, dataBytes: Uint8Array): string {
  const words = convertBits(dataBytes, 8, 5, true);
  const values = [...hrpExpand(hrp), ...words, 0, 0, 0, 0, 0, 0];
  const mod = bech32Polymod(values) ^ BECH32M_CONST;
  const checksum: number[] = [];
  for (let p = 0; p < 6; p++) checksum.push((mod >>> (5 * (5 - p))) & 31);
  let out = hrp + "1";
  for (const w of [...words, ...checksum]) out += BECH32_CHARSET[w]!;
  return out.toUpperCase();
}

export function bech32mDecode(str: string): { hrp: string; bytes: Uint8Array } {
  const hasLower = /[a-z]/.test(str);
  const hasUpper = /[A-Z]/.test(str);
  if (hasLower && hasUpper) throw new Error("Bech32m cannot mix case");
  const lower = str.toLowerCase();
  const sep = lower.lastIndexOf("1");
  if (sep < 1 || sep + 7 > lower.length) throw new Error("Invalid Bech32m format");
  const hrp = lower.slice(0, sep);
  const data: number[] = [];
  for (let i = sep + 1; i < lower.length; i++) {
    const idx = BECH32_CHARSET.indexOf(lower[i]!);
    if (idx === -1) throw new Error("Invalid Bech32m character");
    data.push(idx);
  }
  if (bech32Polymod([...hrpExpand(hrp), ...data]) !== BECH32M_CONST) {
    throw new Error("Invalid Bech32m checksum");
  }
  const bytes = new Uint8Array(convertBits(data.slice(0, -6), 5, 8, false));
  return { hrp, bytes };
}

function readTlvEntries(buf: Uint8Array): Array<{ tag: number; value: Uint8Array }> {
  const entries: Array<{ tag: number; value: Uint8Array }> = [];
  let off = 0;
  while (off < buf.length) {
    if (off + 3 > buf.length) throw new Error("Truncated NUT-26 TLV header");
    const tag = buf[off]!;
    const len = (buf[off + 1]! << 8) | buf[off + 2]!;
    off += 3;
    if (off + len > buf.length) throw new Error("Truncated NUT-26 TLV value");
    entries.push({ tag, value: buf.subarray(off, off + len) });
    off += len;
  }
  return entries;
}

function writeTlv(tag: number, value: Uint8Array): Uint8Array {
  if (value.length > 0xffff) throw new RangeError("TLV value exceeds 65535 bytes");
  const out = new Uint8Array(3 + value.length);
  out[0] = tag;
  out[1] = (value.length >>> 8) & 0xff;
  out[2] = value.length & 0xff;
  out.set(value, 3);
  return out;
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function decodeTagTuple(buf: Uint8Array): string[] {
  const dec = new TextDecoder();
  if (buf.length < 1) throw new Error("Empty NUT-26 tag tuple");
  let off = 0;
  const keyLen = buf[off++]!;
  if (off + keyLen > buf.length) throw new Error("Truncated tag key");
  const tuple = [dec.decode(buf.subarray(off, off + keyLen))];
  off += keyLen;
  while (off < buf.length) {
    const valLen = buf[off++]!;
    if (off + valLen > buf.length) throw new Error("Truncated tag value");
    tuple.push(dec.decode(buf.subarray(off, off + valLen)));
    off += valLen;
  }
  return tuple;
}

function encodeTagTuple(tuple: readonly string[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const item of tuple) {
    const b = enc.encode(item);
    if (b.length > 255) throw new RangeError("NUT-26 tag element exceeds 255 bytes");
    parts.push(new Uint8Array([b.length]), b);
  }
  return concatBytes(parts);
}

/** Encode a PaymentRequest as NUT-26 `CREQB1...` Bech32m TLV (HTTP POST, in-band, NUT-10, sm). */
export function encodePaymentRequestCreqB(req: PaymentRequest): string {
  validateDecodedRequest(req);
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  if (req.i !== undefined) chunks.push(writeTlv(0x01, enc.encode(req.i)));
  if (req.a !== undefined) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, BigInt(req.a), false);
    chunks.push(writeTlv(0x02, b));
  }
  if (req.u !== undefined) {
    chunks.push(
      writeTlv(0x03, req.u === "sat" ? new Uint8Array([0x00]) : enc.encode(req.u))
    );
  }
  if (req.s !== undefined) chunks.push(writeTlv(0x04, new Uint8Array([req.s ? 1 : 0])));
  if (req.m) {
    for (const m of req.m) chunks.push(writeTlv(0x05, enc.encode(m)));
  }
  if (req.d !== undefined) chunks.push(writeTlv(0x06, enc.encode(req.d)));
  if (req.t) {
    for (const tr of req.t) {
      if (tr.t !== "post") throw new Error("PoC creqB encoder supports HTTP POST transport");
      const sub = [writeTlv(0x01, new Uint8Array([1])), writeTlv(0x02, enc.encode(tr.a))];
      if (tr.g) for (const g of tr.g) sub.push(writeTlv(0x03, encodeTagTuple(g)));
      chunks.push(writeTlv(0x07, concatBytes(sub)));
    }
  }
  if (req.nut10) {
    const kindByte = req.nut10.k === "P2PK" ? 0 : req.nut10.k === "HTLC" ? 1 : -1;
    if (kindByte < 0) throw new Error(`Unsupported NUT-10 kind for creqB: ${req.nut10.k}`);
    const sub = [
      writeTlv(0x01, new Uint8Array([kindByte])),
      writeTlv(0x02, enc.encode(req.nut10.d)),
    ];
    if (req.nut10.t) for (const t of req.nut10.t) sub.push(writeTlv(0x03, encodeTagTuple(t)));
    chunks.push(writeTlv(0x08, concatBytes(sub)));
  }
  if (req.mp !== undefined) chunks.push(writeTlv(0x09, new Uint8Array([req.mp ? 1 : 0])));
  if (req.sm) {
    for (const s of req.sm) {
      const sub = [writeTlv(0x01, enc.encode(s.mn))];
      if (s.mf !== undefined) {
        const b = new Uint8Array(8);
        new DataView(b.buffer).setBigUint64(0, BigInt(s.mf), false);
        sub.push(writeTlv(0x02, b));
      }
      chunks.push(writeTlv(0x0a, concatBytes(sub)));
    }
  }
  return bech32mEncode("creqb", concatBytes(chunks));
}

function readU64Safe(buf: Uint8Array, label: string): number {
  if (buf.length !== 8) throw new Error(`${label} must be 8 bytes`);
  const val = new DataView(buf.buffer, buf.byteOffset, 8).getBigUint64(0, false);
  if (val > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(`${label} exceeds Number.MAX_SAFE_INTEGER`);
  }
  return Number(val);
}

/** Decode a NUT-26 `creqb1...` Bech32m TLV string, rejecting duplicate singular tags. */
export function decodePaymentRequestCreqB(encoded: string): PaymentRequest {
  const { hrp, bytes } = bech32mDecode(encoded);
  if (hrp !== "creqb") throw new Error(`Expected HRP 'creqb', got '${hrp}'`);
  const dec = new TextDecoder();
  const req: PaymentRequest = {};
  const seenSingular = new Set<number>();

  for (const { tag, value } of readTlvEntries(bytes)) {
    const isSingular =
      tag === 0x01 || tag === 0x02 || tag === 0x03 || tag === 0x04 ||
      tag === 0x06 || tag === 0x08 || tag === 0x09;
    if (isSingular) {
      if (seenSingular.has(tag)) {
        throw new Error(`Duplicate singular NUT-26 TLV tag 0x${tag.toString(16)}`);
      }
      seenSingular.add(tag);
    }
    if (tag === 0x01) req.i = dec.decode(value);
    else if (tag === 0x02) req.a = readU64Safe(value, "NUT-26 amount");
    else if (tag === 0x03) {
      req.u = value.length === 1 && value[0] === 0x00 ? "sat" : dec.decode(value);
    } else if (tag === 0x04) {
      req.s = value[0] === 1;
    } else if (tag === 0x05) {
      (req.m ??= []).push(dec.decode(value));
    } else if (tag === 0x06) {
      req.d = dec.decode(value);
    } else if (tag === 0x07) {
      let kind: number | undefined;
      let target: Uint8Array | undefined;
      const g: string[][] = [];
      for (const sub of readTlvEntries(value)) {
        if (sub.tag === 0x01) {
          if (kind !== undefined) throw new Error("Duplicate transport kind sub-TLV");
          kind = sub.value[0];
        } else if (sub.tag === 0x02) {
          if (target !== undefined) throw new Error("Duplicate transport target sub-TLV");
          target = sub.value;
        } else if (sub.tag === 0x03) {
          g.push(decodeTagTuple(sub.value));
        }
      }
      if (kind !== 1 || !target) {
        throw new Error("PoC creqB decoder supports HTTP POST transport (kind 1) only");
      }
      const tr: PaymentTransport =
        g.length > 0 ? { t: "post", a: dec.decode(target), g } : { t: "post", a: dec.decode(target) };
      (req.t ??= []).push(tr);
    } else if (tag === 0x08) {
      let k: string | undefined;
      let d: string | undefined;
      const t: string[][] = [];
      for (const sub of readTlvEntries(value)) {
        if (sub.tag === 0x01) {
          if (k !== undefined) throw new Error("Duplicate NUT-10 kind sub-TLV");
          k = sub.value[0] === 0 ? "P2PK" : sub.value[0] === 1 ? "HTLC" : String(sub.value[0]);
        } else if (sub.tag === 0x02) {
          if (d !== undefined) throw new Error("Duplicate NUT-10 data sub-TLV");
          d = dec.decode(sub.value);
        } else if (sub.tag === 0x03) {
          t.push(decodeTagTuple(sub.value));
        }
      }
      if (k === undefined || d === undefined) throw new Error("Incomplete NUT-10 sub-TLV");
      req.nut10 = t.length > 0 ? { k, d, t } : { k, d };
    } else if (tag === 0x09) {
      req.mp = value[0] === 1;
    } else if (tag === 0x0a) {
      let mn: string | undefined;
      let mf: number | undefined;
      for (const sub of readTlvEntries(value)) {
        if (sub.tag === 0x01) {
          if (mn !== undefined) throw new Error("Duplicate supported_method name sub-TLV");
          mn = dec.decode(sub.value);
        } else if (sub.tag === 0x02) {
          if (mf !== undefined) throw new Error("Duplicate supported_method fee sub-TLV");
          mf = readU64Safe(sub.value, "NUT-26 method fee");
        }
      }
      if (!mn) throw new Error("Incomplete supported_method sub-TLV");
      (req.sm ??= []).push(mf !== undefined ? { mn, mf } : { mn });
    }
    // Unknown tags are ignored per NUT-26 forward compatibility.
  }
  return validateDecodedRequest(req);
}

/** Dispatch `creqA` (NUT-18) vs `creqb1` (NUT-26) per NUT-26 dispatch rules. */
export function decodePaymentRequest(encoded: string): PaymentRequest {
  if (encoded.slice(0, 5).toLowerCase() === "creqa") {
    return decodePaymentRequestCreqA(encoded);
  }
  if (encoded.slice(0, 6).toLowerCase() === "creqb1") {
    return decodePaymentRequestCreqB(encoded);
  }
  throw new Error("Unsupported payment request prefix");
}

/** Validate a PaymentRequestPayload against NUT-18 strict mint list and net-of-fee rules. */
export function validatePaymentPayload(
  req: PaymentRequest,
  payload: PaymentRequestPayload,
  inputFee: number
): void {
  validateDecodedRequest(req);
  assertValidAmount(inputFee, "inputFee");
  if (req.u && payload.unit.toLowerCase() !== req.u.toLowerCase()) {
    throw new Error(`Unit mismatch: ${payload.unit} != ${req.u}`);
  }
  const isStrict = req.m !== undefined && req.mp !== true;
  if (isStrict && !req.m!.includes(payload.mint)) {
    throw new Error(`Mint ${payload.mint} is not in strict mint list`);
  }
  if (req.a !== undefined) {
    let gross = 0;
    for (const p of payload.proofs) {
      assertValidAmount(p.amount, "proof amount");
      gross += p.amount;
    }
    const net = gross - inputFee;
    if (net < req.a) {
      throw new Error(`Underfunded: net ${net} < requested ${req.a}`);
    }
  }
}

/** Build a NUT-17 JSON-RPC 2.0 `subscribe` message. */
export function buildSubscribeRpc(
  id: number,
  kind: "proof_state" | "bolt11_mint_quote" | "bolt11_melt_quote",
  subId: string,
  filters: readonly string[]
): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    method: "subscribe",
    params: { kind, subId, filters },
    id,
  });
}

/** Build a NUT-17 JSON-RPC 2.0 `unsubscribe` message. */
export function buildUnsubscribeRpc(id: number, subId: string): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    method: "unsubscribe",
    params: { subId },
    id,
  });
}
