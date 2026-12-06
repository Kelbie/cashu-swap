// A NUT-18 / NUT-26 payment request as this page reads it. Decoding and encoding go through
// cashu-ts; the suite's cashu-ts (5.0.0-rc.4, the version Swap's wallet pins) predates two NUT-18
// fields, the advisory mint list (`mp`) and the supported methods (`sm`), and the payment-payload
// decoder. Those are read from the wire here, and written back when a request is re-encoded, so
// the page shows and round-trips every field whichever version of the library sits under it.

import { Amount, PaymentRequest, type AmountLike, type PaymentRequestPayload, type Proof, type RawPaymentRequest } from "@cashu/cashu-ts";
import { bech32m } from "@scure/base";
import { base64UrlToBytes, decodeCbor, encodeCbor, isDict, parseJsonStrict, type CborValue } from "@/lib/token-codec";

export type SupportedMethod = { method: string; fee?: Amount };
export type RawRequest = RawPaymentRequest & { mp?: boolean; sm?: { mn: string; mf?: number | bigint }[] };

const TAG_MINT_PREFERRED = 0x09;
const TAG_SUPPORTED_METHOD = 0x0a;
const SUB_METHOD = 0x01;
const SUB_FEE = 0x02;

/** A wire flag: true/false, their 0/1 form, or null for absent (cdk writes unset fields so). */
function flag(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  throw new Error(`invalid payment request: ${field} must be a boolean (or 0/1)`);
}

function methods(sm: unknown): SupportedMethod[] | undefined {
  if (sm === undefined || sm === null) return undefined;
  if (!Array.isArray(sm)) throw new Error("invalid payment request: sm must be a list");
  const list = sm.map((m: unknown, i) => {
    if (!isDict(m) || typeof m.mn !== "string") throw new Error(`invalid payment request: malformed sm entry at index ${i}`);
    return { method: m.mn, fee: m.mf === undefined || m.mf === null ? undefined : Amount.from(m.mf as AmountLike) };
  });
  // An empty list restricts nothing, so it reads as absent.
  return list.length ? list : undefined;
}

/** TLV records: a one-byte tag, a two-byte length, the value. */
function* records(bytes: Uint8Array): Generator<{ tag: number; value: Uint8Array }> {
  for (let i = 0; i + 3 <= bytes.length; ) {
    const length = (bytes[i + 1]! << 8) | bytes[i + 2]!;
    yield { tag: bytes[i]!, value: bytes.subarray(i + 3, i + 3 + length) };
    i += 3 + length;
  }
}

function record(tag: number, value: Uint8Array): Uint8Array {
  const out = new Uint8Array(3 + value.length);
  out.set([tag, value.length >> 8, value.length & 0xff]);
  out.set(value, 3);
  return out;
}

const join = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

const creqbBytes = (encoded: string) => bech32m.fromWords(bech32m.decode(encoded.toLowerCase() as `${string}1${string}`, 100_000).words);

export class Request {
  readonly base: PaymentRequest;
  readonly mintsPreferred?: boolean;
  readonly supportedMethods?: SupportedMethod[];

  constructor(base: PaymentRequest, mintsPreferred?: boolean, supportedMethods?: SupportedMethod[]) {
    this.base = base;
    this.mintsPreferred = mintsPreferred;
    this.supportedMethods = supportedMethods;
  }

  get transport() {
    return this.base.transport;
  }
  get id() {
    return this.base.id;
  }
  get unit() {
    return this.base.unit;
  }
  get mints() {
    return this.base.mints;
  }
  get description() {
    return this.base.description;
  }
  get singleUse() {
    return this.base.singleUse;
  }
  get nut10() {
    return this.base.nut10;
  }
  get amount() {
    return this.base.amount;
  }

  toP2PKOptions() {
    return this.base.toP2PKOptions();
  }

  /** Undefined with no mint list (`mp` SHOULD be ignored); true when the list is strict (`mp`
   *  absent or false); false when it's advisory (`mp` true). */
  get isMintListStrict(): boolean | undefined {
    if (!this.mints?.length) return undefined;
    return this.mintsPreferred !== true;
  }

  private get extended() {
    return this.mintsPreferred !== undefined || !!this.supportedMethods?.length;
  }

  toRawRequest(): RawRequest {
    const raw: RawRequest = this.base.toRawRequest();
    if (this.mintsPreferred !== undefined) raw.mp = this.mintsPreferred;
    if (this.supportedMethods?.length) raw.sm = this.supportedMethods.map((m) => (m.fee !== undefined ? { mn: m.method, mf: m.fee.toBigInt() } : { mn: m.method }));
    return raw;
  }

  toEncodedCreqA(): string {
    const encoded = this.base.toEncodedCreqA();
    if (!this.extended) return encoded;
    // The library's own encoding, with the two fields it doesn't know added at the end.
    const map = decodeCbor(base64UrlToBytes(encoded.slice(5))).value as Record<string, CborValue>;
    const { mp, sm } = this.toRawRequest();
    if (mp !== undefined) map.mp = mp;
    if (sm) map.sm = sm.map((m) => (m.mf !== undefined ? { mn: m.mn, mf: m.mf } : { mn: m.mn }));
    const bytes = encodeCbor(map);
    let binary = "";
    for (const b of bytes) binary += String.fromCharCode(b);
    return `creqA${btoa(binary).replace(/\+/g, "-").replace(/\//g, "_")}`;
  }

