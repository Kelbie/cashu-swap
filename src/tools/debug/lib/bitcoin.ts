// Bitcoin addresses (base58check and segwit), BOLT11 payee recovery and BOLT12 offer TLVs.

import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bech32, bech32m, createBase58check, hex } from "@scure/base";

export type Network = "mainnet" | "testnet" | "signet or testnet" | "regtest";

export type Address = { network: Network; type: string; program: string; encoding: string };

const base58check = createBase58check(sha256);
const legacy: Record<number, [Network, string]> = {
  0x00: ["mainnet", "P2PKH (legacy)"],
  0x05: ["mainnet", "P2SH"],
  0x6f: ["testnet", "P2PKH (legacy)"],
  0xc4: ["testnet", "P2SH"],
};
const hrps: Record<string, Network> = { bc: "mainnet", tb: "signet or testnet", bcrt: "regtest" };

/** Decodes and validates an address; throws with the reason it isn't one. */
export function decodeAddress(input: string): Address {
  const s = input.trim();
  const lower = s.toLowerCase();
  const hrp = Object.keys(hrps).find((h) => lower.startsWith(`${h}1`));
  if (hrp) {
    if (s !== lower && s !== s.toUpperCase()) throw new Error("Segwit addresses can't mix upper and lower case.");
    // bech32 for version 0, bech32m from version 1 (BIP-350); try both to say which was used.
    let decoded: { words: number[]; codec: "bech32" | "bech32m" };
    try {
      decoded = { words: bech32.decode(lower as `${string}1${string}`, 90).words, codec: "bech32" };
    } catch {
      try {
        decoded = { words: bech32m.decode(lower as `${string}1${string}`, 90).words, codec: "bech32m" };
      } catch {
        throw new Error("The checksum is wrong: a character is mistyped or missing.");
      }
    }
    const [version, ...rest] = decoded.words;
    if (version === undefined || version > 16) throw new Error("Invalid witness version.");
    const program = bech32.fromWords(rest);
    if (version === 0 && decoded.codec !== "bech32") throw new Error("Version 0 addresses must use bech32, not bech32m (BIP-350).");
    if (version > 0 && decoded.codec !== "bech32m") throw new Error(`Version ${version} addresses must use bech32m (BIP-350).`);
    if (program.length < 2 || program.length > 40) throw new Error(`A witness program can't be ${program.length} bytes.`);
    let type = `Segwit v${version}`;
    if (version === 0 && program.length === 20) type = "P2WPKH (native segwit)";
    else if (version === 0 && program.length === 32) type = "P2WSH (native segwit script)";
    else if (version === 0) throw new Error(`A version 0 program must be 20 or 32 bytes, not ${program.length}.`);
    else if (version === 1 && program.length === 32) type = "P2TR (taproot)";
    return { network: hrps[hrp]!, type, program: hex.encode(program), encoding: decoded.codec };
  }
  let bytes: Uint8Array;
  try {
    bytes = base58check.decode(s);
  } catch {
    throw new Error(/^[13mn2]/.test(s) ? "The checksum is wrong: a character is mistyped or missing." : "Not a Bitcoin address.");
  }
  const kind = legacy[bytes[0]!];
  if (!kind || bytes.length !== 21) throw new Error("Not a Bitcoin address (unknown version byte).");
  return { network: kind[0], type: kind[1], program: hex.encode(bytes.slice(1)), encoding: "base58check" };
}

export const looksLikeAddress = (s: string) => /^(bc1|tb1|bcrt1|[13mn2])[a-zA-HJ-NP-Z0-9]{20,90}$/i.test(s.trim());

/** 5-bit words to bytes, zero-padding the last byte as BOLT11 signs them. */
function wordsToBytes(words: number[]) {
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const w of words) {
    acc = (acc << 5) | w;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  if (bits > 0) out.push((acc << (8 - bits)) & 0xff);
  return new Uint8Array(out);
}

const charset = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

