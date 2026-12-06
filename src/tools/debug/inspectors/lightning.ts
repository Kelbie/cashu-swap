// Lightning: BOLT11 invoices, BOLT12 offers, and Lightning addresses / LNURL-pay (LUD-06, LUD-16).

import { bech32 } from "@scure/base";
import { decode } from "light-bolt11-decoder";
import type { Check, Inspector, Report, Row } from "../inspect";
import { chainName, decodeOffer, recoverPayee } from "../lib/bitcoin";
import { date, formatMsat, mono, none, relative } from "../lib/format";
import { code, esc, loading, monoLink, note, rowsHtml, status, tableHtml } from "../lib/html";

const networks: Record<string, string> = { bc: "mainnet", tb: "testnet", tbs: "signet", bcrt: "regtest", sb: "simnet" };

const strip = (s: string) => s.trim().replace(/^lightning:/i, "");

/** A tagged field's value as one readable line: set feature bits by name, the network's prefix. */
function tagValue(s: { name: string; value?: unknown; letters?: string }) {
  if (s.name === "feature_bits" && s.value && typeof s.value === "object")
    return Object.entries(s.value as Record<string, unknown>)
      .filter(([, v]) => v === "required" || v === "supported")
      .map(([k, v]) => `${k} (${v})`)
      .join(", ") || "none set";
  if (s.name === "coin_network") return s.letters ?? "";
  if (s.name === "route_hint") return `${(s.value as unknown[]).length} hop(s)`;
  if (s.value && typeof s.value === "object") return JSON.stringify(s.value);
  return String(s.value ?? s.letters ?? "");
}

