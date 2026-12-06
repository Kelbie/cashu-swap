import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"
import { Slot } from "radix-ui"

// kelbie.dev's buttons are pills: a black primary, a white secondary with a hairline, and quieter
// ghost and link forms. Sizes step 28 / 36 / 44 px; on touch screens the default and small sizes
// grow to 44 and 36 so every target is big enough. Focus is the site's one 2px ink outline.
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-full text-sm font-medium whitespace-nowrap transition-all disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        // The one black primary per group.
        solid: "relative z-1 rounded-full bg-foreground font-semibold text-background transition-transform duration-[80ms] ease-out hover:opacity-88 active:scale-[0.97] active:bg-primary-press active:opacity-100 motion-reduce:transition-none",
        // A white pill with a hairline: every other action.
        pill: "relative z-1 rounded-full bg-pill text-foreground shadow-[inset_0_0_0_1px_var(--pill-line)] transition-transform duration-[80ms] ease-out hover:bg-pill-hover hover:shadow-[inset_0_0_0_1px_var(--muted-ink)] active:scale-[0.97] active:bg-pill-press motion-reduce:transition-none",
        // No surface until hovered: toolbars, icon actions, actions inside rows.
        ghost: "text-text-2 hover:bg-pill-hover hover:text-foreground active:bg-pill-press",
        // An action that reads as text.
        link: "rounded-sm px-0! text-foreground underline decoration-pill-line underline-offset-4 hover:decoration-foreground",
        // Destroys or discards something; still one per group.
        destructive: "bg-fail font-semibold text-white hover:opacity-88 active:opacity-100 dark:text-background",
        // shadcn's names, kept so stock components and blocks render in the site's look.
        default: "relative z-1 rounded-full bg-foreground font-semibold text-background hover:opacity-88 active:bg-primary-press active:opacity-100",
        outline: "relative z-1 rounded-full bg-pill text-foreground shadow-[inset_0_0_0_1px_var(--pill-line)] hover:bg-pill-hover hover:shadow-[inset_0_0_0_1px_var(--muted-ink)] active:bg-pill-press",
        secondary: "bg-muted text-foreground hover:bg-pill-hover active:bg-pill-press",
      },
      size: {
        default: "h-9 px-3.5 text-[13px] has-[>svg]:pl-3 pointer-coarse:h-11 pointer-coarse:text-sm",
        xs: "h-6 gap-1 px-2 text-[12px] [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1.5 px-3 text-[12px] has-[>svg]:pl-2.5 [&_svg:not([class*='size-'])]:size-3.5 pointer-coarse:h-9 relative before:absolute before:-inset-2 before:content-['']",
        lg: "h-11 px-5 text-[14px] has-[>svg]:pl-4",
        icon: "relative size-9 before:absolute before:-inset-1 before:content-[''] pointer-coarse:size-11",
        "icon-xs": "size-6 [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-7 [&_svg:not([class*='size-'])]:size-3.5 pointer-coarse:size-9 relative before:absolute before:-inset-2 before:content-['']",
        "icon-lg": "size-11",
        // The homepage's sizes: 36px with an invisible 44px target, 44px on touch. `pill` leads with an icon.
        pill: "h-9 gap-1.5 pr-2.5 pl-2 text-[13px] before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] pointer-coarse:h-11 pointer-coarse:text-sm",
        "pill-text": "h-9 gap-1.5 px-3.5 text-[13px] before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] pointer-coarse:h-11 pointer-coarse:text-sm",
      },
    },
    defaultVariants: {
      variant: "pill",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "pill",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
