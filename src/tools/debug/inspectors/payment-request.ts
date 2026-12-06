// NUT-18 (creqA, CBOR) and NUT-26 (creqB, bech32m) payment requests, bare or inside a BIP-321
// bitcoin: URI. Decoding goes through cashu-ts; the TLV view and the checks read the spec directly.

import { Mint, pointFromHex, type MintKeyset } from "@cashu/cashu-ts";
import { normalizeMintUrl } from "@/lib/mint-url";
import type { Check, Inspector, Report, Row, Section } from "../inspect";
import { dataListHtml } from "@/components/data-list";
import { code, copyButton, esc, json, loading, mono, monoLink, note, rowsHtml, smallButton, status, tableHtml, textareaHtml } from "../lib/html";
import { decodeNostr } from "../lib/nostr";
import { Request as PaymentRequest, type RawRequest as RawPaymentRequest } from "../lib/request";
import { date, formatAmount, none, short } from "../lib/format";
import { decodeTlv, type TlvField } from "../lib/tlv";

const isPubkey = (s: string) => {
  if (!/^0[23][0-9a-f]{64}$/i.test(s)) return false;
  try {
    pointFromHex(s);
    return true;
  } catch {
    return false;
  }
};


function checkMints(req: PaymentRequest, checks: Check[]) {
  const mints = req.mints ?? [];
  if (!mints.length) {
    checks.push({ level: "info", text: "No mint list (<code>m</code>): payment from any mint is accepted.", spec: "NUT-18" });
    if (req.mintsPreferred !== undefined)
      checks.push({ level: "warn", text: "<code>mp</code> is set without a mint list, so it SHOULD be ignored.", spec: "NUT-18" });
    return;
  }
  checks.push(
    req.isMintListStrict
      ? { level: "info", text: mints.length === 1 ? "Strict mint list: the sender MUST pay from this mint." : `Strict mint list: the sender MUST pay from one of these ${mints.length} mints.`, spec: "NUT-18" }
      : { level: "info", text: "Preferred mint list (<code>mp</code>): other mints are accepted, but the payer SHOULD use one of these.", spec: "NUT-18" },
  );
  const seen = new Set<string>();
  for (const m of mints) {
    let url: URL;
    try {
      url = new URL(m);
    } catch {
      checks.push({ level: "fail", text: `Mint ${code(m)} isn't a valid URL.` });
      continue;
    }
    const local = url.hostname.endsWith(".onion") || url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol === "http:" && !local) checks.push({ level: "warn", text: `Mint ${code(m)} uses plain http.` });
    else if (url.protocol !== "https:" && url.protocol !== "http:") {
      checks.push({ level: "fail", text: `Mint ${code(m)} isn't an http(s) URL.` });
      continue;
    }
    let normal: string;
    try {
      normal = normalizeMintUrl(m);
    } catch (e) {
      checks.push({ level: "fail", text: `Mint ${code(m)} isn't a valid mint URL (${esc((e as Error).message)}).`, spec: "NUT-18" });
      continue;
    }
    if (normal !== m)
      checks.push({ level: "warn", text: `Mint ${code(m)} isn't normalized (${code(normal)}); wallets that compare URLs as strings may not match it.` });
    if (seen.has(normal)) checks.push({ level: "warn", text: `Mint ${code(m)} is listed twice.` });
    seen.add(normal);
  }
}

function checkMethods(req: PaymentRequest, checks: Check[]) {
  const sm = req.supportedMethods ?? [];
  if (!sm.length) return;
  const names = sm.map((s) => s.method);
  if (names.some((n) => !n)) checks.push({ level: "fail", text: "A supported method has no name (<code>mn</code>).", spec: "NUT-18" });
  if (new Set(names).size !== names.length) checks.push({ level: "warn", text: "A supported method is listed twice.", spec: "NUT-18" });
  for (const n of names.filter((n) => n && !["bolt11", "bolt12", "onchain"].includes(n)))
    checks.push({ level: "info", text: `${code(n)} isn't a method the NUTs define (bolt11, bolt12, onchain).` });
  if (req.mints?.length && req.isMintListStrict)
    checks.push({ level: "info", text: "The mint list is strict, so per-method fees (<code>mf</code>) never apply: they only cover payments from mints outside <code>m</code>.", spec: "NUT-18" });
}