export function inspectBolt11(input: string): Report {
  const invoice = strip(input);
  const { sections, expiry } = decode(invoice);
  const list = sections as { name: string; value?: unknown; letters?: string }[];
  const get = (name: string) => list.find((s) => s.name === name);
  const getAll = (name: string) => list.filter((s) => s.name === name);
  const msat = get("amount")?.value as string | undefined;
  const created = get("timestamp")!.value as number;
  const expirySecs = typeof expiry === "number" && Number.isFinite(expiry) ? expiry : 3600;
  const defaultExpiry = expiry === undefined;
  const expiresAt = created + expirySecs;
  const description = get("description")?.value as string | undefined;
  const descriptionHash = get("description_hash")?.value as string | undefined;
  const network = networks[get("coin_network")?.letters ?? ""] ?? "unknown";
  const hints = (get("route_hint")?.value as unknown[] | undefined)?.length ?? 0;
  const checks: Check[] = [];

  const explicitPayee = get("payee")?.value as string | undefined;
  let payee = explicitPayee;
  let recovered: string | undefined;
  try {
    recovered = recoverPayee(invoice);
  } catch {
    checks.push({ level: "fail", text: "The signature doesn't recover a public key, so the invoice is corrupt.", spec: "BOLT-11" });
  }
  if (explicitPayee && recovered) {
    if (explicitPayee.toLowerCase() === recovered.toLowerCase()) {
      checks.push({ level: "pass", text: "The signature recovers and matches the explicit payee key (<code>n</code>).", spec: "BOLT-11" });
    } else {
      checks.push({ level: "fail", text: "The signature doesn't match the explicit payee key (<code>n</code>).", spec: "BOLT-11" });
    }
  } else if (recovered) {
    payee = recovered;
    checks.push({ level: "pass", text: "Payee node key recovered from the invoice signature.", spec: "BOLT-11" });
  }

  const now = Date.now() / 1000;
  if (expiresAt < now) checks.push({ level: "fail", text: `Expired ${relative(expiresAt)} (${date(expiresAt)}). It can't be paid.`, spec: "BOLT-11" });
  else if (expiresAt - now < 600) checks.push({ level: "warn", text: `Expires ${relative(expiresAt)}.`, spec: "BOLT-11" });
  else checks.push({ level: "pass", text: `Not expired; it lapses ${relative(expiresAt)}.`, spec: "BOLT-11" });
  if (!msat) checks.push({ level: "info", text: "No amount: the payer chooses how much to send.", spec: "BOLT-11" });
  else if (BigInt(msat) % 1000n) checks.push({ level: "info", text: "The amount has a fraction of a satoshi; on-chain fallbacks round it.", spec: "BOLT-11" });
  const pCount = getAll("payment_hash").length;
  if (pCount !== 1) checks.push({ level: "fail", text: `An invoice MUST have exactly one payment hash (<code>p</code>); found ${pCount}.`, spec: "BOLT-11" });
  const sCount = getAll("payment_secret").length;
  if (sCount === 0) checks.push({ level: "fail", text: "No payment secret (<code>s</code>): BOLT-11 requires one and modern nodes refuse to pay without it.", spec: "BOLT-11" });
  else if (sCount > 1) checks.push({ level: "fail", text: `An invoice MUST have at most one payment secret (<code>s</code>); found ${sCount}.`, spec: "BOLT-11" });
  const hasD = getAll("description").length > 0;
  const hasH = getAll("description_hash").length > 0;
  if (!hasD && !hasH) checks.push({ level: "fail", text: "Missing description: BOLT-11 requires either <code>d</code> or <code>h</code>.", spec: "BOLT-11" });
  else if (hasD && hasH) checks.push({ level: "fail", text: "Both <code>d</code> and <code>h</code> are set: BOLT-11 allows only one.", spec: "BOLT-11" });
  if (descriptionHash && !description)
    checks.push({ level: "info", text: "Commits to a description by hash (<code>h</code>), as LNURL-pay invoices do; the text itself isn't in the invoice.", spec: "BOLT-11" });
  if (network !== "mainnet") checks.push({ level: "warn", text: `This is a ${network} invoice: mainnet wallets can't pay it.` });
  if (hints) checks.push({ level: "info", text: `${hints} route hint${hints === 1 ? "" : "s"} to reach a private channel.`, spec: "BOLT-11" });

  const rows: Row[] = [
    { label: "Amount", value: msat ? formatMsat(BigInt(msat)) : none("Payer chooses") },
    { label: "Description", key: description ? "d" : "h", value: description ? esc(description) : descriptionHash ? `${none("Hash only")} ${mono(descriptionHash)}` : none() },
    { label: "Network", value: esc(network) },
    { label: "Created", value: `${date(created)} <span class="text-muted-foreground">(${relative(created)})</span>` },
    { label: "Expires", key: "x", value: `${date(expiresAt)} <span class="text-muted-foreground">(${relative(expiresAt)}${defaultExpiry ? ", default" : ""})</span>` },
    { label: "Payee", key: "n", value: payee ? mono(payee) : none("Unknown") },
    { label: "Payment hash", key: "p", value: mono(String(get("payment_hash")?.value ?? "")) },
    { label: "Final CLTV delta", key: "c", value: `${esc(String(get("min_final_cltv_expiry")?.value ?? 18))} blocks${get("min_final_cltv_expiry") ? "" : ` <span class="text-muted-foreground">(default)</span>`}` },
  ];
  return {
    kind: "Lightning invoice",
    qr: [{ label: "Lightning invoice", value: `lightning:${invoice}`.toUpperCase() }],
    format: "BOLT-11 · bech32",
    headline: msat ? formatMsat(BigInt(msat)) : "Any amount",
    subline: description ? esc(description) : undefined,
    checks,
    sections: [
      { title: "Invoice", spec: "BOLT-11", rows },
      {
        title: "Tagged fields",
        spec: "BOLT-11",
        detail: true,
        html: tableHtml(
          [{ label: "Field" }, { label: "Value", mono: true }],
          sections
            .filter((s) => !["paymentRequest", "checksum", "separator", "lightning_network"].includes(s.name))
            .map((s) => ({ cells: [esc(s.name), esc(tagValue(s as { name: string; value?: unknown; letters?: string }))] })),
        ),
      },
    ],
  };
}

