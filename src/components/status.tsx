// The site's status vocabulary: pass, warn, fail and info. A mark is an 18px disc (filled for a
// result, outlined for a note); it always sits beside words, so colour is never the only signal.

import { Check, X } from "lucide-react";
import { cn } from "@/lib/utils";

export type Level = "pass" | "warn" | "fail" | "info";

const labels: Record<Level, string> = { pass: "Pass", warn: "Warning", fail: "Fail", info: "Note" };

export function StatusMark({ level, className }: { level: Level; className?: string }) {
  return (
    <span
      data-slot="status-mark"
      role="img"
      aria-label={labels[level]}
      className={cn(
        "grid size-[18px] flex-none place-items-center rounded-full text-background [&_svg]:size-3 [&_svg]:stroke-[3]",
        { pass: "bg-pass", warn: "bg-warn", fail: "bg-fail", info: "text-muted-foreground shadow-[inset_0_0_0_1.5px_var(--muted-ink)]" }[level],
        className,
      )}
    >
      {level === "pass" ? <Check /> : level === "fail" ? <X /> : level === "warn" ? <b className="text-[12px] leading-none font-bold">!</b> : <b className="font-serif text-[11px] leading-none font-bold italic">i</b>}
    </span>
  );
}

/** A mark and its words on one line, the words in the status colour: "✓ Payable". */
export function StatusText({ level, children, className }: { level: Level; children: React.ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2 font-semibold",
        { pass: "text-pass", warn: "text-warn", fail: "text-fail", info: "text-text-2" }[level],
        className,
      )}
    >
      <StatusMark level={level} />
      {children}
    </span>
  );
}

/** A list of findings, worst first, each a mark and a sentence. */
export function StatusList({ items, className }: { items: { level: Level; text: React.ReactNode }[]; className?: string }) {
  const order: Level[] = ["fail", "warn", "pass", "info"];
  return (
    <ul className={cn("grid gap-2.5 text-[13px]", className)}>
      {[...items]
        .sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level))
        .map((item, i) => (
          <li key={i} className="grid grid-cols-[18px_minmax(0,1fr)] gap-2.5">
            <StatusMark level={item.level} className="mt-px" />
            <span className="text-pretty">{item.text}</span>
          </li>
        ))}
    </ul>
  );
}

const markHtml: Record<Level, string> = {
  pass: `<svg class="size-3 stroke-[3]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>`,
  fail: `<svg class="size-3 stroke-[3]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg>`,
  warn: `<b class="text-[12px] leading-none font-bold">!</b>`,
  info: `<b class="font-serif text-[11px] leading-none font-bold italic">i</b>`,
};

/** A status in words, as markup: the mark and its text in the status colour. */
export function statusTextHtml(level: Level, html: string) {
  const mark = `<span role="img" aria-label="${labels[level]}" class="${cn(
    "grid size-[18px] flex-none place-items-center rounded-full text-background",
    { pass: "bg-pass", warn: "bg-warn", fail: "bg-fail", info: "text-muted-foreground shadow-[inset_0_0_0_1.5px_var(--muted-ink)]" }[level],
  )}">${markHtml[level]}</span>`;
  return `<span class="${cn("inline-flex items-center gap-2 font-medium", { pass: "text-pass", warn: "text-warn", fail: "text-fail", info: "text-text-2" }[level])}">${mark}${html}</span>`;
}