function transportSection(req: PaymentRequest, checks: Check[]): Section {
  const transports = req.transport ?? [];
  if (!transports.length) {
    checks.push({ level: "info", text: "No transport: the payment is expected in-band, for example in an HTTP <code>X-Cashu</code> header.", spec: "NUT-18" });
    return { title: "Transport", spec: "NUT-18", rows: [{ label: "Type", value: none("None, in-band") }] };
  }
  const blocks = transports.map((t, i) => {
    // Numbered only when there's more than one to tell apart.
    const name = transports.length > 1 ? `Transport ${i + 1}` : "Transport";
    const rows: Row[] = [{ label: "Type", key: "t", value: esc(t.type) }];
    const tags = t.tags ?? [];
    if (t.type === "nostr") {
      rows.push({ label: "Target", key: "a", value: `${mono(t.target)}` });
      try {
        const p = decodeNostr(t.target);
        rows.push({ label: "Pubkey", value: `${mono(p.pubkey)}` });
        rows.push({ label: "Relays", value: p.relays.length ? p.relays.map((r) => `<div>${mono(r)}</div>`).join("") : `<span class="text-muted-foreground">None</span>` });
        if (!p.relays.length)
          checks.push({ level: "warn", text: `${name}: the ${p.kind} names no relays, so the sender has to find the receiver's relays itself.` });
      } catch (e) {
        checks.push({ level: "fail", text: `${name}: the target isn't a valid npub or nprofile (${esc((e as Error).message)}).`, spec: "NUT-18" });
      }
      const nips = tags.filter((g) => g[0] === "n").flatMap((g) => g.slice(1));
      rows.push({ label: "NIPs", key: "n", value: nips.length ? nips.map((n) => code(n)).join(" ") : `<span class="text-muted-foreground">None</span>` });
      if (!nips.length)
        checks.push({ level: "fail", text: `${name}: a Nostr transport MUST list at least one NIP in an <code>n</code> tag.`, spec: "NUT-18" });
      else if (!nips.includes("17"))
        checks.push({ level: "warn", text: `${name}: lists NIP ${nips.map((n) => code(n)).join(", ")} but not 17, the only one NUT-18 defines a payload for.`, spec: "NUT-18" });
      else checks.push({ level: "pass", text: `${name}: Nostr with NIP-17 direct messages.`, spec: "NUT-18" });
    } else if (t.type === "post") {
      rows.push({ label: "Endpoint", key: "a", value: `${mono(t.target)}` });
      try {
        const url = new URL(t.target);
        checks.push(
          url.protocol === "https:"
            ? { level: "pass", text: `${name}: HTTP POST to ${code(url.host)}.`, spec: "NUT-18" }
            : { level: "warn", text: `${name}: the POST endpoint isn't https.` },
        );
      } catch {
        checks.push({ level: "fail", text: `${name}: the POST endpoint isn't a valid URL.`, spec: "NUT-18" });
      }
    } else {
      rows.push({ label: "Target", key: "a", value: `${mono(t.target)}` });
      checks.push({ level: "warn", text: `${name}: ${code(t.type)} isn't a transport type NUT-18 defines.`, spec: "NUT-18" });
    }
    const other = tags.filter((g) => g[0] !== "n");
    if (other.length) rows.push({ label: "Tags", key: "g", value: other.map((g) => code(JSON.stringify(g))).join("<br>") });
    // Several transports get a numbered title each; a single one is just its rows.
    if (transports.length === 1) return rowsHtml(rows);
    return `<div class="mt-4 first:mt-0"><div class="mb-1.5 font-semibold">${i + 1}. ${t.type === "post" ? "HTTP POST" : t.type === "nostr" ? "Nostr" : esc(t.type)}${i === 0 ? ` <span class="text-muted-foreground">preferred</span>` : ""}</div>${rowsHtml(rows)}</div>`;
  });
  return { title: transports.length === 1 ? "Transport" : `Transports (${transports.length})`, spec: "NUT-18", html: blocks.join("") };
}