function formatOfferFiat(amount: bigint, currency: string): string {
  try {
    const fmt = new Intl.NumberFormat("en", { style: "currency", currency });
    const digits = fmt.resolvedOptions().maximumFractionDigits ?? 2;
    return fmt.format(Number(amount) / 10 ** digits);
  } catch {
    return `${amount.toLocaleString("en")} ${esc(currency)}`;
  }
}

export function inspectBolt12(input: string): Report {
  const offer = decodeOffer(strip(input));
  const checks: Check[] = [];
  if (!offer.issuerId && !offer.hasPaths)
    checks.push({ level: "fail", text: "An offer needs an <code>offer_issuer_id</code> or blinded paths; this has neither.", spec: "BOLT-12" });
  if (offer.absoluteExpiry !== undefined && offer.absoluteExpiry < Date.now() / 1000)
    checks.push({ level: "fail", text: `Expired ${relative(offer.absoluteExpiry)}.`, spec: "BOLT-12" });
  if (offer.amount === undefined) {
    checks.push({ level: "info", text: "No amount: the payer chooses how much to send.", spec: "BOLT-12" });
    if (offer.currency) checks.push({ level: "fail", text: "<code>offer_currency</code> MUST NOT be set without <code>offer_amount</code>.", spec: "BOLT-12" });
  } else if (offer.amount <= 0n) {
    checks.push({ level: "fail", text: "<code>offer_amount</code> must be greater than 0.", spec: "BOLT-12" });
  }
  if (offer.currency) checks.push({ level: "info", text: `The amount is in ${esc(offer.currency)}, converted by the payer at payment time.`, spec: "BOLT-12" });
  if (offer.amount !== undefined && !offer.description)
    checks.push({ level: "fail", text: "An offer with an amount MUST have a description.", spec: "BOLT-12" });
  if (offer.chains !== undefined && offer.chains.length === 0)
    checks.push({ level: "fail", text: "<code>offer_chains</code> is present but empty.", spec: "BOLT-12" });
  const outOfRange = offer.unknown.filter((t) => t < 1 || (t > 79 && t < 1_000_000_000) || t > 1_999_999_999);
  if (outOfRange.length) checks.push({ level: "fail", text: `TLV types ${outOfRange.join(", ")} are outside the offer range: readers MUST reject the offer.`, spec: "BOLT-12" });
  const evenUnknown = offer.unknown.filter((t) => t % 2 === 0 && !outOfRange.includes(t));
  if (evenUnknown.length) checks.push({ level: "fail", text: `Unknown even TLV types ${evenUnknown.join(", ")}: readers MUST reject the offer.`, spec: "BOLT-12" });
  if (offer.hasPaths) checks.push({ level: "info", text: "Reached through blinded paths, which hide the recipient's node.", spec: "BOLT-12" });
  const amount = offer.amount === undefined ? undefined : offer.currency ? formatOfferFiat(offer.amount, offer.currency) : formatMsat(offer.amount);
  return {
    kind: "Lightning offer",
    qr: [{ label: "Lightning offer", value: `lightning:${strip(input).replace(/\+\s*/g, "")}`.toUpperCase() }],
    format: "BOLT-12 · bech32, no checksum",
    headline: amount ?? "Any amount",
    subline: offer.description ? esc(offer.description) : undefined,
    checks,
    sections: [
      {
        title: "Offer",
        spec: "BOLT-12",
        rows: [
          { label: "Amount", value: amount ?? none("Payer chooses") },
          { label: "Description", value: offer.description ? esc(offer.description) : none() },
          { label: "Issuer", value: offer.issuer ? esc(offer.issuer) : none() },
          { label: "Issuer id", value: offer.issuerId ? mono(offer.issuerId) : none() },
          { label: "Chains", value: (offer.chains ?? ["000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f"]).map(chainName).join(", ") },
          { label: "Expires", value: offer.absoluteExpiry !== undefined ? `${date(offer.absoluteExpiry)} <span class="text-muted-foreground">(${relative(offer.absoluteExpiry)})</span>` : none("Never") },
          { label: "Quantity", value: offer.quantityMax !== undefined ? `Up to ${offer.quantityMax === 0n ? "any number" : offer.quantityMax}` : none("One") },
          { label: "Blinded paths", value: offer.hasPaths ? "Yes" : "No" },
        ],
      },
    ],
  };
}

