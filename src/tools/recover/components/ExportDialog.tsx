import { useEffect, useRef, useState, type ReactNode } from 'react'
import { copyText } from '@/lib/copy'
import { Check, Copy, StatusMark, X } from './icons'
import { ANIMATED_QR_FROM, SINGLE_QR_MAX, STATIC_QR_LIMIT, TokenQR, type QRMode } from '@/components/token-qr'
import { caption, cn, inkButton, quietButton } from './ui'

export interface TokenExport {
  token: string
  /** The mint the token is from, as it's named in the list. */
  title: string
  /** Its address, when the title isn't already that. */
  subtitle?: string
  amount: string
  icon?: ReactNode
  /** Said under the code when the token needs a caution with it. */
  caution?: string
}

interface Props extends TokenExport {
  onClose: () => void
}

/** A token on its way out: the code to scan and the text to copy. It's only on the page while
 *  it's open, so the token isn't left in the document, and closing it puts focus back on what
 *  opened it. */
export function ExportDialog({ token, title, subtitle, amount, icon, caution, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const copyButton = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const [mode, setMode] = useState<QRMode>(token.length <= SINGLE_QR_MAX ? 'static' : 'animated')
  const [copy, setCopy] = useState<'idle' | 'copied' | 'blocked'>('idle')

  const both = token.length > ANIMATED_QR_FROM && token.length <= STATIC_QR_LIMIT

  useEffect(() => {
    const el = dialog.current!
    if (!el.open) {
      opener.current = document.activeElement as HTMLElement | null
      el.showModal()
      // The dialog would start on its first control, the close button; start on what it's for.
      copyButton.current?.focus({ preventScroll: true })
    }
    return () => {
      // The browser hands focus back when the dialog closes itself; this covers its removal.
      const back = opener.current
      setTimeout(() => {
        if (back?.isConnected && !document.querySelector('dialog[open]')) back.focus({ preventScroll: true })
      })
    }
  }, [])

  useEffect(() => {
    if (copy !== 'copied') return
    const timer = setTimeout(() => setCopy('idle'), 1600)
    return () => clearTimeout(timer)
  }, [copy])

  // When the browser won't write to the clipboard, the token is laid out selected instead.
  useEffect(() => {
    if (copy === 'blocked') field.current?.select()
  }, [copy])

  const handleCopy = async () => {
    const ok = await copyText(token, dialog.current ?? undefined)
    setCopy(ok ? 'copied' : 'blocked')
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="export-title"
      onClose={onClose}
      // A press on the backdrop lands on the dialog itself; anything inside it lands deeper.
      onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}
      className="arrive m-auto w-[min(400px,calc(100vw-2rem))] max-w-none rounded-[20px] bg-float p-0 text-foreground shadow-[var(--float-shadow)] outline-none"
    >
      <div className="flex flex-col p-5 max-sm:p-4">
        <header className="flex items-center gap-3">
          {icon}
          <div className="min-w-0 flex-1">
            <h2 id="export-title" className="truncate text-[15px] leading-5 font-semibold tracking-[-0.011em]">
              {title}
            </h2>
            {subtitle && <p className="truncate font-mono text-[11px] leading-4 text-muted-foreground">{subtitle}</p>}
          </div>
          <button type="button" className={cn(quietButton, '-mr-1.5 w-8 px-0')} onClick={() => dialog.current?.close()}>
            <X className="size-4" />
            <span className="sr-only">Close</span>
          </button>
        </header>

        <p className="mt-4 text-center text-[32px] leading-[1.1] font-[650] tracking-[-0.035em] tabular-nums">{amount}</p>

        <div className="mx-auto mt-4 rounded-[16px] bg-white p-3.5 shadow-[0_0_0_1px_var(--line)]">
          <TokenQR value={token} size={232} mode={mode} />
        </div>

        <div className="mt-3 flex min-h-7 items-center justify-between gap-3">
          <span className={caption}>
            {token.length.toLocaleString('en')} chars{mode === 'animated' && ' · animated'}
          </span>
          {both && (
            <div role="group" aria-label="QR code" className="inline-flex rounded-full bg-soft p-[3px]">
              {(['static', 'animated'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={mode === option}
                  onClick={() => setMode(option)}
                  className={cn(
                    'h-[22px] rounded-full px-2.5 text-[12px] font-medium capitalize transition-colors duration-100',
                    mode === option ? 'bg-chip text-foreground shadow-[0_0_0_1px_var(--chip-edge),0_1px_2px_rgb(0_0_0/0.08)]' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {option === 'static' ? 'Still' : 'Animated'}
                </button>
              ))}
            </div>
          )}
        </div>
        {token.length > STATIC_QR_LIMIT && (
          <p className="mt-1 text-[12px] text-muted-foreground">Too long for one code, so it plays as a sequence a wallet scans in one go.</p>
        )}

        {caution && (
          <p className="mt-3 flex gap-2 text-[13px] text-text-2">
            <StatusMark level="warn" className="mt-[2px] size-3.5" />
            {caution}
          </p>
        )}

        {copy === 'blocked' && (
          <div className="arrive mt-4">
            <label htmlFor="export-token" className="text-[13px] text-text-2">
              Your browser blocked copying. The token is selected: press Ctrl+C, or ⌘C on a Mac.
            </label>
            <input
              ref={field}
              id="export-token"
              readOnly
              value={token}
              onFocus={(e) => e.currentTarget.select()}
              className="mt-2 h-10 w-full rounded-[10px] border bg-background px-3 font-mono text-[12px] text-foreground outline-none focus:border-foreground focus:shadow-[0_0_0_1px_var(--fg)]"
            />
          </div>
        )}

        <button ref={copyButton} type="button" className={cn(inkButton, 'mt-4 h-11 w-full text-[14px]')} onClick={handleCopy}>
          {copy === 'copied' ? <Check className="size-4" strokeWidth={2.5} /> : <Copy className="size-4" />}
          <span aria-live="polite">{copy === 'copied' ? 'Copied' : 'Copy token'}</span>
        </button>
        <p className="mt-3 text-center text-[12px] text-muted-foreground">Paste or scan it into a Cashu wallet. Whoever holds this token can spend it.</p>
      </div>
    </dialog>
  )
}