function lockSection(req: PaymentRequest, checks: Check[]): Section | undefined {
  const lock = req.nut10;
  if (!lock) return;
  const rows: Row[] = [{ label: "Kind", key: "k", value: esc(lock.kind) }];
  if (lock.kind === "P2PK") {
    rows.push({ label: "Pubkey", key: "d", value: isPubkey(lock.data) ? `${mono(lock.data)}` : `${mono(lock.data)}<div class="mt-1">${status("fail", "Not a valid public key")}</div>` });
    checks.push(
      isPubkey(lock.data)
        ? { level: "pass", text: "P2PK lock: the data is a valid compressed public key.", spec: "NUT-11" }
        : { level: "fail", text: "P2PK lock: the data isn't a valid 33-byte compressed public key.", spec: "NUT-11" },
    );
  } else if (lock.kind === "HTLC") {
    rows.push({ label: "Hash", key: "d", value: `${mono(lock.data)}` });
    checks.push(
      /^[0-9a-f]{64}$/i.test(lock.data)
        ? { level: "pass", text: "HTLC lock: the data is a 32-byte hash.", spec: "NUT-14" }
        : { level: "fail", text: `HTLC lock: the data must be a SHA-256 hash as 64 hex characters, but it's ${code(short(lock.data))}.`, spec: "NUT-14" },
    );
  } else {
    rows.push({ label: "Data", key: "d", value: `${mono(lock.data)}` });
    checks.push({ level: "warn", text: `${code(lock.kind)} isn't a NUT-10 kind cashu-ts can build (P2PK, HTLC).`, spec: "NUT-10" });
  }
  const tags = lock.tags ?? [];
  const tag = (k: string) => tags.find((t) => t[0] === k)?.slice(1);
  const refundKeys = tag("refund") ?? [];
  for (const t of tags) {
    const [k, ...v] = t;
    // Keys are encoded data, so mono; every other tag value is a plain word or number.
    let value = v.map((x) => (k === "pubkeys" || k === "refund" ? `${mono(x)}` : esc(x))).join("<br>");
    if (k === "locktime" && v[0]) {
      const at = Number(v[0]);
      value = Number.isFinite(at) ? `${date(at)} <span class="text-muted-foreground">(${esc(v[0])})</span>` : `${esc(v[0])} <span class="text-fail">not a number</span>`;
      if (Number.isFinite(at)) {
        const passed = at * 1000 < Date.now();
        if (!refundKeys.length) {
          checks.push(
            passed
              ? { level: "fail", text: `Locktime passed on ${date(at)} with no <code>refund</code> keys: proofs are anyone-can-spend without a witness.`, spec: "NUT-11" }
              : { level: "warn", text: `No <code>refund</code> keys: after ${date(at)}, anyone can spend the proofs without a witness.`, spec: "NUT-11" },
          );
        } else if (passed) {
          checks.push({ level: "warn", text: `The locktime passed on ${date(at)}: the refund path is already open.`, spec: "NUT-11" });
        }
      }
    }
    if (k === "timeout" && v[0]) value = `${esc(v[0])} seconds`;
    for (const key of ["pubkeys", "refund"])
      if (k === key)
        for (const p of v.filter((p) => !isPubkey(p)))
          checks.push({ level: "fail", text: `${code(key)} holds ${code(short(p))}, which isn't a compressed public key.`, spec: "NUT-11" });
    const label = { locktime: "Locktime", refund: "Refund keys", pubkeys: "Extra keys", n_sigs: "Signatures", n_sigs_refund: "Refund signatures", sigflag: "Signature flag", timeout: "Timeout (custom)" }[k ?? ""] ?? `${(k ?? "").charAt(0).toUpperCase()}${(k ?? "").slice(1).replace(/_/g, " ")}`;
    rows.push({ label, key: k, value: value || `<span class="text-muted-foreground">empty</span>` });
  }
  const primaryKeys = [...(lock.kind === "P2PK" ? [lock.data] : []), ...(tag("pubkeys") ?? [])];
  if (new Set(primaryKeys.map((k) => k.toLowerCase())).size !== primaryKeys.length)
    checks.push({ level: "fail", text: "Duplicate public key in the primary signing pathway.", spec: "NUT-11" });
  if (new Set(refundKeys.map((k) => k.toLowerCase())).size !== refundKeys.length)
    checks.push({ level: "fail", text: "Duplicate public key in <code>refund</code>.", spec: "NUT-11" });

  const rawNSigs = tag("n_sigs")?.[0];
  if (rawNSigs !== undefined) {
    const nSigs = Number(rawNSigs);
    if (!Number.isInteger(nSigs) || nSigs < 1)
      checks.push({ level: "fail", text: `<code>n_sigs</code> must be a positive integer, got ${code(rawNSigs)}.`, spec: "NUT-11" });
    else if (primaryKeys.length && nSigs > primaryKeys.length)
      checks.push({ level: "fail", text: `<code>n_sigs</code> asks for ${nSigs} signatures but only ${primaryKeys.length} keys can sign.`, spec: "NUT-11" });
  }
  const rawNSigsRefund = tag("n_sigs_refund")?.[0];
  if (rawNSigsRefund !== undefined) {
    const nSigsRefund = Number(rawNSigsRefund);
    if (!Number.isInteger(nSigsRefund) || nSigsRefund < 1)
      checks.push({ level: "fail", text: `<code>n_sigs_refund</code> must be a positive integer, got ${code(rawNSigsRefund)}.`, spec: "NUT-11" });
    else if (refundKeys.length && nSigsRefund > refundKeys.length)
      checks.push({ level: "fail", text: `<code>n_sigs_refund</code> asks for ${nSigsRefund} signatures but only ${refundKeys.length} refund keys are listed.`, spec: "NUT-11" });
  }
  try {
    req.toP2PKOptions();
  } catch (e) {
    checks.push({ level: "fail", text: `cashu-ts can't build this lock: ${esc((e as Error).message)}`, spec: "NUT-10" });
  }
  return { title: "Locking condition", spec: lock.kind === "HTLC" ? "NUT-14" : lock.kind === "P2PK" ? "NUT-11" : "NUT-10", rows };
}