  toEncodedCreqB(): string {
    const encoded = this.base.toEncodedCreqB();
    if (!this.extended) return encoded;
    const parts = [creqbBytes(encoded)];
    if (this.mintsPreferred !== undefined) parts.push(record(TAG_MINT_PREFERRED, Uint8Array.of(this.mintsPreferred ? 1 : 0)));
    for (const m of this.supportedMethods ?? []) {
      const sub = [record(SUB_METHOD, new TextEncoder().encode(m.method))];
      if (m.fee !== undefined) {
        const fee = new Uint8Array(8);
        new DataView(fee.buffer).setBigUint64(0, m.fee.toBigInt());
        sub.push(record(SUB_FEE, fee));
      }
      parts.push(record(TAG_SUPPORTED_METHOD, join(sub)));
    }
    return bech32m.encode("creqb", bech32m.toWords(join(parts)), 100_000).toUpperCase();
  }

  static fromRawRequest(raw: RawRequest): Request {
    if (!isDict(raw) && (typeof raw !== "object" || raw === null)) throw new Error("invalid payment request: request must be a map");
    return new Request(PaymentRequest.fromRawRequest(raw), flag(raw.mp, "mp"), methods(raw.sm));
  }

  static fromEncodedRequest(encoded: string): Request {
    const base = PaymentRequest.fromEncodedRequest(encoded);
    if (encoded.toLowerCase().startsWith("creqb")) {
      let mp: boolean | undefined;
      const sm: SupportedMethod[] = [];
      for (const { tag, value } of records(creqbBytes(encoded))) {
        if (tag === TAG_MINT_PREFERRED) {
          if (mp !== undefined) throw new Error("invalid pr: multiple mint_preferred fields");
          mp = value[0] === 1;
        } else if (tag === TAG_SUPPORTED_METHOD) {
          let method: string | undefined;
          let fee: bigint | undefined;
          for (const sub of records(value)) {
            if (sub.tag === SUB_METHOD) {
              if (method !== undefined) throw new Error("invalid pr: multiple supported_method method fields");
              method = new TextDecoder().decode(sub.value);
            } else if (sub.tag === SUB_FEE) {
              if (fee !== undefined) throw new Error("invalid pr: multiple supported_method fee fields");
              if (sub.value.length !== 8) throw new Error("invalid pr: supported_method fee is not a uint64");
              fee = new DataView(sub.value.buffer, sub.value.byteOffset, 8).getBigUint64(0);
            }
          }
          if (method === undefined) throw new Error("supported_method missing required method field");
          sm.push({ method, fee: fee === undefined ? undefined : Amount.from(fee) });
        }
      }
      return new Request(base, mp, sm.length ? sm : undefined);
    }
    const map = decodeCbor(base64UrlToBytes(encoded.slice(5))).value;
    if (!isDict(map)) return new Request(base);
    return new Request(base, flag(map.mp, "mp"), methods(map.sm));
  }
}

/** Parses the NUT-18 payload a payer sends: `{ id?, memo?, unit, mint, proofs }`. Proof amounts
 *  may be JSON numbers or canonical decimal strings; a null optional field reads as absent, and
 *  an incomplete DLEQ doesn't travel, as in the token decoders. */
export function decodePayload(json: string): PaymentRequestPayload {
  let raw: unknown;
  try {
    raw = parseJsonStrict(json);
  } catch {
    throw new Error("invalid payment payload: not valid JSON");
  }
  if (!isDict(raw)) throw new Error("invalid payment payload: expected a JSON object");
  const { id, memo, unit, mint, proofs } = raw;
  if (typeof mint !== "string" || !mint) throw new Error("invalid payment payload: missing mint");
  if (typeof unit !== "string" || !unit) throw new Error("invalid payment payload: missing unit");
  if (id != null && typeof id !== "string") throw new Error("invalid payment payload: id must be a string");
  if (memo != null && typeof memo !== "string") throw new Error("invalid payment payload: memo must be a string");
  if (!Array.isArray(proofs) || proofs.length === 0) throw new Error("invalid payment payload: missing proofs");
  if (proofs.length > 10_000) throw new Error(`invalid payment payload: too many proofs: ${proofs.length}, maximum is 10000`);
  const normalized = proofs.map((p: unknown, i: number): Proof => {
    if (!isDict(p) || typeof p.id !== "string" || typeof p.secret !== "string" || typeof p.C !== "string")
      throw new Error(`invalid payment payload: malformed proof at index ${i}`);
    const { amount, dleq, ...rest } = p;
    if (typeof amount !== "number" && typeof amount !== "bigint" && typeof amount !== "string")
      throw new Error(`invalid payment payload: malformed proof amount at index ${i}`);
    const kept = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== null && v !== undefined));
    const complete = isDict(dleq) && dleq.r && dleq.s && dleq.e;
    return { ...(kept as Omit<Proof, "amount" | "dleq">), amount: Amount.from(amount), ...(complete ? { dleq: dleq as Proof["dleq"] } : {}) };
  });
  return { ...(id != null ? { id } : {}), ...(memo != null ? { memo } : {}), unit, mint, proofs: normalized };
}
