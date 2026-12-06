import type { KeyChain } from "./keyset.js";
import type { Proof, Token } from "./model.js";

export type CborValue =
  | number
  | bigint
  | boolean
  | null
  | string
  | Uint8Array
  | CborValue[]
  | { [key: string]: CborValue };

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error(`Invalid hex string: ${hex}`);
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function writeHead(out: number[], major: number, value: bigint): void {
  const mt = major << 5;
  if (value < 24n) {
    out.push(mt | Number(value));
  } else if (value < 0x100n) {
    out.push(mt | 24, Number(value));
  } else if (value < 0x10000n) {
    out.push(mt | 25, Number((value >> 8n) & 0xffn), Number(value & 0xffn));
  } else if (value < 0x100000000n) {
    out.push(
      mt | 26,
      Number((value >> 24n) & 0xffn),
      Number((value >> 16n) & 0xffn),
      Number((value >> 8n) & 0xffn),
      Number(value & 0xffn)
    );
  } else {
    out.push(mt | 27);
    for (let shift = 56n; shift >= 0n; shift -= 8n) {
      out.push(Number((value >> shift) & 0xffn));
    }
  }
}

function encodeInto(out: number[], val: CborValue): void {
  if (val === null) {
    out.push(0xf6);
  } else if (typeof val === "boolean") {
    out.push(val ? 0xf5 : 0xf4);
  } else if (typeof val === "number" || typeof val === "bigint") {
    const n = typeof val === "bigint" ? val : BigInt(val);
    if (n >= 0n) {
      writeHead(out, 0, n);
    } else {
      writeHead(out, 1, -1n - n);
    }
  } else if (val instanceof Uint8Array) {
    writeHead(out, 2, BigInt(val.length));
    for (const b of val) out.push(b);
  } else if (typeof val === "string") {
    const bytes = textEncoder.encode(val);
    writeHead(out, 3, BigInt(bytes.length));
    for (const b of bytes) out.push(b);
  } else if (Array.isArray(val)) {
    writeHead(out, 4, BigInt(val.length));
    for (const item of val) encodeInto(out, item);
  } else {
    const entries = Object.entries(val);
    writeHead(out, 5, BigInt(entries.length));
    for (const [k, v] of entries) {
      encodeInto(out, k);
      encodeInto(out, v);
    }
  }
}

/** Minimal RFC 8949 CBOR encoder covering all Cashu TokenV4 types. */
export function encodeCbor(val: CborValue): Uint8Array {
  const out: number[] = [];
  encodeInto(out, val);
  return new Uint8Array(out);
}

