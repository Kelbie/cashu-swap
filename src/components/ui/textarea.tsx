import * as React from "react"
import { cn } from "@/lib/utils"

/** The textarea's classes, for textareas written as markup. */
export const textareaClass =
  "flex field-sizing-content min-h-18 w-full rounded-2xl bg-pill px-3.5 py-2.5 text-[13px] leading-normal text-foreground shadow-[inset_0_0_0_1px_var(--pill-line)] transition-shadow outline-none focus-visible:shadow-[inset_0_0_0_1.5px_var(--fg)] placeholder:text-muted-foreground hover:shadow-[inset_0_0_0_1px_var(--muted-ink)] disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground disabled:shadow-none aria-invalid:shadow-[inset_0_0_0_1.5px_var(--fail)] pointer-coarse:text-base"

// A multi-line field: the input's hairline on a 16px-radius box, growing with its content.
function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        textareaClass,
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
