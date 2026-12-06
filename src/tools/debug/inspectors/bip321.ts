// BIP-321 bitcoin: URIs, which can carry an address and several other ways to pay at once.

import type { Check, Inspector, Report, Row } from "../inspect";
import { btcToSats, mono, none, short } from "../lib/format";
import { copyButton, esc } from "../lib/html";
import { inspectBolt11, inspectBolt12 } from "./lightning";
import { inspectAddress } from "./onchain";
import { inspectCashuRequest } from "./payment-request";

/** The parameters each method reads, with how to inspect its value. */
const methods: Record<string, { label: string; inspect: (value: string) => Report }> = {
  bc: { label: "On-chain", inspect: (v) => inspectAddress(v) },
  lightning: { label: "Lightning", inspect: inspectBolt11 },
  lno: { label: "Lightning offer", inspect: inspectBolt12 },
  creq: { label: "Cashu", inspect: (v) => inspectCashuRequest(v, true) },
};
const known = new Set(["amount", "label", "message", "bc", "lightning", "lno", "creq", "sp", "pj", "pjos", "pop"]);
const singletons = new Set(["amount", "label", "message"]);

function safeDecode(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    throw new Error("Malformed percent-encoding in the bitcoin: URI.");
  }
}

/** Splits the query by hand: URLSearchParams would turn a creqA's "+" into a space. */
function parse(uri: string) {
  const rest = uri.slice("bitcoin:".length);
  const q = rest.indexOf("?");
  const params = (q === -1 ? "" : rest.slice(q + 1))
    .split("&")
    .filter(Boolean)
    .map((p): [string, string] => {
      const eq = p.indexOf("=");
      const [k, v] = eq === -1 ? [p, ""] : [p.slice(0, eq), p.slice(eq + 1)];
      return [safeDecode(k).toLowerCase(), safeDecode(v)];
    });
  return { address: safeDecode(q === -1 ? rest : rest.slice(0, q)), params };
}

/** Pulls the amount out of a method's report for comparison: its headline in sats, if any. */
const headlineSats = (r: Report) => {
  const m = /^([\d,]+) sat\b/.exec(r.headline.replace(/<[^>]+>/g, ""));
  return m ? BigInt(m[1]!.replace(/,/g, "")) : undefined;
};

export function inspectBip321(input: string): Report {
  const uri = input.trim().replace(/\s+/g, "");
  if (!/^bitcoin:/i.test(uri)) throw new Error("A BIP-321 URI starts with bitcoin:");
  const { address, params } = parse(uri);
  const checks: Check[] = [];
  const get = (k: string) => params.find(([key]) => key === k)?.[1];
  const amount = get("amount");
  const sats = amount === undefined ? undefined : btcToSats(amount);
  if (amount !== undefined && sats === undefined)
    checks.push({ level: "fail", text: `<code>amount=${esc(amount)}</code> isn't a BTC decimal with at most 8 places.`, spec: "BIP-321" });

  const found: { label: string; report: Report }[] = [];
  const decoded = new Set<string>();
  if (address) {
    try {
      found.push({ label: "On-chain", report: inspectAddress(address, sats) });
      decoded.add("address");
    } catch (e) {
      checks.push({ level: "fail", text: `The address isn't valid: ${esc((e as Error).message)}`, spec: "BIP-321" });
    }
  }
  for (const [key, value] of params) {
    const method = methods[key];
    if (!method) continue;
    try {
      const report = method.inspect(value);
      found.push({ label: method.label, report });
      decoded.add(key);
      const methodSats = headlineSats(report);
      if (sats !== undefined && methodSats !== undefined && methodSats !== sats)
        checks.push({ level: "warn", text: `The ${method.label} amount (${methodSats.toLocaleString("en")} sat) differs from the URI's (${sats.toLocaleString("en")} sat).`, spec: "BIP-321" });
    } catch (e) {
      checks.push({ level: "fail", text: `<code>${esc(key)}</code> doesn't decode: ${esc((e as Error).message)}` });
    }
  }
  if (get("sp")) checks.push({ level: "info", text: "Offers a silent payment address (<code>sp</code>), which only some wallets can pay.", spec: "BIP-352" });
  if (get("pj")) checks.push({ level: "info", text: "Offers payjoin (<code>pj</code>) for the on-chain payment.", spec: "BIP-77" });

  if (!address && !found.length && !get("sp"))
    checks.push({ level: "fail", text: "There's no address and no other way to pay in this URI.", spec: "BIP-321" });
  else {
    const n = found.length + (get("sp") ? 1 : 0);
    checks.push({ level: "pass", text: n === 1 ? "One way to pay." : `Offers ${n} ways to pay; a wallet picks one it supports.`, spec: "BIP-321" });
  }
  const seen = new Set<string>();
  for (const [k] of params) {
    if (k.startsWith("req-") && !known.has(k.slice(4)))
      checks.push({ level: "fail", text: `<code>${esc(k)}</code> is required but unknown here: wallets MUST refuse the URI.`, spec: "BIP-321" });
    else if (!known.has(k) && !k.startsWith("req-")) checks.push({ level: "info", text: `Unknown parameter <code>${esc(k)}</code>, which wallets ignore.`, spec: "BIP-321" });
    if (seen.has(k)) {
      if (singletons.has(k)) checks.push({ level: "fail", text: `<code>${esc(k)}</code> MUST NOT appear more than once.`, spec: "BIP-321" });
      else if (k !== "lightning") checks.push({ level: "warn", text: `<code>${esc(k)}</code> appears twice.`, spec: "BIP-321" });
    }
    seen.add(k);
  }

  const rows: Row[] = [
    // Values a method below decodes in full are left to it, so nothing shows twice.
    ...(decoded.has("address") ? [] : [{ label: "Address", value: address ? mono(address) : none() }]),
    { label: "Amount", key: "amount", value: amount === undefined ? none() : `${esc(amount)} BTC${sats !== undefined ? ` <span class="text-muted-foreground">${sats.toLocaleString("en")} sat</span>` : ""}` },
    { label: "Label", key: "label", value: get("label") ? esc(get("label")) : none() },
    { label: "Message", key: "message", value: get("message") ? esc(get("message")) : none() },
    ...params
      .filter(([k]) => !["amount", "label", "message"].includes(k) && !decoded.has(k))
      .map(([k, v]) => ({ label: methods[k]?.label ?? k, key: k, value: `${mono(short(v, 18))}${v.length > 37 ? copyButton(v) : ""}` })),
  ];
  const ways = found.map((f) => f.label);
  return {
    kind: "Bitcoin payment link",
    // The whole link first, so any wallet can pick the method it supports; then each method alone.
    qr: [{ label: "Link", value: uri }, ...found.map((f) => ({ label: f.label, value: f.report.qr?.[0]?.value ?? "" })).filter((q) => q.value)],
    format: "BIP-321 · bitcoin: URI",
    headline: sats !== undefined ? `${sats.toLocaleString("en")} sat` : found.length === 1 ? found[0]!.report.headline : `${found.length} ways to pay`,
    subline: [get("label"), get("message")].filter(Boolean).map((s) => esc(s!)).join(" · ") || (ways.length ? esc(ways.join(", ")) : undefined),
    checks,
    sections: [{ title: "Link", spec: "BIP-321", rows }],
    methods: found,
  };
}

export const bip321: Inspector = {
  id: "bip321",
  name: "bitcoin: link",
  specs: ["BIP-321"],
  detect: (s) => /^\s*bitcoin:/i.test(s),
  inspect: inspectBip321,
};
