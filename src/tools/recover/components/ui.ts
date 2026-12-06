// Class names the pages share, so the same part looks the same wherever it's drawn.

export function cn(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

/** The small monospace caption things are labelled with. */
export const caption = 'font-mono text-[11px] leading-4 tracking-[0.1em] text-muted-foreground uppercase'

/** A raised card. */
export const card = 'rounded-[14px] border bg-card'

/** The page's headline. */
export const headline =
  'text-center text-[60px] leading-[1.02] font-[650] tracking-[-0.05em] text-balance max-lg:text-[52px] max-sm:text-[40px]'

/** The line under the headline. */
export const lede = 'mt-5 max-w-[48ch] text-center text-[17px] leading-[1.5] text-balance text-muted-foreground max-sm:mt-4'

/** The one solid ink button a screen has. */
export const inkButton =
  'relative inline-flex flex-none items-center justify-center gap-2 rounded-full bg-foreground font-semibold text-background transition-[opacity,scale] duration-100 hover:opacity-88 active:scale-[0.98] active:bg-primary-press active:opacity-100 motion-reduce:transition-none'

/** A lesser action beside it: an outlined pill. */
export const pillButton =
  'relative inline-flex flex-none items-center justify-center gap-1.5 rounded-full border border-pill-line bg-pill font-semibold whitespace-nowrap transition-colors duration-100 hover:border-muted-ink hover:bg-pill-hover active:bg-pill-press'

/** A quiet action in a card's corner: words that take a tint under the pointer. */
export const quietButton =
  'relative inline-flex h-8 flex-none items-center justify-center gap-1.5 rounded-full px-2.5 text-[13px] font-medium text-text-2 transition-colors duration-100 before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[\'\'] hover:bg-pill-hover hover:text-foreground active:bg-pill-press'

/** A link that only shows itself under the pointer. */
export const quietLink =
  'rounded-sm underline decoration-transparent underline-offset-4 transition-colors hover:text-foreground hover:decoration-pill-line'