/** Minimum number of power-of-two proofs needed to represent `n`, and input-fee-adjusted total. */
function estimateInputFee(amount: bigint, ppk: number): bigint {
  if (ppk <= 0 || amount <= 0n) return 0n;
  const popcount = (v: bigint) => {
    let c = 0n;
    for (let x = v; x > 0n; x >>= 1n) if (x & 1n) c++;
    return c;
  };
  let total = amount;
  for (let i = 0; i < 4; i++) {
    const fee = (popcount(total) * BigInt(ppk) + 999n) / 1000n;
    if (amount + fee === total) return fee;
    total = amount + fee;
  }
  return total - amount;
}

function mintSection(req: PaymentRequest): Section | undefined {
  const mints = req.mints ?? [];
  if (!mints.length) return;
  const unit = req.unit ?? "sat";
  return {
    title: mints.length === 1 ? "Mint" : `Mints (${mints.length})`,
    spec: "NUT-06",
    // Each mint's URL, then what its live lookup finds, as more lines of the same list.
    html: mints
      .map((m, i) => {
        const url = rowsHtml([{ label: mints.length === 1 ? "URL" : `Mint ${i + 1}`, value: `${monoLink(m)}` }]);
        const live = `<div class="live" data-mint="${i}">${rowsHtml([{ label: "Lookup", value: loading("Checking…") }])}</div>`;
        return mints.length === 1 ? url + live : `<div class="mt-4 first:mt-0">${url}${live}</div>`;
      })
      .join(""),
    async mount(el) {
      await Promise.all(
        mints.map(async (url, i) => {
          const out = el.querySelector<HTMLElement>(`[data-mint="${i}"]`)!;
          try {
            const parsed = new URL(url);
            if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
              throw new Error("Refused to fetch a non-HTTP(S) mint URL");
            const mint = new Mint(url);
            const [info, { keysets }] = await Promise.all([mint.getInfo(), mint.getKeySets()]);
            const active = keysets.filter((k: MintKeyset) => k.active && k.unit === unit);
            const melt = (info.nuts["5"]?.methods ?? []).filter((m) => m.unit === unit).map((m) => m.method);
            const ppk = Math.max(0, ...active.map((k) => k.input_fee_ppk ?? 0));
            const rows: Row[] = [
              { label: "Name", value: `${esc(info.name || "Unnamed mint")} <span class="text-muted-foreground">${esc(info.version ?? "")}</span>` },
              {
                label: "Keysets",
                value: active.length
                  ? `${active.length} active ${esc(unit)} keyset${active.length === 1 ? "" : "s"} <span class="text-muted-foreground">(input fee ${ppk} ppk)</span>`
                  : `<span class="text-fail">No active ${esc(unit)} keyset</span>`,
              },
              { label: "Melts", value: melt.length ? `${esc(unit)} via ${melt.map(esc).join(", ")}` : `<span class="text-muted-foreground">Can't melt ${esc(unit)}</span>` },
            ];
            if (req.amount !== undefined && req.unit) {
              const base = req.amount.toBigInt();
              const inputFee = estimateInputFee(base, ppk);
              const send = base + inputFee;
              rows.push({
                label: "Payer sends",
                value: `${inputFee ? "≥ " : ""}${formatAmount(send, req.unit)} <span class="text-muted-foreground">(${inputFee ? `incl. ≥ ${formatAmount(inputFee, req.unit)} input fee` : "no input fees"})</span>`,
              });
            }
            const warnings: string[] = [];
            if (req.nut10?.kind === "P2PK" && !info.nuts["11"]?.supported)
              warnings.push("This mint doesn't advertise NUT-11 (P2PK): locked proofs may be treated as anyone-can-spend.");
            if (req.nut10?.kind === "HTLC" && !info.nuts["14"]?.supported)
              warnings.push("This mint doesn't advertise NUT-14 (HTLC).");
            if (req.supportedMethods?.length && melt.length) {
              const requested = req.supportedMethods.map((s) => s.method);
              if (!requested.some((m) => melt.includes(m)))
                warnings.push(`None of the requested melt methods (${requested.map((m) => code(m)).join(", ")}) are supported by this mint.`);
            }
            out.innerHTML = rowsHtml(rows) + warnings.map((w) => `<div class="mt-2">${status("fail", w)}</div>`).join("");
          } catch (e) {
            // Unreachable isn't invalid: the mint may be down or block browser requests.
            const reason = (e as Error).message.replace(/ at https?:\/\/\S+$/, "");
            out.innerHTML = rowsHtml([
              { label: "Lookup", value: `${status("warn", "Couldn't reach it")}${note("It may be down, or not allow requests from a browser.")}${note(`Browser error: ${code(reason)}`)}` },
            ]);
          }
        }),
      );
    },
  };
}