/** Minimal RFC 8949 CBOR decoder supporting definite AND indefinite-length arrays/maps/strings. */
export function decodeCbor(bytes: Uint8Array): CborValue {
  let offset = 0;

  function readUint(ai: number): bigint {
    if (ai < 24) return BigInt(ai);
    if (ai === 24) {
      if (offset + 1 > bytes.length) throw new Error("CBOR truncated");
      return BigInt(bytes[offset++]!);
    }
    if (ai === 25) {
      if (offset + 2 > bytes.length) throw new Error("CBOR truncated");
      const v = (bytes[offset]! << 8) | bytes[offset + 1]!;
      offset += 2;
      return BigInt(v);
    }
    if (ai === 26) {
      if (offset + 4 > bytes.length) throw new Error("CBOR truncated");
      const v =
        ((bytes[offset]! << 24) >>> 0) +
        (bytes[offset + 1]! << 16) +
        (bytes[offset + 2]! << 8) +
        bytes[offset + 3]!;
      offset += 4;
      return BigInt(v);
    }
    if (ai === 27) {
      if (offset + 8 > bytes.length) throw new Error("CBOR truncated");
      let v = 0n;
      for (let i = 0; i < 8; i++) v = (v << 8n) | BigInt(bytes[offset++]!);
      return v;
    }
    throw new Error(`Unsupported CBOR additional info: ${ai}`);
  }

  function readValue(): CborValue {
    if (offset >= bytes.length) throw new Error("CBOR unexpected EOF");
    const initial = bytes[offset++]!;
    const major = initial >> 5;
    const ai = initial & 0x1f;

    if (major === 0) {
      const v = readUint(ai);
      return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v;
    }
    if (major === 1) {
      const v = -1n - readUint(ai);
      return v >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(v) : v;
    }
    if (major === 2) {
      if (ai === 31) {
        const chunks: Uint8Array[] = [];
        while (offset < bytes.length && bytes[offset] !== 0xff) {
          const chunk = readValue();
          if (!(chunk instanceof Uint8Array)) throw new Error("CBOR invalid bstr chunk");
          chunks.push(chunk);
        }
        if (bytes[offset++] !== 0xff) throw new Error("CBOR missing break");
        const total = chunks.reduce((n, c) => n + c.length, 0);
        const merged = new Uint8Array(total);
        let pos = 0;
        for (const c of chunks) {
          merged.set(c, pos);
          pos += c.length;
        }
        return merged;
      }
      const len = Number(readUint(ai));
      if (offset + len > bytes.length) throw new Error("CBOR truncated bstr");
      const slice = bytes.slice(offset, offset + len);
      offset += len;
      return slice;
    }
    if (major === 3) {
      if (ai === 31) {
        let out = "";
        while (offset < bytes.length && bytes[offset] !== 0xff) {
          const chunk = readValue();
          if (typeof chunk !== "string") throw new Error("CBOR invalid tstr chunk");
          out += chunk;
        }
        if (bytes[offset++] !== 0xff) throw new Error("CBOR missing break");
        return out;
      }
      const len = Number(readUint(ai));
      if (offset + len > bytes.length) throw new Error("CBOR truncated tstr");
      const str = textDecoder.decode(bytes.subarray(offset, offset + len));
      offset += len;
      return str;
    }
    if (major === 4) {
      const arr: CborValue[] = [];
      if (ai === 31) {
        while (offset < bytes.length && bytes[offset] !== 0xff) arr.push(readValue());
        if (bytes[offset++] !== 0xff) throw new Error("CBOR missing array break");
      } else {
        const len = Number(readUint(ai));
        for (let i = 0; i < len; i++) arr.push(readValue());
      }
      return arr;
    }
    if (major === 5) {
      const obj: { [k: string]: CborValue } = {};
      if (ai === 31) {
        while (offset < bytes.length && bytes[offset] !== 0xff) {
          const k = readValue();
          const v = readValue();
          if (typeof k !== "string") throw new Error("CBOR non-string map key");
          obj[k] = v;
        }
        if (bytes[offset++] !== 0xff) throw new Error("CBOR missing map break");
      } else {
        const len = Number(readUint(ai));
        for (let i = 0; i < len; i++) {
          const k = readValue();
          const v = readValue();
          if (typeof k !== "string") throw new Error("CBOR non-string map key");
          obj[k] = v;
        }
      }
      return obj;
    }
    if (major === 7) {
      if (ai === 20) return false;
      if (ai === 21) return true;
      if (ai === 22) return null;
    }
    throw new Error(`Unsupported CBOR major=${major} ai=${ai}`);
  }

  const val = readValue();
  if (offset !== bytes.length) throw new Error("CBOR trailing bytes");
  return val;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(str: string): Uint8Array {
  const b64 = str.replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4));
  const bin = atob(b64 + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface TokenV4Proof extends Proof {
  dleq?: { e: string; s: string; r: string };
  witness?: string;
}

export interface TokenV4 extends Omit<Token, "proofs"> {
  unit: string;
  proofs: TokenV4Proof[];
}

function validateKeysetIdBytes(bytes: Uint8Array): void {
  if (bytes.length === 8 && (bytes[0] === 0x00 || bytes[0] === 0x01)) return;
  if (bytes.length === 33 && bytes[0] === 0x01) return;
  throw new Error(
    `Invalid TokenV4 keyset ID (len=${bytes.length}, version=0x${(bytes[0] ?? 0).toString(16).padStart(2, "0")})`
  );
}

function tokenToCborObject(token: TokenV4, shortKeysetIds: boolean): CborValue {
  const groups = new Map<string, CborValue[]>();
  for (const p of token.proofs) {
    const idHex = shortKeysetIds && p.id.length === 66 ? p.id.slice(0, 16) : p.id;
    validateKeysetIdBytes(hexToBytes(idHex));
    let list = groups.get(idHex);
    if (!list) {
      list = [];
      groups.set(idHex, list);
    }
    const entry: { [k: string]: CborValue } = {
      a: p.amount,
      s: p.secret,
      c: hexToBytes(p.C),
    };
    if (p.dleq) {
      entry["d"] = {
        e: hexToBytes(p.dleq.e),
        s: hexToBytes(p.dleq.s),
        r: hexToBytes(p.dleq.r),
      };
    }
    if (p.witness !== undefined) {
      entry["w"] = p.witness;
    }
    list.push(entry);
  }

  const t = [...groups.entries()].map(([idHex, pList]) => ({
    i: hexToBytes(idHex),
    p: pList,
  }));

  const root: { [k: string]: CborValue } = {
    t,
    m: token.mint.replace(/\/+$/, ""),
    u: token.unit,
  };
  if (token.memo !== undefined) {
    root["d"] = token.memo;
  }
  return root;
}

function cborObjectToToken(raw: CborValue, keyChain?: KeyChain): TokenV4 {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw instanceof Uint8Array) {
    throw new Error("TokenV4 CBOR root must be a map");
  }
  const m = raw["m"];
  const u = raw["u"];
  const t = raw["t"];
  const d = raw["d"];
  if (typeof m !== "string" || typeof u !== "string" || !Array.isArray(t)) {
    throw new Error("TokenV4 missing required fields m, u, or t");
  }
  const proofs: TokenV4Proof[] = [];
  for (const group of t) {
    if (!group || typeof group !== "object" || Array.isArray(group) || group instanceof Uint8Array) {
      throw new Error("TokenV4 group must be a map");
    }
    const iBytes = group["i"];
    const pArr = group["p"];
    if (!(iBytes instanceof Uint8Array) || !Array.isArray(pArr)) {
      throw new Error("TokenV4 group missing i (bytes) or p (array)");
    }
    validateKeysetIdBytes(iBytes);
    let keysetId = bytesToHex(iBytes);
    if (keyChain && keysetId.length === 16 && keysetId.startsWith("01")) {
      keysetId = keyChain.resolveKeyset(keysetId).id;
    }
    for (const pRaw of pArr) {
      if (!pRaw || typeof pRaw !== "object" || Array.isArray(pRaw) || pRaw instanceof Uint8Array) {
        throw new Error("TokenV4 proof must be a map");
      }
      const a = pRaw["a"];
      const s = pRaw["s"];
      const c = pRaw["c"];
      if (typeof a !== "number" || !Number.isSafeInteger(a) || a <= 0) {
        throw new Error("TokenV4 proof amount must be a positive safe integer");
      }
      if (typeof s !== "string" || !(c instanceof Uint8Array) || c.length !== 33) {
        throw new Error("TokenV4 proof requires string s and 33-byte c");
      }
      const proof: TokenV4Proof = {
        amount: a,
        id: keysetId,
        secret: s,
        C: bytesToHex(c),
      };
      const dleqRaw = pRaw["d"];
      if (dleqRaw !== undefined && dleqRaw !== null) {
        if (
          typeof dleqRaw !== "object" ||
          Array.isArray(dleqRaw) ||
          dleqRaw instanceof Uint8Array ||
          !(dleqRaw["e"] instanceof Uint8Array) ||
          !(dleqRaw["s"] instanceof Uint8Array) ||
          !(dleqRaw["r"] instanceof Uint8Array)
        ) {
          throw new Error("TokenV4 proof has malformed DLEQ map");
        }
        proof.dleq = {
          e: bytesToHex(dleqRaw["e"]),
          s: bytesToHex(dleqRaw["s"]),
          r: bytesToHex(dleqRaw["r"]),
        };
      }
      if (typeof pRaw["w"] === "string") {
        proof.witness = pRaw["w"];
      }
      proofs.push(proof);
    }
  }
  const out: TokenV4 = {
    mint: m.replace(/\/+$/, ""),
    unit: u,
    proofs,
  };
  if (typeof d === "string") {
    out.memo = d;
  }
  return out;
}

