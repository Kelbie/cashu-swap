// The NUT-18 PaymentRequestPayload a payer POSTs or DMs to the receiver.

import { getSecretKind, pointFromHex, sumProofs } from "@cashu/cashu-ts";
import { normalizeMintUrl } from "@/lib/mint-url";
import type { Check, Inspector, Report } from "../inspect";
import { code, esc, mono, monoLink, tableHtml } from "../lib/html";
import { formatAmount } from "../lib/format";
import { decodePayload } from "../lib/request";

/** NUT-10 kind of a proof's secret, or "Plain" for a random secret. */
function secretKind(secret: string) {
  if (!secret.startsWith("[")) return "Plain";
  try {
    return getSecretKind(secret);
  } catch {
    return "Malformed NUT-10";
  }
}

function isValidPoint(hex: string) {
  if (!/^0[23][0-9a-f]{64}$/i.test(hex)) return false;
  try {
    pointFromHex(hex);
    return true;
  } catch {
    return false;
  }
}

export const paymentPayload: Inspector = {
  id: "payment-payload",
  name: "Payment payload",
  specs: ["NUT-18"],
  detect: (input) => /^\s*\{/.test(input) && input.includes('"proofs"'),
  inspect(input): Report {
    const payload = decodePayload(input.trim());
    const checks: Check[] = [];
    const total = sumProofs(payload.proofs).toBigInt();

    if (!payload.proofs.length) checks.push({ level: "fail", text: "The payload has no proofs.", spec: "NUT-18" });
    try {
      const normalized = normalizeMintUrl(payload.mint);
      if (normalized !== payload.mint)
        checks.push({ level: "warn", text: `Mint ${code(payload.mint)} isn't normalized (${code(normalized)}).`, spec: "NUT-18" });
    } catch {
      checks.push({ level: "fail", text: `${code(payload.mint)} isn't a valid HTTP(S) mint URL.`, spec: "NUT-18" });
    }
    const secrets = new Set(payload.proofs.map((p) => p.secret));
    if (secrets.size !== payload.proofs.length)
      checks.push({ level: "fail", text: "Two proofs share a secret, so only one of them can be spent.", spec: "NUT-00" });
    const badC = payload.proofs.filter((p) => !isValidPoint(p.C)).length;
    if (badC)
      checks.push({ level: "fail", text: `${badC} of ${payload.proofs.length} proofs have an invalid signature point <code>C</code>.`, spec: "NUT-00" });
    const withoutDleq = payload.proofs.filter((p) => !p.dleq).length;
    checks.push(
      withoutDleq
        ? { level: "warn", text: `${withoutDleq} of ${payload.proofs.length} proofs carry no DLEQ proof, so the receiver can't check them offline.`, spec: "NUT-12" }
        : { level: "info", text: "Every proof carries a DLEQ proof (shape present; cryptographic verification requires the mint's keyset).", spec: "NUT-12" },
    );
    if (!payload.id) checks.push({ level: "info", text: "No <code>id</code>, so it can't be matched to a request by payment id.", spec: "NUT-18" });
    checks.push({ level: "info", text: "Payloads contain live proof secrets, so this view isn't written to the URL hash." });
    const keysets = [...new Set(payload.proofs.map((p) => p.id))];

    return {
      kind: "Cashu payment payload",
      format: "NUT-18 · JSON",
      headline: formatAmount(total, payload.unit),
      subline: payload.memo ? esc(payload.memo) : undefined,
      checks,
      sections: [
        {
          title: "Payload",
          spec: "NUT-18",
          rows: [
            { label: "Payment id", key: "id", value: payload.id ? `${mono(payload.id)}` : `<span class="text-muted-foreground">None</span>` },
            { label: "Mint", key: "mint", value: `${monoLink(payload.mint)}` },
            { label: "Unit", key: "unit", value: code(payload.unit) },
            { label: "Memo", key: "memo", value: payload.memo ? esc(payload.memo) : `<span class="text-muted-foreground">None</span>` },
            { label: "Keysets", value: keysets.map((k) => code(k)).join(" ") || `<span class="text-muted-foreground">None</span>` },
          ],
        },
        {
          title: `Proofs (${payload.proofs.length})`,
          spec: "NUT-00",
          html: tableHtml(
            [{ label: "Amount", align: "right" }, { label: "Keyset", mono: true }, { label: "Secret" }, { label: "DLEQ" }, { label: "Witness" }],
            payload.proofs.map((p) => ({
              cells: [p.amount.toBigInt().toLocaleString("en"), esc(p.id), esc(secretKind(p.secret)), p.dleq ? "Yes" : "No", p.witness ? "Yes" : "No"],
            })),
          ),
        },
      ],
    };
  },
};
