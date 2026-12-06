import { esc, muted } from "./html";

const minorUnits: Record<string, string> = { usd: "USD", eur: "EUR", gbp: "GBP" };

/** An amount in a Cashu unit; fiat units are minor units (cents). */
export function formatAmount(amount: bigint, unit?: string) {
  const fiat = unit && minorUnits[unit];
  const base = `${amount.toLocaleString("en")} ${esc(unit ?? "")}`.trim();
  if (!fiat) return base;
  const major = (Number(amount) / 100).toLocaleString("en", { style: "currency", currency: fiat });
  return `${base} ${muted(`(${major})`)}`;
}

/** Millisatoshis as sats, keeping any fraction. */
export function formatMsat(msat: bigint) {
  const sats = msat / 1000n;
  const rest = msat % 1000n;
  return `${sats.toLocaleString("en")}${rest ? `.${rest.toString().padStart(3, "0").replace(/0+$/, "")}` : ""} sat`;
}

/** A BTC decimal string as sats, or undefined if it isn't one. */
export function btcToSats(btc: string): bigint | undefined {
  const m = /^(\d*)(?:\.(\d{0,8}))?$/.exec(btc);
  if (!m || (!m[1] && !m[2])) return;
  return BigInt(m[1] || "0") * 100_000_000n + BigInt((m[2] ?? "").padEnd(8, "0"));
}

/** A date and time in UTC, as the design system's Formats say: "Oct 1, 2026, 12:00 AM UTC". */
export const date = (unix: number) =>
  new Date(unix * 1000).toLocaleString("en-US", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" });

/** "in 3 hours" or "2 days ago". */
export function relative(unix: number) {
  const s = unix - Date.now() / 1000;
  const units: [Intl.RelativeTimeFormatUnit, number][] = [["year", 31536000], ["month", 2592000], ["day", 86400], ["hour", 3600], ["minute", 60], ["second", 1]];
  const [unit, size] = units.find(([, n]) => Math.abs(s) >= n) ?? ["second", 1];
  return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(Math.round(s / size), unit);
}

export const short = (s: string, keep = 12) => (s.length > keep * 2 + 1 ? `${s.slice(0, keep)}…${s.slice(-keep)}` : s);

export { mono, none } from "./html";