/** The payee's node id, recovered from a BOLT11 invoice's signature. */
export function recoverPayee(invoice: string) {
  const lower = invoice.toLowerCase();
  const sep = lower.lastIndexOf("1");
  const hrp = lower.slice(0, sep);
  const words = [...lower.slice(sep + 1, -6)].map((c) => charset.indexOf(c));
  const sigWords = words.slice(-104);
  const data = words.slice(0, -104);
  const sig = wordsToBytes(sigWords);
  const message = sha256(new Uint8Array([...new TextEncoder().encode(hrp), ...wordsToBytes(data)]));
  const recovered = secp256k1.Signature.fromBytes(sig.slice(0, 64), "compact")
    .addRecoveryBit(sig[64]!)
    .recoverPublicKey(message);
  return hex.encode(recovered.toBytes(true));
}

export type Offer = {
  chains?: string[];
  currency?: string;
  amount?: bigint;
  description?: string;
  issuer?: string;
  issuerId?: string;
  absoluteExpiry?: number;
  quantityMax?: bigint;
  hasPaths: boolean;
  unknown: number[];
};

/** BOLT12 offers are bech32 without a checksum and may be split with "+" and whitespace. */
export function decodeOffer(input: string): Offer {
  const s = input.replace(/\+\s*/g, "").trim().toLowerCase();
  if (!s.startsWith("lno1")) throw new Error("An offer starts with lno1.");
  const words = [...s.slice(4)].map((c) => {
    const w = charset.indexOf(c);
    if (w < 0) throw new Error(`"${c}" isn't a bech32 character.`);
    return w;
  });
  const bytes = wordsToBytes(words).slice(0, Math.floor((words.length * 5) / 8));
  const offer: Offer = { hasPaths: false, unknown: [] };
  const bigsize = (i: number): [bigint, number] => {
    const b = bytes[i]!;
    if (b < 0xfd) return [BigInt(b), 1];
    const n = b === 0xfd ? 2 : b === 0xfe ? 4 : 8;
    let v = 0n;
    for (let k = 1; k <= n; k++) v = (v << 8n) | BigInt(bytes[i + k]!);
    return [v, n + 1];
  };
  const tu64 = (b: Uint8Array) => b.reduce((v, x) => (v << 8n) | BigInt(x), 0n);
  const text = (b: Uint8Array) => new TextDecoder().decode(b);
  for (let i = 0; i < bytes.length; ) {
    const [type, a] = bigsize(i);
    const [length, b] = bigsize(i + a);
    const start = i + a + b;
    const end = start + Number(length);
    if (end > bytes.length) throw new Error(`TLV type ${type} runs past the end of the offer.`);
    const v = bytes.slice(start, end);
    switch (Number(type)) {
      case 2: offer.chains = Array.from({ length: v.length / 32 }, (_, k) => hex.encode(v.slice(k * 32, k * 32 + 32).reverse())); break;
      case 6: offer.currency = text(v); break;
      case 8: offer.amount = tu64(v); break;
      case 10: offer.description = text(v); break;
      case 14: offer.absoluteExpiry = Number(tu64(v)); break;
      case 16: offer.hasPaths = v.length > 0; break;
      case 4: case 12: break;
      case 18: offer.issuer = text(v); break;
      case 20: offer.quantityMax = tu64(v); break;
      case 22: offer.issuerId = hex.encode(v); break;
      default: offer.unknown.push(Number(type));
    }
    i = end;
  }
  return offer;
}

const genesis: Record<string, string> = {
  "000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f": "mainnet",
  "000000000933ea01ad0ee984209779baaec3ced90fa3f408719526f8d77f4943": "testnet3",
  "00000008819873e925422c1ff0f99f7cc9bbb232af63a077a480a3633bee1ef6": "signet",
  "0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206": "regtest",
};
export const chainName = (hash: string) => genesis[hash] ?? `unknown (${hash.slice(0, 12)}…)`;