function tlvRows(fields: TlvField[], depth = 0): { cells: string[]; className?: string; indent?: number }[] {
  return fields.flatMap((f) => [
    {
      cells: [`0x${f.tag.toString(16).padStart(2, "0")}`, esc(f.name), String(f.length), esc(f.value)],
      className: f.known ? undefined : "text-warn",
      indent: depth,
    },
    ...(f.children ? tlvRows(f.children, depth + 1) : []),
  ]);
}

/** Both encodings. creqB can fail on its own: it stores Nostr targets as raw keys, so a target
 *  that isn't a valid npub or nprofile can't be carried over. */
function encodings(req: PaymentRequest): { a: string; b: string | Error } {
  let b: string | Error;
  try {
    b = req.toEncodedCreqB().toUpperCase();
  } catch (e) {
    b = e as Error;
  }
  return { a: req.toEncodedCreqA(), b };
}

/** Strips what differs between equivalent creqA strings: padding and the base64 alphabet. */
const canonicalA = (s: string) => s.replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

export const paymentRequest: Inspector = {
  id: "payment-request",
  name: "Payment request",
  specs: ["NUT-18", "NUT-26"],
  detect: (input) => /^\s*(cashu:)?creq[ab]/i.test(input),
  inspect: (input) => inspectCashuRequest(input.trim().replace(/\s+/g, "").replace(/^cashu:/i, "")),
};

