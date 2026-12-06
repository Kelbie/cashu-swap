// Walks a NUT-26 creqB request into its TLV fields without interpreting them, so the debugger can
// show exactly what's on the wire, including tags cashu-ts ignores.

import { bech32m, hex } from "@scure/base";

export type TlvField = {
  tag: number;
  name: string;
  length: number;
  /** Human reading of the value; children carry it for nested fields. */
  value: string;
  hex: string;
  children?: TlvField[];
  known: boolean;
};

const top: Record<number, string> = {
  0x01: "id",
  0x02: "amount",
  0x03: "unit",
  0x04: "single_use",
  0x05: "mint",
  0x06: "description",
  0x07: "transport",
  0x08: "nut10",
  0x09: "mint_preferred",
  0x0a: "supported_method",
};
const transport: Record<number, string> = { 0x01: "kind", 0x02: "target", 0x03: "tag_tuple" };
const nut10: Record<number, string> = { 0x01: "kind", 0x02: "data", 0x03: "tag_tuple" };
const method: Record<number, string> = { 0x01: "method", 0x02: "fee" };
const nested: Record<string, Record<number, string>> = { transport, nut10, supported_method: method };

const text = (b: Uint8Array) => new TextDecoder("utf-8", { fatal: false }).decode(b);
const u64 = (b: Uint8Array) =>
  b.length === 8 ? new DataView(b.buffer, b.byteOffset).getBigUint64(0).toString() : `not 8 bytes (${b.length})`;
const flag = (b: Uint8Array) => (b.length === 1 && b[0]! <= 1 ? String(b[0] === 1) : `invalid (${hex.encode(b)})`);

/** [key, value, …] from a tag tuple: key length, key, then length-prefixed values. */
export function readTuple(b: Uint8Array): string[] {
  const out: string[] = [];
  for (let i = 0; i < b.length; ) {
    const length = b[i]!;
    if (i + 1 + length > b.length) throw new Error("tag tuple is truncated");
    out.push(text(b.slice(i + 1, i + 1 + length)));
    i += 1 + length;
  }
  return out;
}

function walk(bytes: Uint8Array, names: Record<number, string>): TlvField[] {
  const fields: TlvField[] = [];
  for (let i = 0; i < bytes.length; ) {
    if (i + 3 > bytes.length) throw new Error(`TLV is truncated at byte ${i}`);
    const tag = bytes[i]!;
    const length = (bytes[i + 1]! << 8) | bytes[i + 2]!;
    if (i + 3 + length > bytes.length)
      throw new Error(`Tag 0x${tag.toString(16).padStart(2, "0")} claims ${length} bytes past the end`);
    const value = bytes.slice(i + 3, i + 3 + length);
    const name = names[tag];
    fields.push({ tag, name: name ?? "unknown", length, value: "", hex: hex.encode(value), known: !!name, ...(name && nested[name] ? { children: walk(value, nested[name]!) } : {}) });
    i += 3 + length;
  }
  return fields;
}

function describe(fields: TlvField[], parent?: string) {
  const kind = fields.find((f) => f.name === "kind");
  for (const f of fields) {
    const b = hex.decode(f.hex);
    if (f.children) {
      describe(f.children, f.name);
      f.value = `${f.children.length} fields`;
    } else if (!f.known) f.value = `ignored: ${f.hex || "empty"}`;
    else if (f.name === "amount" || f.name === "fee") f.value = u64(b);
    else if (f.name === "single_use" || f.name === "mint_preferred") f.value = flag(b);
    else if (f.name === "unit") f.value = b.length === 1 && b[0] === 0 ? "sat (0x00)" : text(b);
    else if (f.name === "kind" && parent === "transport")
      f.value = ({ 0: "nostr", 1: "post" } as Record<number, string>)[b[0]!] ?? `unknown (${f.hex})`;
    else if (f.name === "kind" && parent === "nut10")
      f.value = ({ 0: "P2PK", 1: "HTLC" } as Record<number, string>)[b[0]!] ?? `unknown (${f.hex})`;
    else if (f.name === "target" && kind?.hex === "00") f.value = `x-only pubkey ${f.hex}`;
    else if (f.name === "tag_tuple") f.value = JSON.stringify(readTuple(b));
    else f.value = text(b);
  }
}

export function decodeTlv(encoded: string) {
  const { prefix, words } = bech32m.decode(encoded.toLowerCase() as `${string}1${string}`, 100_000);
  if (prefix !== "creqb") throw new Error(`Bech32m prefix is "${prefix}", not "creqb"`);
  const bytes = bech32m.fromWords(words);
  const fields = walk(bytes, top);
  describe(fields);
  return { bytes: bytes.length, fields };
}
