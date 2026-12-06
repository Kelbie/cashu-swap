// The token cleaner and repairer: one field that never leaves the page. Empty, it's the centre of
// a start screen; once a token is found in what was pasted, it docks under the header and the
// result takes the page. Repairs happen here, offline, as the text changes. Asking the mint
// which proofs are spent is a separate step that the person takes (or asks to have taken for
// them), since it tells the mint these proofs are being looked at.
//
// Unlike Debug's field, nothing typed here goes into the address bar: a token is money.

import { ArrowUpRight, ClipboardPaste, FlaskConical, X } from 'lucide-react'
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { StatusMark } from '@/components/status'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { TooltipProvider } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { START_OVER, type ToolProps } from '@/shell/routes'
import { examples } from './examples'
import { checkWithMint } from './mint'
import { displayText, repairToken, type RepairedToken } from './repair'
import { caption, Result, type Check } from './result'

const AUTO_KEY = 'cashu-token:auto-check'

/** A quiet action inside the field. Its target is the field's full height. */
const quiet =
  "relative inline-flex h-9 flex-none items-center justify-center gap-1.5 rounded-full text-[13px] font-medium text-text-2 transition-colors duration-100 before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] hover:bg-pill-hover hover:text-foreground active:bg-pill-press"

/** An example to try, by name. 32px, with a 44px target; a little taller under a finger. */
const chip =
  "relative inline-flex h-8 flex-none items-center gap-1 rounded-full border border-pill-line px-3.5 text-[13px] font-medium whitespace-nowrap text-text-2 transition-colors duration-100 before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] hover:border-muted-ink hover:bg-pill hover:text-foreground active:bg-pill-press pointer-coarse:h-9 pointer-coarse:before:-inset-y-1"

/** What's wrong with the input, in a line or two right under the field. */
function Diagnostic({ level, title, inset, children }: { level: 'warn' | 'fail'; title: string; inset: string; children: ReactNode }) {
  return (
    <div className={cn('arrive mt-3 flex w-full max-w-[760px] gap-2.5 text-[13px]', inset)}>
      <StatusMark level={level} className="mt-px" />
      <div className="min-w-0">
        <p className={cn('font-semibold', level === 'fail' ? 'text-fail' : 'text-warn')}>{title}</p>
        <div className="mt-0.5 text-pretty text-text-2">{children}</div>
      </div>
    </div>
  )
}

/** When the Paste button can't read the clipboard: how to paste by hand, on this device. */
function pasteHint(hint: 'blocked' | 'empty') {
  if (hint === 'empty') return 'There’s no text on the clipboard.'
  if (matchMedia('(pointer: coarse)').matches) return 'This browser keeps the clipboard to itself. Touch and hold the field, then Paste.'
  return `This browser keeps the clipboard to itself. Press ${/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘V' : 'Ctrl+V'} to paste.`
}

function readAuto() {
  try {
    return localStorage.getItem(AUTO_KEY) === '1'
  } catch {
    return false
  }
}

const hostOf = (mint: string) => {
  try {
    return new URL(mint).host
  } catch {
    return mint
  }
}

