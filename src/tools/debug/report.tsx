// Draws a Report: a verdict that answers "what is it, and does it work?", then what it says as
// cards, one per way to pay with its own checks at its foot, and the QR in a card that stays
// beside them. Problems from anywhere are raised to the verdict, in an alert. Wire-level detail
// and tools wait behind one disclosure at the bottom.

import { ChevronRight } from "lucide-react";
import { RadioGroup } from "radix-ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CopyButton } from "@/components/copy-button";
import { QrCode } from "@/components/qr-code";
import { StatusList, StatusMark, StatusText } from "@/components/status";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { allChecks, type Check, type Report, type Section } from "./inspect";
import { rowsHtml, specLink } from "./lib/html";

const isProblem = (c: Check) => c.level === "fail" || c.level === "warn";

type Status = "fail" | "warn" | "pass";
const status = (checks: Check[]): Status =>
  checks.some((c) => c.level === "fail") ? "fail" : checks.some((c) => c.level === "warn") ? "warn" : "pass";

/** The small monospace caption this page labels things with. */
export const caption = "font-mono text-[11px] leading-4 tracking-[0.1em] text-muted-foreground uppercase";

/** HTML from an inspector: its rows, values and checks are written as markup. */
export const Html = ({ html, className, as: Tag = "span" }: { html: string; className?: string; as?: "span" | "div" | "p" }) => (
  <Tag className={className} dangerouslySetInnerHTML={{ __html: html }} />
);

/** Findings as the design system's status list, each with its spec. cashu-ts takes a
 *  non-breaking hyphen so it never splits across lines. */
export function Checks({ checks, className }: { checks: Check[]; className?: string }) {
  if (!checks.length) return null;
  return (
    <StatusList
      className={className}
      items={checks.map((c) => ({
        level: c.level,
        text: <Html className="[&_b]:font-medium" html={`${c.text.replace(/cashu-ts/g, "cashu‑ts")}${c.spec ? ` ${specLink(c.spec)}` : ""}`} />,
      }))}
    />
  );
}

/** How the design system's data list sits in this page: a hairline above each row and none
 *  around the list, so lists that follow one another (a URL, then its live lookup) read as one,
 *  and a 132px label column from tablets up. On phones the list stacks as it always does. */
const rows = "[&_dl]:border-t-0 [&_dl>div]:border-t [&_dl>div]:border-b-0 sm:[&_dl>div]:grid-cols-[132px_minmax(0,1fr)_auto]";

/** In a card, a part's last row leaves its bottom padding to the card's own. */
const flush = "-mb-2.5";

/** One part's rows and whatever follows them. Its mount runs once it's on the page, for live
 *  lookups and editors. */
function Part({ section, className }: { section: Section; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => void section.mount?.(ref.current!), [section]);
  return (
    <div ref={ref} className={cn(rows, className)}>
      {section.rows?.length ? <Html as="div" html={rowsHtml(section.rows)} /> : null}
      {section.html && <Html as="div" className="text-[13px] [&>p]:mb-3" html={section.html} />}
    </div>
  );
}

/** A raised card: a name, the spec it follows at the far end, then its contents. */
function Card({ mark, title, aside, spec, children, className }: { mark?: ReactNode; title: string; aside?: string; spec?: string; children: ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-[14px] border bg-card p-5 max-sm:p-4", className)}>
      <header className="mb-3.5 flex min-h-6 items-center gap-2.5">
        {mark}
        <h2 className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-[16px] leading-6 font-semibold tracking-[-0.011em]">
          {title}
          {aside && <span className="text-[13px]/6 font-normal tracking-normal text-muted-foreground">{aside}</span>}
        </h2>
        {spec && <Html className="ml-auto flex-none" html={specLink(spec)} />}
      </header>
      {children}
    </section>
  );
}

/** A part after a card's first: a caption, then its rows. */
function SubPart({ section }: { section: Section }) {
  return (
    <div className="mt-[34px]">
      <h3 className={cn(caption, "mb-2.5 flex flex-wrap items-center gap-2")}>
        {section.title}
        {section.spec && <Html className="tracking-normal normal-case" html={specLink(section.spec)} />}
      </h3>
      <Part section={section} className={flush} />
    </div>
  );
}

