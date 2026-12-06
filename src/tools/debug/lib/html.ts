// Markup for inspector output, drawn with the design system's own classes so HTML parts of the
// page (rows, tables, live lookups, the editor) match the React components exactly.

import { dataList, dataListHtml } from "@/components/data-list";
import { statusTextHtml, type Level } from "@/components/status";
import { badgeVariants } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { tableClasses } from "@/components/ui/table";
import { textareaClass } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

export const esc = (v: unknown) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const unesc = (v: string) => v.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));

/** Inline code in running text, as in Foundations > Text and links. */
export const code = (v: unknown) => `<code class="rounded bg-muted px-1 font-mono text-[0.9em]">${esc(v)}</code>`;

/** Encoded data: hashes, keys, addresses. A row whose value is one of these gets a copy action. */
export const mono = (s: string) => `<span class="${dataList.mono}" data-mono>${esc(s)}</span>`;
export function monoLink(url: string) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return `<a class="${cn(dataList.mono, "underline decoration-muted-ink underline-offset-3 hover:decoration-foreground")}" href="${esc(url)}" data-mono>${esc(url)}</a>`;
    }
  } catch {
    // Fall through to plain monospace text for invalid or non-HTTP(S) URLs.
  }
  return mono(url);
}
export const muted = (html: string) => `<span class="text-muted-foreground">${html}</span>`;
export const none = (text = "None") => muted(text);
/** A sentence under a value: why, or what to do. */
export const note = (html: string) => `<div class="mt-0.5 text-[12px] text-text-2">${html}</div>`;
export const status = (level: Level, html: string) => statusTextHtml(level, html);
/** Text while something is fetched: a spinner and shimmering words. */
export const loading = (text: string) =>
  `<span class="inline-flex items-center gap-2"><svg class="size-3.5 animate-spin text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg><span class="shimmer">${esc(text)}</span></span>`;

/** Where each spec named in a check or section lives. */
export function specUrl(spec: string) {
  const [family, n] = spec.split("-") as [string, string | undefined];
  if (family === "NUT") return `https://github.com/cashubtc/nuts/blob/main/${n}.md`;
  if (family === "BOLT") return `https://github.com/lightning/bolts/blob/master/${n}-${n === "11" ? "payment-encoding" : "offer-encoding"}.md`;
  if (family === "BIP") return `https://github.com/bitcoin/bips/blob/master/bip-${n!.padStart(4, "0")}.mediawiki`;
  if (family === "LUD") return `https://github.com/lnurl/luds/blob/luds/${n}.md`;
  return `https://www.google.com/search?q=${encodeURIComponent(spec)}`;
}

/** A link to a spec, as a badge: "NUT-18", "BOLT-11", "BIP-321", "LUD-16". */
const specClass = cn(
  badgeVariants({ variant: "outline" }),
  "relative align-[1px] pointer-coarse:before:absolute pointer-coarse:before:-inset-x-1 pointer-coarse:before:-inset-y-3 pointer-coarse:before:content-['']",
);
export const specLink = (spec: string) => `<a class="${specClass}" href="${specUrl(spec)}">${esc(spec)}</a>`;

/** A small pill in a row or caption: Copy, Inspect. */
export const smallButton = buttonVariants({ variant: "pill", size: "sm" });

/** A copy button with words; the page copies `value` when it's pressed. */
export const copyButton = (value: string, label = "Copy") => `<button type="button" class="${smallButton}" data-copy="${esc(value)}">${esc(label)}</button>`;

export const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? Number(x) : x), 2);

/** Labelled rows, as the design system's data list. A value that is one piece of encoded data
 *  (`mono`) gets a copy action. */
export function rowsHtml(rows: { label: string; key?: string; value: string }[]) {
  return dataListHtml(
    rows.map((r) => {
      const only = /^<(span|a) [^>]*data-mono[^>]*>([^<]*)<\/\1>$/.exec(r.value.trim());
      return {
        label: r.label,
        hint: r.key && r.key.toLowerCase() !== r.label.toLowerCase() ? r.key : undefined,
        value: r.value,
        copy: only ? unesc(only[2]!) : undefined,
      };
    }),
  );
}

type Column = { label: string; align?: "right"; mono?: boolean };

/** A table, as the design system's table: muted headers, hairline rows, numbers on the right. */
export function tableHtml(columns: Column[], rows: { cells: string[]; className?: string; indent?: number }[]) {
  const cell = (c: Column) => cn(tableClasses.cell, "align-top whitespace-normal first:pl-0 last:pr-0", c.align === "right" && "text-right tabular-nums", c.mono && dataList.mono);
  return `<div class="overflow-x-auto"><table class="${tableClasses.table}"><thead class="${tableClasses.header}"><tr>${columns
    .map((c) => `<th class="${cn(tableClasses.head, "first:pl-0 last:pr-0", c.align === "right" && "text-right")}">${esc(c.label)}</th>`)
    .join("")}</tr></thead><tbody>${rows
    .map(
      (r) =>
        `<tr class="${cn("border-b last:border-0", r.className)}">${r.cells
          .map((v, i) => `<td class="${cell(columns[i]!)}"${i === 0 && r.indent ? ` style="padding-left:${r.indent * 16}px"` : ""}>${v}</td>`)
          .join("")}</tr>`,
    )
    .join("")}</tbody></table></div>`;
}

/** An editable block of code, as the design system's textarea in monospace. */
export const textareaHtml = (value: string, label: string) =>
  `<textarea class="${cn(textareaClass, "max-h-[60vh] min-h-[120px] resize-none overflow-x-auto font-mono text-[12px] whitespace-pre")}" spellcheck="false" aria-label="${esc(label)}">${esc(value)}</textarea>`;
