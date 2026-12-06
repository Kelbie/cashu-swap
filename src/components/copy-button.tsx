// Copies a value and says so: the label (or icon) turns to "Copied" for a moment. The icon form
// carries a tooltip, since it has no words of its own: a hairline circle on its own, or `quiet`
// (no surface until hovered) inside a row, a code block or a field.

import { CheckIcon, CopyIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard";
import { cn } from "@/lib/utils";

type Props = Omit<ComponentProps<typeof Button>, "value" | "onClick"> & {
  value: string;
  /** What's copied, for the tooltip and screen readers, e.g. "invoice". */
  what?: string;
  /** Icon only, with a tooltip. */
  icon?: boolean;
  /** For an icon inside something else: no hairline until hovered. */
  quiet?: boolean;
};

export function CopyButton({ value, what, icon, quiet, className, children, ...props }: Props) {
  const { isCopied, copyToClipboard } = useCopyToClipboard({ timeout: 1200 });
  const label = isCopied ? "Copied" : what ? `Copy ${what}` : "Copy";

  if (!icon)
    return (
      <Button variant="pill" className={className} onClick={() => copyToClipboard(value)} {...props}>
        {/* Both labels share one cell, so the button keeps its width when it says Copied. */}
        <span className="grid">
          <span className={cn("col-start-1 row-start-1", isCopied && "invisible")}>{children ?? "Copy"}</span>
          <span className={cn("col-start-1 row-start-1", !isCopied && "invisible")} aria-hidden={!isCopied}>
            Copied
          </span>
        </span>
      </Button>
    );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={quiet ? "ghost" : "pill"}
          size={quiet ? "icon-sm" : "icon"}
          aria-label={label}
          className={cn(quiet && "text-muted-foreground hover:text-foreground", className)}
          onClick={() => copyToClipboard(value)}
          {...props}
        >
          {isCopied ? <CheckIcon className="text-pass" /> : <CopyIcon />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

const copyIcon = `<svg class="size-3.5 group-data-[copied]/copy:hidden" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`;
const checkIcon = `<svg class="hidden size-3.5 text-pass group-data-[copied]/copy:block" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;

/** The icon copy button as markup, for HTML parts of a page. The page handles clicks on
 *  `[data-copy]` and sets `data-copied` for a moment; the icon turns to a check. */
export function copyButtonHtml(value: string, { what, quiet, className }: { what?: string; quiet?: boolean; className?: string } = {}) {
  const label = what ? `Copy ${what}` : "Copy";
  const look = quiet ? cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "text-muted-foreground hover:text-foreground") : buttonVariants({ variant: "pill", size: "icon" });
  const attr = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<button type="button" class="${cn("group/copy", look, className)}" data-copy="${attr(value)}" aria-label="${attr(label)}" title="${attr(label)}">${copyIcon}${checkIcon}</button>`;
}