/** Encode a TokenV4 as a `cashuB` string (base64url CBOR, unpadded). */
export function encodeTokenV4(token: TokenV4, shortKeysetIds = true): string {
  const cbor = encodeCbor(tokenToCborObject(token, shortKeysetIds));
  return "cashuB" + base64UrlEncode(cbor);
}

/** Decode a `cashuB` (or `cashu:cashuB`) token, resolving short keyset IDs if `keyChain` is given. */
export function decodeTokenV4(encoded: string, keyChain?: KeyChain): TokenV4 {
  const stripped = encoded.startsWith("cashu:") ? encoded.slice("cashu:".length) : encoded;
  if (!stripped.startsWith("cashuB")) {
    throw new Error("Expected cashuB token prefix");
  }
  const cbor = base64UrlDecode(stripped.slice("cashuB".length));
  return cborObjectToToken(decodeCbor(cbor), keyChain);
}

/** Encode a TokenV4 in raw binary `crawB` format (for NFC / binary transports). */
export function encodeTokenBinary(token: TokenV4, shortKeysetIds = true): Uint8Array {
  const magic = textEncoder.encode("crawB");
  const cbor = encodeCbor(tokenToCborObject(token, shortKeysetIds));
  const out = new Uint8Array(magic.length + cbor.length);
  out.set(magic, 0);
  out.set(cbor, magic.length);
  return out;
}

/** Decode a raw binary `crawB` token. */
export function decodeTokenBinary(bytes: Uint8Array, keyChain?: KeyChain): TokenV4 {
  if (bytes.length < 6 || textDecoder.decode(bytes.subarray(0, 5)) !== "crawB") {
    throw new Error("Expected crawB binary token prefix");
  }
  return cborObjectToToken(decodeCbor(bytes.subarray(5)), keyChain);
}
