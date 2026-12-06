// The inspector: one field that never leaves the page. Empty, it's the centre of a start screen;
// once something decodes, it docks under the header and the report takes the page. It picks the
// inspector for what was pasted and shows its report. The input lives in the URL hash, so a link
// shares exactly what's on screen without sending it to a server. Buttons that inspectors write
// into their HTML (data-copy, data-load) are handled here. It is one tool of four: while another
// tab is showing it stays mounted but leaves the page's pastes and address bar alone.

import { Check, ChevronDown, ClipboardPaste, FlaskConical, X } from "lucide-react";
import { memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { START_OVER, type ToolProps } from "@/shell/routes";
import { StatusMark } from "@/components/status";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { TooltipProvider } from "@/components/ui/tooltip";
import { copyText } from "@/lib/copy";
import { cn } from "@/lib/utils";
import { examples } from "./examples";
import { inspectors } from "./inspectors";
import { specLink } from "./lib/html";
import { caption, Html, ReportView } from "./report";

/** What the link carries: the text after the #, as it was typed. */
function fromHash() {
  const raw = location.hash.slice(1);
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** The same report draws once: live lookups and editors mount with it and keep their state. */
const Report = memo(ReportView);

/** The examples offered by name on the start screen, in the order they're offered. */
const starters = ["Cashu request", "Unified Bitcoin link", "Lightning invoice"].map((name) => examples.find((e) => e.start === name)!);
const others = examples.filter((e) => !e.start);

/** An inspector's name as it reads mid-sentence: "Cashu payment request", "Lightning invoice". */
const named = (name: string) => name.replace(/^Payment/, "Cashu payment");
const formats = new Intl.ListFormat("en-GB", { type: "disjunction" }).format(inspectors.map((i) => named(i.name)));

/** A quiet action inside the field. Its target is the field's full height. */
const quiet =
  "relative inline-flex h-9 flex-none items-center justify-center gap-1.5 rounded-full text-[13px] font-medium text-text-2 transition-colors duration-100 before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] hover:bg-pill-hover hover:text-foreground active:bg-pill-press";

/** An example to try, by name. 32px, with a 44px target; a little taller under a finger. */
const chip =
  "relative inline-flex h-8 flex-none items-center gap-1 rounded-full border border-pill-line px-3.5 text-[13px] font-medium whitespace-nowrap text-text-2 transition-colors duration-100 before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] hover:border-muted-ink hover:bg-pill hover:text-foreground active:bg-pill-press pointer-coarse:h-9 pointer-coarse:before:-inset-y-1";

/** The start screen's examples: three by name, the rest one press away. */
function Starters({ onPick }: { onPick: (value: string) => void }) {
  const [more, setMore] = useState(false);
  return (
    <div className="mt-3.5 flex w-full max-w-[760px] flex-col items-center gap-2">
      <div className="flex flex-wrap items-center justify-center gap-2">
        <span className="mr-0.5 text-[13px] text-muted-foreground">Try</span>
        {starters.map((e) => (
          <button key={e.start} type="button" className={chip} onClick={() => onPick(e.value)}>
            {e.start}
          </button>
        ))}
        <button type="button" className={cn(chip, "pr-2.5")} aria-expanded={more} aria-controls="more-examples" onClick={() => setMore(!more)}>
          {more ? "Fewer examples" : "More examples"}
          <ChevronDown className={cn("size-3.5 transition-transform duration-150 motion-reduce:transition-none", more && "rotate-180")} aria-hidden="true" />
        </button>
      </div>
      {more && (
        <div id="more-examples" className="arrive flex flex-wrap items-center justify-center gap-2">
          {others.map((e) => (
            <button key={e.label} type="button" className={chip} onClick={() => onPick(e.value)}>
              {e.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Every example, from the docked field. */
function ExamplesMenu({ value, onPick }: { value: string; onPick: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className={cn(quiet, "pr-2.5 pl-3 data-[state=open]:bg-pill-hover data-[state=open]:text-foreground max-sm:w-9 max-sm:px-0")}>
          <FlaskConical className="size-4 sm:hidden" aria-hidden="true" />
          <span className="max-sm:sr-only">Examples</span>
          <ChevronDown className="size-3.5 max-sm:hidden" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={12} className="w-[min(20rem,calc(100vw-2rem))] p-1.5">
        <p className={cn(caption, "px-2.5 pt-2 pb-1.5")}>Examples</p>
        {examples.map((e) => (
          <button
            key={e.label}
            type="button"
            className="flex min-h-9 w-full items-center gap-3 rounded-[8px] px-2.5 py-1.5 text-left text-[13px] -outline-offset-2 hover:bg-accent active:bg-pill-press pointer-coarse:min-h-11"
            onClick={() => {
              onPick(e.value);
              setOpen(false);
            }}
          >
            {e.label}
            {e.value === value && <Check className="ml-auto size-3.5 flex-none" aria-label="Showing" />}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/** What's wrong with the input, in a line or two right under the field. */
function Diagnostic({ level, title, inset, children }: { level: "warn" | "fail"; title: string; inset: string; children: ReactNode }) {
  return (
    <div className={cn("arrive mt-3 flex w-full max-w-[760px] gap-2.5 text-[13px]", inset)}>
      <StatusMark level={level} className="mt-px" />
      <div className="min-w-0">
        <p className={cn("font-semibold", level === "fail" ? "text-fail" : "text-warn")}>{title}</p>
        <div className="mt-0.5 text-pretty text-text-2">{children}</div>
      </div>
    </div>
  );
}

type Hint = "blocked" | "empty";

/** When the Paste button can't read the clipboard: how to paste by hand, on this device. */
function pasteHint(hint: Hint) {
  if (hint === "empty") return "There’s no text on the clipboard.";
  if (matchMedia("(pointer: coarse)").matches) return "This browser keeps the clipboard to itself. Touch and hold the field, then Paste.";
  return `This browser keeps the clipboard to itself. Press ${/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘V" : "Ctrl+V"} to paste.`;
}

export default function DebugTool({ active }: ToolProps) {
  const [input, setInput] = useState(fromHash);
  const [hint, setHint] = useState<string>();
  const value = useDeferredValue(input.trim());
  const inspector = useMemo(() => (value ? inspectors.find((i) => i.detect(value)) : undefined), [value]);
  const outcome = useMemo(() => {
    if (!inspector) return undefined;
    try {
      return { report: inspector.inspect(value) };
    } catch (e) {
      return { error: e as Error };
    }
  }, [inspector, value]);

  // The field docks once something is recognised, and stays docked while it's edited (even into
  // something that isn't), until it's empty again. Typing a first character moves nothing.
  const [stuck, setStuck] = useState(false);
  const docked = value !== "" && (stuck || !!inspector);
  useEffect(() => setStuck(docked), [docked]);

  const root = useRef<HTMLElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const result = useRef<HTMLElement>(null);
  /** Set by an action whose own button is about to leave the page, so focus has somewhere to go. */
  const focusResult = useRef(false);

  const load = (text: string) => {
    setInput(text);
    setHint(undefined);
  };
  const clear = (focus: boolean) => {
    load("");
    scrollTo({ top: 0 });
    if (focus) field.current?.focus();
  };
  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) return load(text);
      setHint(pasteHint("empty"));
    } catch {
      setHint(pasteHint("blocked"));
    }
    field.current?.focus();
  };

  // The hash follows the input (except payment payloads, which carry live proof secrets),
  // and the input follows the hash (links, Back). Only while this tool is the one showing: the
  // address bar belongs to whichever tab is open.
  useEffect(() => {
    if (!active) return;
    const shareable = value && inspector?.id !== "payment-payload";
    history.replaceState(history.state, "", shareable ? `#${encodeURIComponent(value)}` : location.pathname + location.search);
  }, [active, value, inspector?.id]);
  useEffect(() => {
    if (!active) return;
    const follow = () => fromHash() !== input.trim() && load(fromHash());
    addEventListener("hashchange", follow);
    return () => removeEventListener("hashchange", follow);
  }, [active, input]);

  useEffect(() => {
    if (!active) return;
    // The product's name in the header starts over, without a reload.
    const startOver = (event: Event) => (event as CustomEvent).detail === "debug" && clear(false);
    const click = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (!root.current?.contains(target)) return;
      // Links in a report (specs, mints, explorers) open beside the page, never over it.
      const link = target.closest<HTMLAnchorElement>("a[href]");
      if (link && !link.target && /^https?:/.test(link.href)) {
        link.target = "_blank";
        link.rel = "noreferrer";
      }
      // Buttons inside inspector HTML: icon copy buttons turn to a check, worded ones say Copied.
      const button = target.closest<HTMLButtonElement>("button[data-copy], button[data-load]");
      if (!button) return;
      const { copy, load: next } = button.dataset;
      if (next !== undefined) {
        load(next);
        scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
      void copyText(copy!).then((ok) => {
        if (!ok) return;
        if (button.hasAttribute("aria-label")) {
          button.dataset.copied = "";
          setTimeout(() => delete button.dataset.copied, 1200);
        } else {
          button.dataset.label ??= button.textContent ?? "Copy";
          button.textContent = "Copied";
          setTimeout(() => {
            if (button.dataset.label) button.textContent = button.dataset.label;
          }, 1200);
        }
      });
    };
    // A paste anywhere on the page that isn't into a field is a paste into this one.
    const pasted = (event: ClipboardEvent) => {
      if ((event.target as HTMLElement | null)?.closest?.("input, textarea, [contenteditable]")) return;
      const text = event.clipboardData?.getData("text/plain");
      if (!text?.trim()) return;
      event.preventDefault();
      load(text);
    };
    addEventListener(START_OVER, startOver);
    document.addEventListener("click", click, true);
    document.addEventListener("paste", pasted);
    return () => {
      removeEventListener(START_OVER, startOver);
      document.removeEventListener("click", click, true);
      document.removeEventListener("paste", pasted);
    };
  }, [active]);

  // The field slides between its two places rather than jumping: where it was, measured on every
  // draw, is where it starts from when the layout changes around it.
  const was = useRef<{ docked: boolean; top: number }>(undefined);
  useLayoutEffect(() => {
    const el = bar.current!;
    // Its place in the document, which a slide still in flight doesn't move.
    const top = el.offsetTop;
    const before = was.current;
    was.current = { docked, top };
    if (!before || before.docked === docked || Math.abs(before.top - top) < 2) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    el.animate([{ transform: `translateY(${before.top - top}px)` }, { transform: "none" }], { duration: 240, easing: "cubic-bezier(0.2, 0, 0, 1)" });
  });
  useEffect(() => {
    if (docked && focusResult.current) result.current?.focus({ preventScroll: true });
    focusResult.current = false;
  }, [docked]);

  const failed = !!outcome?.error;
  const lines = value.split("\n").length;
  /** Where the field's text starts, for what's written under it. */
  const inset = docked ? "px-[21px] max-sm:px-[17px]" : "px-[25px] max-sm:px-[19px]";

  return (
    <TooltipProvider delayDuration={300}>
      <main
        ref={root}
        className={cn(
          "mx-auto flex w-full max-w-[1120px] flex-1 flex-col px-4 sm:px-8",
          // The start screen sits a little above the middle, and grows downwards from there.
          docked ? "pt-6 pb-10 max-sm:pt-3" : "items-center pt-[max(2.5rem,calc((100svh_-_26.5rem)_*_0.42))] pb-6 max-sm:pt-[max(1.75rem,calc((100svh_-_35rem)_*_0.4))]",
        )}
      >
        <h1 className={docked ? "sr-only" : "text-center text-[68px] leading-[1.02] font-[650] tracking-[-0.05em] text-balance max-lg:text-[60px] max-sm:text-[44px]"}>
          What’s in this payment?
        </h1>
        {!docked && <p className="mt-5 max-w-[48ch] text-center text-[17px] leading-[1.5] text-balance text-muted-foreground max-sm:mt-4">Inspect a Cashu request, Bitcoin link or Lightning invoice.</p>}

        {/* The one field, in both places. A textarea kept to a single row, so what's pasted is
            kept exactly, line breaks and all. */}
        <div
          ref={bar}
          onClick={(e) => !(e.target as HTMLElement).closest("button") && field.current?.focus()}
          className={cn(
            "relative flex w-full flex-none cursor-text items-center gap-1 rounded-full border bg-pill max-sm:gap-0.5 transition-[border-color,box-shadow] duration-150 has-[textarea:focus-visible]:border-foreground",
            failed ? "border-fail has-[textarea:focus-visible]:border-fail" : "border-pill-line [&:not(:has(textarea:focus-visible)):hover]:border-muted-ink/50",
            docked
              ? "h-12 pr-[5px] pl-5 shadow-[0_1px_2px_rgb(0_0_0/0.04)] has-[textarea:focus-visible]:shadow-[0_0_0_1px_var(--fg)] max-sm:pl-4"
              : "mt-9 h-[60px] max-w-[760px] pr-[7px] pl-6 shadow-[0_1px_2px_rgb(0_0_0/0.04),0_14px_32px_-18px_rgb(0_0_0/0.18)] has-[textarea:focus-visible]:shadow-[0_0_0_1px_var(--fg),0_14px_32px_-18px_rgb(0_0_0/0.18)] max-sm:mt-7 max-sm:h-[54px] max-sm:pl-[18px]",
            failed && "has-[textarea:focus-visible]:shadow-[0_0_0_1px_var(--fail)]",
          )}
        >
          <label htmlFor="payment" className="sr-only">
            Payment to inspect
          </label>
          <textarea
            ref={field}
            id="payment"
            rows={1}
            wrap="off"
            value={input}
            onChange={(e) => load(e.target.value)}
            // Return has nothing to submit, and a new line would push the text out of its one row.
            onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.preventDefault()}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            placeholder="Paste a request, invoice or address"
            aria-invalid={failed || undefined}
            aria-describedby="payment-status"
            className={cn(
              "h-6 min-w-0 flex-1 resize-none overflow-x-auto overflow-y-hidden bg-transparent p-0 font-mono whitespace-pre text-foreground outline-none [scrollbar-width:none] placeholder:font-sans placeholder:text-ellipsis placeholder:text-muted-foreground",
              // A long value fades out at the end rather than being cut, until it's being edited.
              "[&:not(:focus,:placeholder-shown)]:[mask-image:linear-gradient(to_right,#000_calc(100%_-_28px),transparent)]",
              // 16px under a finger, so iOS doesn't zoom the page when the field is touched.
              docked ? "text-[13px]/6 placeholder:text-[14px] pointer-coarse:text-[16px]/6" : "text-[15px]/6 placeholder:text-[16px] max-sm:placeholder:text-[14px] pointer-coarse:text-[16px]/6",
            )}
          />
          {docked && (
            <span className="mr-1 ml-2 flex-none font-mono text-[11px] whitespace-nowrap text-muted-foreground tabular-nums max-lg:hidden">
              {lines > 1 && `${lines} lines · `}
              {value.length.toLocaleString("en")} chars
            </span>
          )}
          {input !== "" && (
            <button type="button" className={cn(quiet, docked ? "px-3 max-sm:w-9 max-sm:px-0" : "w-9")} onClick={() => clear(true)}>
              <X className="size-4" aria-hidden="true" />
              <span className={docked ? "max-sm:sr-only" : "sr-only"}>Clear</span>
            </button>
          )}
          {docked && <ExamplesMenu value={value} onPick={load} />}
          <button
            type="button"
            onClick={paste}
            className={cn(
              "relative inline-flex flex-none items-center justify-center rounded-full bg-foreground font-semibold text-background transition-[opacity,scale] duration-100 before:absolute before:-inset-x-1 before:-inset-y-1.5 before:content-[''] hover:opacity-88 active:scale-[0.97] active:bg-primary-press active:opacity-100 motion-reduce:transition-none",
              docked ? "ml-1 h-9 gap-1.5 px-4 text-[13px] max-sm:px-3.5" : "ml-1 h-11 gap-2 px-5 text-[14px] max-sm:ml-0 max-sm:h-[38px] max-sm:px-4",
            )}
          >
            <ClipboardPaste className={cn("flex-none", docked ? "size-3.5 max-sm:hidden" : "size-4 max-sm:hidden")} aria-hidden="true" />
            Paste
          </button>
        </div>

        <div id="payment-status" aria-live="polite" className={cn("flex w-full flex-col", !docked && "items-center")}>
          {hint && <p className={cn("arrive mt-2.5 w-full max-w-[760px] text-[12px] text-muted-foreground", inset)}>{hint}</p>}
          {value && !inspector && (
            <Diagnostic level="warn" title="Not something this page reads yet" inset={inset}>
              It doesn’t look like a {formats}.
            </Diagnostic>
          )}
          {inspector && failed && (
            <Diagnostic level="fail" title={`Couldn’t decode this ${named(inspector.name)}`} inset={inset}>
              <p className="wrap-anywhere text-foreground">{outcome?.error?.message}</p>
              <Html as="p" className="mt-1.5" html={`Check it was copied whole, with nothing added. ${inspector.specs.map(specLink).join(" ")}`} />
            </Diagnostic>
          )}
        </div>

        {!docked && (
          <Starters
            onPick={(v) => {
              focusResult.current = true;
              load(v);
            }}
          />
        )}
        {!docked && (
          <p className={cn(caption, "mt-[26px] flex flex-wrap justify-center gap-x-[1.2em] gap-y-1 text-[10.5px]/4 whitespace-nowrap")}>
            <span>Local decoding</span>
            <span aria-hidden="true">·</span>
            <span className="max-sm:order-last max-sm:basis-full max-sm:text-center">Cashu / Bitcoin / Lightning</span>
            <span aria-hidden="true" className="max-sm:hidden">
              ·
            </span>
            <span>Spec checks</span>
          </p>
        )}

        {docked && (
          <section ref={result} tabIndex={-1} aria-label="Result" className="mt-8 outline-none max-sm:mt-6">
            {outcome?.report && (
              // A different kind of thing arrives; the same kind, edited, redraws in place.
              <div key={inspector!.id} className="arrive">
                <Report key={value} report={outcome.report} />
              </div>
            )}
          </section>
        )}
      </main>
    </TooltipProvider>
  );
}
