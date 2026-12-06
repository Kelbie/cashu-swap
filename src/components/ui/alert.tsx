import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

// A message that belongs to the page, not a moment: a result's verdict, a problem with what was
// pasted. A soft tile; the status variants tint it and colour the title, never the body text.
const alertVariants = cva(
  "relative grid w-full grid-cols-[0_1fr] items-start gap-y-0.5 rounded-2xl px-4 py-3 text-[13px] has-[>svg]:grid-cols-[18px_1fr] has-[>svg]:gap-x-2.5 has-[>[data-slot=status-mark]]:grid-cols-[18px_1fr] has-[>[data-slot=status-mark]]:gap-x-2.5 [&>svg]:size-[18px] [&>svg]:text-current",
  {
    variants: {
      variant: {
        default: "bg-card text-card-foreground shadow-[inset_0_0_0_1px_var(--tile-edge)]",
        pass: "bg-pass/8 text-foreground *:data-[slot=alert-title]:text-pass",
        warn: "bg-warn/7 text-foreground *:data-[slot=alert-title]:text-warn",
        fail: "bg-fail/8 text-foreground *:data-[slot=alert-title]:text-fail",
        destructive: "bg-fail/8 text-foreground *:data-[slot=alert-title]:text-fail",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Alert({
  className,
  variant,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      role="alert"
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  )
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn(
        "col-start-2 min-h-[18px] font-semibold",
        className
      )}
      {...props}
    />
  )
}

function AlertDescription({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        "col-start-2 grid justify-items-start gap-1 text-[13px] text-text-2",
        className
      )}
      {...props}
    />
  )
}

export { Alert, AlertTitle, AlertDescription }