/** What can be scanned, in a card: which code it is, the code, then its length and a copy. Several
 *  codes get a chooser above the QR, in a grid two across, so every name shows whole. On a tablet,
 *  where the card runs the page's width, the code sits to the left of the rest. */
function Qr({ codes }: { codes: NonNullable<Report["qr"]> }) {
  const [i, setI] = useState(0);
  const q = codes[i]!;
  const three = codes.length === 3 && codes.every((c) => c.label.length <= 9);
  return (
    <div className="rounded-[16px] border bg-card p-4 sm:max-[959px]:grid sm:max-[959px]:grid-cols-[224px_minmax(0,1fr)] sm:max-[959px]:grid-rows-[auto_1fr] sm:max-[959px]:gap-x-5">
      {codes.length > 1 ? (
        <RadioGroup.Root
          aria-label="Code to show"
          value={String(i)}
          onValueChange={(v) => setI(Number(v))}
          className={cn("mb-4 grid gap-1 rounded-[12px] border p-1 sm:max-[959px]:col-start-2 sm:max-[959px]:mb-0 sm:max-[959px]:self-start", three ? "grid-cols-3" : "grid-cols-2")}
        >
          {codes.map((c, j) => (
            <RadioGroup.Item
              key={j}
              value={String(j)}
              className={cn(
                "h-8 rounded-[8px] px-2 text-[12.5px] font-medium whitespace-nowrap text-muted-foreground transition-colors duration-100 hover:text-foreground data-[state=checked]:bg-accent data-[state=checked]:text-foreground pointer-coarse:h-10 pointer-coarse:text-[13px]",
                !three && "last:odd:col-span-2",
              )}
            >
              {c.label}
            </RadioGroup.Item>
          ))}
        </RadioGroup.Root>
      ) : (
        <div className={cn(caption, "mb-3 text-center sm:max-[959px]:col-start-2 sm:max-[959px]:mb-0 sm:max-[959px]:pt-1 sm:max-[959px]:pl-1 sm:max-[959px]:text-left")}>{q.label}</div>
      )}
      <QrCode value={q.value} label={q.label} className="mx-auto w-[224px] max-w-full sm:max-[959px]:col-start-1 sm:max-[959px]:row-span-2 sm:max-[959px]:row-start-1" />
      <div className="mt-4 flex items-center justify-between gap-3 sm:max-[959px]:col-start-2 sm:max-[959px]:mt-0 sm:max-[959px]:self-end">
        <span className="pl-1 font-mono text-[11px] text-muted-foreground tabular-nums">{q.value.length.toLocaleString("en")} chars</span>
        <CopyButton value={q.value} size="sm" what={q.label} />
      </div>
    </div>
  );
}

/** The answer to "does it work?", in words. */
function verdict(r: Report, s: Status, problems: number) {
  const payable = /invoice|offer|request|link|address/i.test(r.kind);
  const warnings = problems === 1 ? "a warning" : `${problems} warnings`;
  if (s === "fail") return `${payable ? "Can't be paid as it is" : "Invalid"}: ${problems === 1 ? "1 problem" : `${problems} problems`}`;
  if (s === "warn") return `${payable ? "Payable" : "Valid"}, with ${warnings}`;
  return payable ? "Payable" : "Valid";
}