/** `embedded`: the request came out of a bitcoin: link rather than being pasted on its own. */
export function inspectCashuRequest(encoded: string, embedded = false): Report {
    const checks: Check[] = [];
    const isB = /^creqb1/i.test(encoded);
    if (!isB && !/^creqa/i.test(encoded)) throw new Error("A payment request starts with creqA (NUT-18) or creqb1 (NUT-26).");
    if (isB && encoded !== encoded.toUpperCase() && encoded !== encoded.toLowerCase())
      throw new Error("This creqb mixes upper and lower case, which bech32m doesn't allow.");
    let normalized = encoded;
    if (!isB && !encoded.startsWith("creqA")) {
      normalized = `creqA${encoded.slice(5)}`;
      checks.push({ level: "fail", text: `The prefix is ${code(encoded.slice(0, 5))}; NUT-18 specifies exact lowercase <code>creqA</code> (cashu-ts, cdk and nutshell reject other cases).`, spec: "NUT-18" });
    }
    const req = PaymentRequest.fromEncodedRequest(normalized);
    const raw: RawPaymentRequest = req.toRawRequest();
    const { a: creqA, b: creqB } = encodings(req);
    if (creqB instanceof Error)
      checks.push({ level: "fail", text: `cashu-ts can't encode this as creqB: ${esc(creqB.message)}`, spec: "NUT-26" });
    const unit = req.unit;
    const amount = req.amount?.toBigInt();

    if ((amount !== undefined || req.supportedMethods?.length) && !unit)
      checks.push({ level: "fail", text: "<code>u</code> MUST be set when <code>a</code> or <code>sm</code> is set.", spec: "NUT-18" });
    if (amount === undefined) checks.push({ level: "info", text: "No amount: the payer chooses how much to send.", spec: "NUT-18" });
    else if (amount === 0n) checks.push({ level: "warn", text: "The amount is 0." });
    if (!req.id) checks.push({ level: "info", text: "No payment id (<code>i</code>), so the receiver can't match a payment to this request by id.", spec: "NUT-18" });
    if (req.singleUse) checks.push({ level: "info", text: "Single use (<code>s</code>): the receiver accepts one payment for it.", spec: "NUT-18" });
    checkMints(req, checks);
    checkMethods(req, checks);

    let tlv: ReturnType<typeof decodeTlv> | undefined;
    if (isB) {
      tlv = decodeTlv(encoded);
      const allTlv = tlv.fields.flatMap((f) => [f, ...(f.children ?? [])]);
      const unknown = allTlv.filter((f) => !f.known);
      if (unknown.length)
        checks.push({ level: "info", text: `${unknown.length} unknown TLV tag${unknown.length === 1 ? "" : "s"}, ignored as NUT-26 requires.`, spec: "NUT-26" });
      for (const f of tlv.fields) {
        if ((f.name === "single_use" || f.name === "mint_preferred") && f.value.startsWith("invalid"))
          checks.push({ level: "fail", text: `TLV ${code(f.name)} has ${code(f.value)}: NUT-26 allows only 0x00 or 0x01 (implementations disagree on other bytes).`, spec: "NUT-26" });
        if (f.tag === 0x02 && f.length !== 8)
          checks.push({ level: "fail", text: `TLV <code>amount</code> is ${f.length} bytes; NUT-26 requires an 8-byte uint64.`, spec: "NUT-26" });
      }
      if (encoded === encoded.toLowerCase())
        checks.push({ level: "info", text: "Lowercase: encoders SHOULD output uppercase, which makes a smaller QR code.", spec: "NUT-26" });
    } else if (/[+/]/.test(encoded.slice(5))) {
      checks.push({ level: "warn", text: "Uses base64 (<code>+</code> or <code>/</code>) where NUT-18 specifies base64url; cashu-ts reads both.", spec: "NUT-18" });
    }
    const same = isB ? encoded.toUpperCase() === creqB : canonicalA(normalized) === canonicalA(creqA);
    checks.push(
      same
        ? { level: "pass", text: "Round-trips: cashu-ts re-encodes it to the identical string.", spec: isB ? "NUT-26" : "NUT-18" }
        : { level: "info", text: "Decodes cleanly, but cashu-ts re-encodes it differently (field order or encoding choices). Both are valid." },
    );

    const sm = req.supportedMethods ?? [];
    const rows: Row[] = [
      { label: "Amount", key: "a", value: amount === undefined ? `<span class="text-muted-foreground">Payer chooses</span>` : formatAmount(amount, unit) },
      { label: "Unit", key: "u", value: unit ? esc(unit) : `<span class="text-muted-foreground">Not set</span>` },
      { label: "Payment id", key: "i", value: req.id ? `${mono(req.id)}` : `<span class="text-muted-foreground">None</span>` },
      { label: "Description", key: "d", value: req.description ? esc(req.description) : `<span class="text-muted-foreground">None</span>` },
      { label: "Single use", key: "s", value: req.singleUse ? "Yes" : "No" },
      {
        label: "Mint list",
        key: "m",
        value: req.mints?.length
          ? `${req.mints.length} mint${req.mints.length === 1 ? "" : "s"}, ${req.isMintListStrict ? "strict" : "preferred"}${req.mintsPreferred !== undefined ? ` <span class="text-muted-foreground">mp=${req.mintsPreferred}</span>` : ""}`
          : `<span class="text-muted-foreground">Any mint</span>`,
      },
    ];
    if (sm.length)
      rows.push({
        label: "Methods",
        key: "sm",
        value: sm.map((s) => `${code(s.method)} ${s.fee && s.fee.toBigInt() > 0n ? `+${formatAmount(s.fee.toBigInt(), unit)} fee` : `<span class="text-muted-foreground">no fee</span>`}`).join("<br>"),
      });

    const sections: (Section | undefined)[] = [
      { title: "Request", spec: "NUT-18", rows },
      mintSection(req),
      transportSection(req, checks),
      lockSection(req, checks),
      {
        title: "Encodings",
        detail: true,
        rows: [
          { label: embedded ? "In the link" : "Pasted", value: `${isB ? "creqB" : "creqA"}, ${encoded.length} characters` },
          { label: "creqA · NUT-18", value: `${creqA.length} characters ${copyButton(creqA)}` },
          { label: "creqB · NUT-26", value: typeof creqB === "string" ? `${creqB.length} characters ${copyButton(creqB)}` : `<span class="text-fail">Can't encode</span>` },
        ],
      },
      isB && tlv
        ? {
            title: "TLV fields",
            spec: "NUT-26",
            detail: true,
            html: `<p class="text-muted-foreground">${tlv.bytes} bytes after bech32m decoding.</p>${tableHtml(
              [{ label: "Tag", mono: true }, { label: "Field" }, { label: "Bytes", align: "right" }, { label: "Value", mono: true }],
              tlvRows(tlv.fields),
            )}`,
          }
        : undefined,
      {
        title: "Edit and re-encode",
        detail: true,
        html: `<p class="text-muted-foreground">The request as NUT-18 JSON. Change it to get new encodings.</p>
${textareaHtml(json(raw), "Payment request JSON")}
<div class="reencoded" aria-live="polite"></div>`,
        mount(el) {
          const area = el.querySelector("textarea")!;
          const out = el.querySelector<HTMLElement>(".reencoded")!;
          // Outputs appear once the JSON changes; until then Encodings already holds them.
          const update = () => {
            try {
              const { a, b } = encodings(PaymentRequest.fromRawRequest(JSON.parse(area.value)));
              const row = (label: string, s: string | Error) =>
                s instanceof Error
                  ? { label, value: status("fail", esc(s.message)) }
                  : { label, value: `${mono(s)}<div class="mt-2"><button type="button" class="${smallButton}" data-load="${esc(s)}">Inspect</button></div>`, copy: s };
              out.innerHTML = `<div class="mt-4">${dataListHtml([row("creqA · NUT-18", a), row("creqB · NUT-26", b)])}</div>`;
            } catch (e) {
              out.innerHTML = `<div class="mt-3">${status("fail", esc((e as Error).message))}</div>`;
            }
          };
          area.addEventListener("input", update);
        },
      },
    ];

    return {
      kind: "Cashu payment request",
      // The encoding that was pasted first, then the other one when it can be made. creqB is
      // uppercase already, so its QR uses alphanumeric mode.
      qr: [
        isB ? { label: "creqB · as pasted", value: encoded.toUpperCase() } : { label: "creqA · as pasted", value: encoded },
        isB ? { label: "creqA · re-encoded", value: creqA } : typeof creqB === "string" ? { label: "creqB · re-encoded", value: creqB } : undefined,
      ].filter((q) => q !== undefined),
      format: isB ? "NUT-26 · bech32m" : "NUT-18 · CBOR",
      headline: amount === undefined ? "Any amount" : formatAmount(amount, unit),
      subline: req.description ? esc(req.description) : undefined,
      checks,
      sections: sections.filter((s): s is Section => !!s),
    };
}