export default function TokenTool({ active }: ToolProps) {
  const [input, setInput] = useState('')
  const [hint, setHint] = useState<string>()
  const value = useDeferredValue(input.trim())
  const outcome = useMemo(() => (value ? repairToken(value) : undefined), [value])
  const tokens = outcome?.tokens ?? []
  const [picked, setPicked] = useState(0)
  const token: RepairedToken | undefined = tokens[Math.min(picked, tokens.length - 1)]

  // Mint checks, by token. A new paste makes new tokens, so its checks start from nothing.
  const [checks, setChecks] = useState(() => new Map<RepairedToken, Check>())
  const [auto, setAuto] = useState(readAuto)
  const requests = useRef(new Map<RepairedToken, AbortController>())

  const check = useCallback((t: RepairedToken) => {
    requests.current.get(t)?.abort()
    const controller = new AbortController()
    requests.current.set(t, controller)
    setChecks((m) => new Map(m).set(t, { status: 'checking' }))
    checkWithMint(t, { signal: controller.signal })
      .then((report) => !controller.signal.aborted && setChecks((m) => new Map(m).set(t, { status: 'done', report, at: Date.now() })))
      .catch(() => {
        if (controller.signal.aborted) return
        setChecks((m) => {
          const next = new Map(m)
          next.delete(t)
          return next
        })
      })
  }, [])

  useEffect(() => {
    const live = requests.current
    setPicked(0)
    setChecks(new Map())
    return () => {
      for (const c of live.values()) c.abort()
      live.clear()
    }
  }, [outcome])

  // Asked for once, checks run by themselves: for the token on screen, as soon as it's read.
  useEffect(() => {
    if (auto && token && token.mintValid && token.proofs.length > 0 && !checks.has(token)) check(token)
  }, [auto, token, checks, check])

  const rememberAuto = (on: boolean) => {
    setAuto(on)
    try {
      if (on) localStorage.setItem(AUTO_KEY, '1')
      else localStorage.removeItem(AUTO_KEY)
    } catch {
      // No storage: it holds for this visit.
    }
  }

  // The field docks once a token (or something broken that was one) is found, and stays docked
  // while it's edited, until it's empty again. Typing a first character moves nothing.
  const [stuck, setStuck] = useState(false)
  const recognised = tokens.length > 0 || (outcome?.problems.length ?? 0) > 0
  const docked = value !== '' && (stuck || tokens.length > 0)
  useEffect(() => setStuck(docked), [docked])

  const root = useRef<HTMLElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const result = useRef<HTMLElement>(null)
  /** Set by an action whose own button is about to leave the page, so focus has somewhere to go. */
  const focusResult = useRef(false)

  const load = (text: string) => {
    setInput(text)
    setHint(undefined)
  }
  const clear = (focus: boolean) => {
    load('')
    scrollTo({ top: 0 })
    if (focus) field.current?.focus()
  }
  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText()
      if (text.trim()) return load(text)
      setHint(pasteHint('empty'))
    } catch {
      setHint(pasteHint('blocked'))
    }
    field.current?.focus()
  }

  useEffect(() => {
    if (!active) return
    const startOver = (event: Event) => (event as CustomEvent).detail === 'token' && clear(false)
    // A paste anywhere on the page that isn't into a field is a paste into this one.
    const pasted = (event: ClipboardEvent) => {
      if ((event.target as HTMLElement | null)?.closest?.('input, textarea, [contenteditable]')) return
      const text = event.clipboardData?.getData('text/plain')
      if (!text?.trim()) return
      event.preventDefault()
      load(text)
    }
    addEventListener(START_OVER, startOver)
    document.addEventListener('paste', pasted)
    return () => {
      removeEventListener(START_OVER, startOver)
      document.removeEventListener('paste', pasted)
    }
  }, [active])

  // The field slides between its two places rather than jumping.
  const was = useRef<{ docked: boolean; top: number }>(undefined)
  useLayoutEffect(() => {
    const el = bar.current!
    const top = el.offsetTop
    const before = was.current
    was.current = { docked, top }
    if (!active || !before || before.docked === docked || Math.abs(before.top - top) < 2) return
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    el.animate([{ transform: `translateY(${before.top - top}px)` }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
  })
  useEffect(() => {
    if (docked && focusResult.current) result.current?.focus({ preventScroll: true })
    focusResult.current = false
  }, [docked])

  const problems = outcome?.problems ?? []
  const failed = value !== '' && tokens.length === 0 && problems.length > 0
  const lines = value.split('\n').length
  /** Where the field's text starts, for what's written under it. */
  const inset = docked ? 'px-[21px] max-sm:px-[17px]' : 'px-[25px] max-sm:px-[19px]'

  return (
    <TooltipProvider delayDuration={300}>
      <main
        ref={root}
        className={cn(
          'mx-auto flex w-full max-w-[1120px] flex-1 flex-col px-4 sm:px-8',
          // The start screen sits a little above the middle, and grows downwards from there.
          docked ? 'pt-6 pb-10 max-sm:pt-3' : 'items-center pt-[max(2.5rem,calc((100svh_-_30rem)_*_0.42))] pb-6 max-sm:pt-[max(1.75rem,calc((100svh_-_38rem)_*_0.4))]',
        )}
      >
        <h1 className={docked ? 'sr-only' : 'text-center text-[68px] leading-[1.02] font-[650] tracking-[-0.05em] text-balance max-lg:text-[60px] max-sm:text-[44px]'}>Clean up a Cashu token.</h1>
        {!docked && (
          <p className="mt-5 max-w-[50ch] text-center text-[17px] leading-[1.5] text-balance text-muted-foreground max-sm:mt-4">Repair a token that won’t paste, strip its spent proofs, and get a clean one back.</p>
        )}

        {/* The one field, in both places. A textarea kept to a single row, so what's pasted is
            kept exactly, line breaks and all. */}
        <div
          ref={bar}
          onClick={(e) => !(e.target as HTMLElement).closest('button') && field.current?.focus()}
          className={cn(
            'relative flex w-full flex-none cursor-text items-center gap-1 rounded-full border bg-pill transition-[border-color,box-shadow] duration-150 has-[textarea:focus-visible]:border-foreground max-sm:gap-0.5',
            failed ? 'border-fail has-[textarea:focus-visible]:border-fail' : 'border-pill-line [&:not(:has(textarea:focus-visible)):hover]:border-muted-ink/50',
            docked
              ? 'h-12 pr-[5px] pl-5 shadow-[0_1px_2px_rgb(0_0_0/0.04)] has-[textarea:focus-visible]:shadow-[0_0_0_1px_var(--fg)] max-sm:pl-4'
              : 'mt-9 h-[60px] max-w-[760px] pr-[7px] pl-6 shadow-[0_1px_2px_rgb(0_0_0/0.04),0_14px_32px_-18px_rgb(0_0_0/0.18)] has-[textarea:focus-visible]:shadow-[0_0_0_1px_var(--fg),0_14px_32px_-18px_rgb(0_0_0/0.18)] max-sm:mt-7 max-sm:h-[54px] max-sm:pl-[18px]',
            failed && 'has-[textarea:focus-visible]:shadow-[0_0_0_1px_var(--fail)]',
          )}
        >
          <label htmlFor="token" className="sr-only">
            Cashu token to clean
          </label>
          <textarea
            ref={field}
            id="token"
            rows={1}
            wrap="off"
            value={input}
            onChange={(e) => load(e.target.value)}
            // Return has nothing to submit, and a new line would push the text out of its one row.
            onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.preventDefault()}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            placeholder="Paste a token: cashuB…, cashuA…, a link or a 🥜"
            aria-invalid={failed || undefined}
            aria-describedby="token-status"
            className={cn(
              'h-6 min-w-0 flex-1 resize-none overflow-x-auto overflow-y-hidden bg-transparent p-0 font-mono whitespace-pre text-foreground outline-none [scrollbar-width:none] placeholder:font-sans placeholder:text-ellipsis placeholder:text-muted-foreground',
              // A long value fades out at the end rather than being cut, until it's being edited.
              '[&:not(:focus,:placeholder-shown)]:[mask-image:linear-gradient(to_right,#000_calc(100%_-_28px),transparent)]',
              // 16px under a finger, so iOS doesn't zoom the page when the field is touched.
              docked ? 'text-[13px]/6 placeholder:text-[14px] pointer-coarse:text-[16px]/6' : 'text-[15px]/6 placeholder:text-[16px] max-sm:placeholder:text-[14px] pointer-coarse:text-[16px]/6',
            )}
          />
          {docked && (
            <span className="mr-1 ml-2 flex-none font-mono text-[11px] whitespace-nowrap text-muted-foreground tabular-nums max-lg:hidden">
              {lines > 1 && `${lines} lines · `}
              {value.length.toLocaleString('en')} chars
            </span>
          )}
          {input !== '' && (
            <button type="button" className={cn(quiet, docked ? 'px-3 max-sm:w-9 max-sm:px-0' : 'w-9')} onClick={() => clear(true)}>
              <X className="size-4" aria-hidden="true" />
              <span className={docked ? 'max-sm:sr-only' : 'sr-only'}>Clear</span>
            </button>
          )}
          {docked && <ExamplesMenu onPick={load} />}
          <button
            type="button"
            onClick={paste}
            className={cn(
              "relative inline-flex flex-none items-center justify-center rounded-full bg-foreground font-semibold text-background transition-[opacity,scale] duration-100 before:absolute before:-inset-x-1 before:-inset-y-1.5 before:content-[''] hover:opacity-88 active:scale-[0.97] active:bg-primary-press active:opacity-100 motion-reduce:transition-none",
              docked ? 'ml-1 h-9 gap-1.5 px-4 text-[13px] max-sm:px-3.5' : 'ml-1 h-11 gap-2 px-5 text-[14px] max-sm:ml-0 max-sm:h-[38px] max-sm:px-4',
            )}
          >
            <ClipboardPaste className={cn('flex-none', docked ? 'size-3.5 max-sm:hidden' : 'size-4 max-sm:hidden')} aria-hidden="true" />
            Paste
          </button>
        </div>

        <div id="token-status" aria-live="polite" className={cn('flex w-full flex-col', !docked && 'items-center')}>
          {hint && <p className={cn('arrive mt-2.5 w-full max-w-[760px] text-[12px] text-muted-foreground', inset)}>{hint}</p>}
          {value && !recognised && (
            <Diagnostic level="warn" title="No Cashu token in this" inset={inset}>
              {outcome?.requests.length ? (
                <>
                  It’s a Cashu payment request, which asks for a payment rather than carrying one.{' '}
                  <a className="inline-flex items-center gap-0.5 font-medium text-foreground underline decoration-pill-line underline-offset-4 hover:decoration-foreground" href={`/debug#${encodeURIComponent(outcome.requests[0]!)}`}>
                    Inspect it in Debug
                    <ArrowUpRight className="size-3.5" aria-hidden="true" />
                  </a>
                </>
              ) : (
                'A token starts with cashuA or cashuB. It can be inside a link, a message or a 🥜; it can’t be an invoice or an address.'
              )}
            </Diagnostic>
          )}
          {/* With no token to show, what's broken is said here; with one, it's said beside it. */}
          {tokens.length === 0 &&
            problems.map((p, i) => (
              <Diagnostic key={i} level="fail" title={p.title} inset={inset}>
                {p.detail}
              </Diagnostic>
            ))}
        </div>

        {!docked && (
          <div className="mt-3.5 flex w-full max-w-[760px] flex-wrap items-center justify-center gap-2">
            <span className="mr-0.5 text-[13px] text-muted-foreground">Try</span>
            {examples.map((e) => (
              <button
                key={e.label}
                type="button"
                className={chip}
                onClick={() => {
                  focusResult.current = true
                  load(e.value)
                }}
              >
                {e.label}
              </button>
            ))}
          </div>
        )}
        {!docked && (
          <p className={cn(caption, 'mt-[26px] flex flex-wrap justify-center gap-x-[1.2em] gap-y-1 text-[10.5px]/4 whitespace-nowrap')}>
            <span>Repaired locally</span>
            <span aria-hidden="true">·</span>
            <span className="max-sm:order-last max-sm:basis-full max-sm:text-center">Secrets never altered</span>
            <span aria-hidden="true" className="max-sm:hidden">
              ·
            </span>
            <span>NUT-07 spent check</span>
          </p>
        )}

        {docked && (
          <section ref={result} tabIndex={-1} aria-label="Result" className="mt-8 outline-none max-sm:mt-6">
            {tokens.length > 1 && (
              <div className="arrive mb-7 flex flex-wrap items-center gap-x-3 gap-y-2">
                <p className="text-[13px] text-text-2">
                  <span className="font-semibold text-foreground">{tokens.length} tokens</span> in what you pasted, one per mint:
                </p>
                <div role="tablist" aria-label="Tokens" className="inline-flex max-w-full flex-wrap rounded-[14px] bg-soft p-[3px]">
                  {tokens.map((t, i) => (
                    <button
                      key={i}
                      type="button"
                      role="tab"
                      aria-selected={i === picked}
                      onClick={() => setPicked(i)}
                      className={cn(
                        'inline-flex h-8 items-center gap-2 rounded-full px-3.5 text-[13px] font-medium whitespace-nowrap transition-colors duration-100 pointer-coarse:h-9',
                        i === picked ? 'bg-chip text-foreground shadow-[0_0_0_1px_var(--chip-edge),0_1px_2px_rgb(0_0_0/0.08)]' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {displayText(hostOf(t.mint))}
                      <span className="font-normal text-muted-foreground tabular-nums">
                        {t.amount.toLocaleString('en')} {displayText(t.unit)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {token && (
              <div key={picked} className="arrive">
                <Result token={token} check={checks.get(token)} onCheck={() => check(token)} auto={auto} onAuto={rememberAuto} />
              </div>
            )}
            {tokens.length > 0 && problems.length > 0 && (
              <div className="mt-6 grid gap-2.5 border-t pt-5">
                <p className={caption}>Also in what you pasted</p>
                {problems.map((p, i) => (
                  <p key={i} className="flex gap-2.5 text-[13px]">
                    <StatusMark level="fail" className="mt-px" />
                    <span className="text-pretty text-text-2">
                      <span className="font-semibold text-fail">{p.title}.</span> {p.detail}
                    </span>
                  </p>
                ))}
              </div>
            )}
          </section>
        )}
      </main>
    </TooltipProvider>
  )
}

/** Every example, from the docked field. */
function ExamplesMenu({ onPick }: { onPick: (value: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className={cn(quiet, 'px-3 data-[state=open]:bg-pill-hover data-[state=open]:text-foreground max-sm:w-9 max-sm:px-0')}>
          <FlaskConical className="size-4 sm:hidden" aria-hidden="true" />
          <span className="max-sm:sr-only">Examples</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={12} className="w-[min(20rem,calc(100vw-2rem))] p-1.5">
        <p className={cn(caption, 'px-2.5 pt-2 pb-1.5')}>Examples · test vectors, no value</p>
        {examples.map((e) => (
          <button
            key={e.label}
            type="button"
            className="flex min-h-9 w-full items-center gap-3 rounded-[8px] px-2.5 py-1.5 text-left text-[13px] -outline-offset-2 hover:bg-accent active:bg-pill-press pointer-coarse:min-h-11"
            onClick={() => {
              onPick(e.value)
              setOpen(false)
            }}
          >
            {e.label}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  )
}
