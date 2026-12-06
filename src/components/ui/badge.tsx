import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"
import { Slot } from "radix-ui"

// A short label: a spec name, a count, a state. Outline is the default, as on the site's spec tags;
// pass, warn and fail carry the status colours, soft so they sit in running text.
const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full px-2 py-0.5 text-[11px] leading-4 font-medium whitespace-nowrap transition-colors [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        outline: "text-muted-foreground shadow-[inset_0_0_0_1px_var(--pill-line)] [a&]:hover:text-foreground [a&]:hover:shadow-[inset_0_0_0_1px_var(--muted-ink)]",
        default: "bg-foreground text-background",
        secondary: "bg-muted text-text-2",
        pass: "bg-pass/12 text-pass",
        warn: "bg-warn/12 text-warn",
        fail: "bg-fail/12 text-fail",
        destructive: "bg-fail/12 text-fail",
        ghost: "text-muted-foreground [a&]:hover:text-foreground",
        link: "px-0 text-foreground underline-offset-4 [a&]:hover:underline",
      },
    },
    defaultVariants: {
      variant: "outline",
    },
  }
)

function Badge({
  className,
  variant = "outline",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
