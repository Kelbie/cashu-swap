// NIP-19 npub and nprofile decoding, for reading Nostr transport targets.

import { bech32, hex } from "@scure/base";

export type NostrProfile = { kind: "npub" | "nprofile"; pubkey: string; relays: string[] };

export function decodeNostr(value: string): NostrProfile {
  const { prefix, words } = bech32.decode(value as `${string}1${string}`, 5000);
  const bytes = bech32.fromWords(words);
  if (prefix === "npub") {
    if (bytes.length !== 32) throw new Error(`npub holds ${bytes.length} bytes, not 32`);
    return { kind: "npub", pubkey: hex.encode(bytes), relays: [] };
  }
  if (prefix !== "nprofile") throw new Error(`Expected an npub or nprofile, got ${prefix}`);
  let pubkey = "";
  const relays: string[] = [];
  for (let i = 0; i < bytes.length; ) {
    const type = bytes[i]!;
    const length = bytes[i + 1];
    if (length === undefined || i + 2 + length > bytes.length) throw new Error("nprofile is truncated");
    const value = bytes.slice(i + 2, i + 2 + length);
    if (type === 0) pubkey = hex.encode(value);
    if (type === 1) relays.push(new TextDecoder().decode(value));
    i += 2 + length;
  }
  if (pubkey.length !== 64) throw new Error("nprofile has no 32-byte pubkey");
  return { kind: "nprofile", pubkey, relays };
}