export function ReportView({ report: r }: { report: Report }) {
  const problems = allChecks(r).filter(isProblem);
  const s = status(problems);
  const general = r.sections.filter((x) => !x.detail);
  const raw = [
    ...r.sections.filter((x) => x.detail),
    ...(r.methods ?? []).flatMap((m) => m.report.sections.filter((x) => x.detail).map((x) => ({ ...x, title: `${m.label} · ${x.title}` }))),
  ];
  const notes = r.checks.filter((c) => !isProblem(c));
  const hasQr = !!r.qr?.length;

  return (
    // Verdict, QR, then the cards: on a phone in that order, from 960px the QR in its own column,
    // staying in view beside the cards.
    <div className={cn("grid gap-x-8 gap-y-7", hasQr && "min-[960px]:grid-cols-[minmax(0,1fr)_320px] min-[960px]:grid-rows-[auto_1fr]")}>
      <header className="min-w-0 min-[960px]:pt-1">
        <p className={cn(caption, "flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5")}>
          <span className="text-text-2">{r.kind}</span>
          <span className="tracking-normal normal-case">{r.format}</span>
        </p>
        <Html
          as="div"
          className="mt-2.5 text-[52px] leading-[1.04] font-[650] tracking-[-0.04em] tabular-nums wrap-anywhere max-sm:text-[38px] [&_.text-muted-foreground]:text-[24px] [&_.text-muted-foreground]:font-medium [&_.text-muted-foreground]:tracking-[-0.02em] max-sm:[&_.text-muted-foreground]:text-[20px]"
          html={r.headline}
        />
        {r.subline && <Html as="p" className="mt-2 max-w-[60ch] text-[16px] text-text-2 max-sm:text-[15px]" html={r.subline} />}
        {/* A pass is a plain status line; a warning or failure is an alert with every problem in it. */}
        {s === "pass" ? (
          <StatusText level="pass" className="mt-4 text-[15px]">
            {verdict(r, s, 0)}
          </StatusText>
        ) : (
          <Alert variant={s} className="mt-5 max-w-[64ch]">
            <StatusMark level={s} />
            <AlertTitle>{verdict(r, s, problems.length)}</AlertTitle>
            <AlertDescription>
              <Checks checks={problems} className="mt-1.5 text-foreground" />
            </AlertDescription>
          </Alert>
        )}
      </header>

      {hasQr && (
        <aside aria-label="QR code" className="min-w-0 min-[960px]:sticky min-[960px]:top-6 min-[960px]:col-start-2 min-[960px]:row-span-2 min-[960px]:row-start-1 min-[960px]:self-start">
          <Qr codes={r.qr!} />
        </aside>
      )}

      <div className="min-w-0 space-y-4">
        {general.map((x) => (
          <Card key={x.title} title={x.title} spec={x.spec}>
            <Part section={x} className={flush} />
          </Card>
        ))}
        {/* Each way to pay: its name heads the card, so its first part needs no caption of its own. */}
        {(r.methods ?? []).map((m) => {
          const [first, ...rest] = m.report.sections.filter((x) => !x.detail);
          const passed = m.report.checks.filter((c) => !isProblem(c));
          return (
            <Card key={m.label} mark={<StatusMark level={status(m.report.checks)} />} title={m.label} aside={first?.title} spec={first?.spec}>
              {first && <Part section={first} className={flush} />}
              {rest.map((x) => (
                <SubPart key={x.title} section={x} />
              ))}
              {passed.length > 0 && <Checks checks={passed} className="mt-2.5 border-t pt-4 text-text-2" />}
            </Card>
          );
        })}
        {notes.length > 0 && (
          <Card title="Checks">
            <Checks checks={notes} className="border-t pt-4" />
          </Card>
        )}
      </div>

      {raw.length > 0 && (
        <Collapsible className="group/raw col-span-full border-t">
          <CollapsibleTrigger className="-mx-2 flex h-12 w-[calc(100%+1rem)] items-center gap-2 rounded-[10px] px-2 text-[13px] font-medium text-text-2 transition-colors duration-100 hover:text-foreground">
            <ChevronRight className="size-3.5 transition-transform duration-150 group-data-[state=open]/raw:rotate-90 motion-reduce:transition-none" />
            Raw encoding and tools
            <span className="ml-auto font-mono text-[11px] font-normal text-muted-foreground tabular-nums">
              {raw.length} {raw.length === 1 ? "part" : "parts"}
            </span>
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-8 pt-3 pb-4">
            {raw.map((x) => (
              <section key={x.title}>
                <h2 className={cn(caption, "mb-2.5 flex flex-wrap items-center gap-2")}>
                  {x.title}
                  {x.spec && <Html className="tracking-normal normal-case" html={specLink(x.spec)} />}
                </h2>
                <Part section={x} />
              </section>
            ))}
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}
