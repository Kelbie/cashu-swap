// Bare Bitcoin addresses: network, script type and checksum.

import type { Check, Inspector, Report } from "../inspect";
import { decodeAddress, looksLikeAddress } from "../lib/bitcoin";
import { mono } from "../lib/format";
import { esc } from "../lib/html";

export function inspectAddress(input: string, sats?: bigint): Report {
  const a = decodeAddress(input);
  const checks: Check[] = [{ level: "pass", text: `Valid ${a.encoding} checksum.`, spec: a.encoding === "base58check" ? undefined : "BIP-350" }];
  if (a.network !== "mainnet") checks.push({ level: "warn", text: `This is a ${a.network} address. Mainnet wallets refuse it, and mainnet coins can't reach it.` });
  if (a.type.startsWith("P2PKH")) checks.push({ level: "info", text: "A legacy address: spending from it costs more in fees than segwit or taproot." });
  if (a.type.startsWith("Segwit v") && !a.type.includes("P2TR"))
    checks.push({ level: "warn", text: `${esc(a.type)} isn't defined yet: coins sent to it may be spendable by anyone.`, spec: "BIP-350" });
  if (input.trim() === input.trim().toUpperCase() && a.encoding !== "base58check")
    checks.push({ level: "info", text: "Uppercase, which makes a smaller QR code. Wallets lowercase it before use.", spec: "BIP-173" });
  // BIP-321: an uppercase scheme and bech32 address make a smaller QR; base58 is case-sensitive.
  const address = a.encoding === "base58check" ? input.trim() : input.trim().toUpperCase();
  const qr = `${a.encoding === "base58check" ? "bitcoin" : "BITCOIN"}:${address}${sats === undefined ? "" : `?amount=${(Number(sats) / 1e8).toFixed(8).replace(/\.?0+$/, "")}`}`;
  const btc = sats === undefined ? undefined : `${(Number(sats) / 1e8).toLocaleString("en", { maximumFractionDigits: 8 })} BTC`;
  return {
    kind: "Bitcoin address",
    qr: [{ label: "On-chain address", value: qr }],
    format: `${esc(a.type.split(" ")[0]!)} · ${a.encoding}`,
    headline: btc ? `${btc} <span class="text-muted-foreground">${sats!.toLocaleString("en")} sat</span>` : esc(a.type),
    subline: btc ? esc(a.type) : esc(a.network),
    checks,
    sections: [
      {
        title: "Decoded address",
        spec: a.encoding === "base58check" ? undefined : a.encoding === "bech32" ? "BIP-173" : "BIP-350",
        rows: [
          { label: "Address", value: mono(input.trim()) },
          { label: "Network", value: esc(a.network) },
          { label: "Type", value: esc(a.type) },
          { label: "Encoding", value: esc(a.encoding) },
          { label: a.encoding === "base58check" ? "Hash" : "Witness program", value: mono(a.program) },
        ],
      },
    ],
  };
}

export const onchain: Inspector = {
  id: "onchain",
  name: "Bitcoin address",
  specs: ["BIP-173", "BIP-350"],
  detect: looksLikeAddress,
  inspect: (s) => inspectAddress(s.trim()),
};
