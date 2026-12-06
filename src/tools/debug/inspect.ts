// The contract every inspector follows. To debug something new, add a file in inspectors/ that
// exports an Inspector and list it in inspectors/index.ts; the page handles input, layout and
// copying.

export type Level = "pass" | "warn" | "fail" | "info";

/** One finding, ideally quoting the rule it checks. `spec` links it, e.g. "NUT-18" or "BOLT11". */
export type Check = { level: Level; text: string; spec?: string };

/** A labelled value. `key` is the wire name (e.g. `a`), `value` is HTML. */
export type Row = { label: string; key?: string; value: string };

export type Section = {
  title: string;
  spec?: string;
  rows?: Row[];
  /** HTML shown after the rows. */
  html?: string;
  /** Runs once the section is on the page, for live lookups and interactive parts. */
  mount?: (el: HTMLElement) => void | Promise<void>;
  /** Wire-level or tooling detail (raw fields, encodings, editors) rather than what it means. */
  detail?: boolean;
};

export type Report = {
  /** What it is, e.g. "Cashu payment request" or "Lightning invoice". */
  kind: string;
  /** How it was encoded, e.g. "NUT-26 · bech32m". */
  format: string;
  /** The one line that matters most, as HTML: usually the amount. */
  headline: string;
  subline?: string;
  checks: Check[];
  sections: Section[];
  /** What can be scanned, most useful first: the value a wallet should read, and what it is. */
  qr?: { label: string; value: string }[];
  /** Ways to pay carried together (a BIP-321 URI): one full report each. */
  methods?: { label: string; report: Report }[];
};

export type Inspector = {
  id: string;
  name: string;
  /** The specs it covers, shown beside its name. */
  specs: string[];
  /** Whether this input is for this inspector. Cheap, with no side effects. */
  detect(input: string): boolean;
  /** Throws with a readable message when the input can't be decoded at all. */
  inspect(input: string): Report;
};

/** A report's checks with those of every method it carries, each prefixed with the method's name. */
export function allChecks(r: Report): Check[] {
  return [
    ...r.checks,
    ...(r.methods ?? []).flatMap((m) => m.report.checks.map((c) => ({ ...c, text: `<b>${m.label}:</b> ${c.text}` }))),
  ];
}