/** Where a Lightning address or LNURL points: the LNURL endpoint to GET. */
function lnurlEndpoint(input: string) {
  const s = strip(input);
  if (s.includes("@")) {
    const [user, domain] = s.split("@") as [string, string];
    const onion = domain.endsWith(".onion");
    return { url: `${onion ? "http" : "https"}://${domain}/.well-known/lnurlp/${user}`, address: s, user };
  }
  if (/^lnurl1/i.test(s)) {
    if (s !== s.toLowerCase() && s !== s.toUpperCase())
      throw new Error("This LNURL mixes upper and lower case, which bech32 doesn't allow.");
    const { words } = bech32.decode(s.toLowerCase() as `${string}1${string}`, 2000);
    return { url: new TextDecoder().decode(bech32.fromWords(words)) };
  }
  return { url: s.replace(/^lnurlp:\/\//i, "https://") };
}

function parseMsatField(v: unknown): bigint | undefined {
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  if (typeof v === "string" && /^\d+$/.test(v)) return BigInt(v);
  return undefined;
}

export function inspectLnurl(input: string): Report {
  const { url, address, user } = lnurlEndpoint(input);
  const parsed = new URL(url);
  const checks: Check[] = [];
  if (user && user !== user.toLowerCase())
    checks.push({ level: "warn", text: "The name has capitals; LUD-16 allows only <code>a-z0-9-_.+</code>.", spec: "LUD-16" });
  if (parsed.protocol !== "https:" && !parsed.hostname.endsWith(".onion"))
    checks.push({ level: "fail", text: "LNURL endpoints must be https (or an onion service).", spec: "LUD-01" });
  else checks.push({ level: "pass", text: `Asks ${code(parsed.host)} over ${parsed.protocol === "https:" ? "https" : "an onion service"}.`, spec: "LUD-01" });
  if (address && user === user!.toLowerCase())
    checks.push({ level: "pass", text: "A valid Lightning address (name@domain).", spec: "LUD-16" });
  return {
    kind: address ? "Lightning address" : "LNURL",
    qr: [address ? { label: "lightning: link", value: `lightning:${address}` } : { label: "LNURL", value: `lightning:${strip(input)}`.toUpperCase() }],
    format: address ? "LUD-16 · name@domain" : "LUD-01 · bech32",
    // On a narrow screen an address wraps after the "@", never inside the domain.
    headline: address ? `<span class="whitespace-nowrap">${esc(address.split("@")[0])}@</span><wbr><span class="whitespace-nowrap">${esc(address.split("@")[1])}</span>` : esc(parsed.host),
    subline: `Payments are requested from ${esc(parsed.host)}`,
    checks,
    sections: [
      {
        title: "Pay endpoint",
        spec: address ? "LUD-16" : "LUD-06",
        rows: [{ label: "Endpoint", value: `${monoLink(url)}` }],
        html: `<div class="live">${rowsHtml([{ label: "Lookup", value: loading(`Asking ${parsed.host}…`) }])}</div>`,
        async mount(el) {
          const out = el.querySelector<HTMLElement>(".live")!;
          if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
            out.innerHTML = rowsHtml([{ label: "Lookup", value: status("fail", "Refused to fetch a non-HTTP(S) endpoint.") }]);
            return;
          }
          try {
            const res = await fetch(url);
            const body = await res.json();
            if (body.status === "ERROR") throw new Error(String(body.reason ?? "The server returned an error"));
            if (body.tag !== "payRequest") throw new Error(`This is an LNURL ${String(body.tag ?? "of unknown kind")}, not a pay request`);
            let metadata: [string, string][] = [];
            try {
              const parsedMeta = JSON.parse(String(body.metadata ?? "[]"));
              if (Array.isArray(parsedMeta)) metadata = parsedMeta;
            } catch {
              metadata = [];
            }
            const text = metadata.find(([k]) => k === "text/plain")?.[1];
            const identifier = metadata.find(([k]) => k === "text/identifier" || k === "text/email")?.[1];
            const minMsat = parseMsatField(body.minSendable);
            const maxMsat = parseMsatField(body.maxSendable);
            const comments =
              body.commentAllowed === undefined || body.commentAllowed === 0
                ? none("Not allowed")
                : Number.isInteger(body.commentAllowed) && body.commentAllowed > 0
                  ? `Up to ${body.commentAllowed} characters`
                  : status("fail", "commentAllowed isn't a positive integer");
            const rows: Row[] = [
              {
                label: "Accepts",
                value: minMsat !== undefined && maxMsat !== undefined ? `${formatMsat(minMsat)} to ${formatMsat(maxMsat)}` : status("fail", "Invalid minSendable / maxSendable"),
              },
              { label: "Description", value: text ? esc(text) : none() },
              { label: "Comments", value: comments },
              { label: "Callback", value: typeof body.callback === "string" ? mono(body.callback) : status("fail", "Missing callback") },
              { label: "Zaps", value: body.allowsNostr ? `Yes ${typeof body.nostrPubkey === "string" ? mono(body.nostrPubkey) : ""}` : "No" },
            ];
            // The identifier only earns a row when it isn't the address already in the headline.
            if (identifier !== address) rows.splice(2, 0, { label: "Identifier", value: identifier ? esc(identifier) : none() });
            const problems: string[] = [];
            if (minMsat !== undefined && maxMsat !== undefined && minMsat > maxMsat)
              problems.push("minSendable is greater than maxSendable (LUD-06).");
            if (address && !identifier) problems.push("Metadata omits text/identifier or text/email (LUD-16).");
            if (address && identifier && identifier !== address) problems.push(`The metadata names ${code(identifier)}, not ${code(address)} (LUD-16).`);
            try {
              const cb = new URL(String(body.callback ?? ""));
              if (cb.protocol !== "https:" && !(cb.protocol === "http:" && cb.hostname.endsWith(".onion")))
                problems.push("The callback isn't https (or an onion service).");
            } catch {
              problems.push("The callback isn't a valid URL.");
            }
            out.innerHTML = rowsHtml(rows) + problems.map((p) => `<div class="mt-2">${status("fail", p)}</div>`).join("");
          } catch (e) {
            out.innerHTML = rowsHtml([
              { label: "Lookup", value: `${status("warn", "Couldn't reach it")}${note("It may be down, or not allow requests from a browser.")}${note(`Browser error: ${code((e as Error).message)}`)}` },
            ]);
          }
        },
      },
    ],
  };
}

export const bolt11: Inspector = {
  id: "bolt11",
  name: "Lightning invoice",
  specs: ["BOLT-11"],
  detect: (s) => /^\s*(lightning:)?ln(bc|tb|tbs|bcrt|sb)[0-9]*[munp]?1/i.test(s),
  inspect: inspectBolt11,
};

export const bolt12: Inspector = {
  id: "bolt12",
  name: "Lightning offer",
  specs: ["BOLT-12"],
  detect: (s) => /^\s*(lightning:)?lno1/i.test(s),
  inspect: inspectBolt12,
};

export const lnurl: Inspector = {
  id: "lnurl",
  name: "Lightning address",
  specs: ["LUD-16", "LUD-06"],
  detect: (s) => /^\s*(lightning:)?([a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}|lnurl1[02-9ac-hj-np-z]+|lnurlp:\/\/\S+)\s*$/i.test(s),
  inspect: inspectLnurl,
};
