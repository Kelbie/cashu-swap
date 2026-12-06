import { useMemo, useRef, useState } from 'react'
import { ArrowLeftRight, Bitcoin, ChevronRight, ClipboardPaste, Loader2, Zap } from 'lucide-react'
import { Button } from '@/tools/swap/components/ui/button'
import { Input } from '@/tools/swap/components/ui/input'
import { Label } from '@/tools/swap/components/ui/label'
import { cn } from '@/tools/swap/lib/utils'
import { parseBitcoin, parseLightning, type Destination } from '@/tools/swap/lib/destination'
import { checkLimit, depositNeeded, legsFor, payoutRange } from '@/tools/swap/lib/fees'
import { blocksLabel, compactSats, sats, speedName } from '@/tools/swap/lib/format'
import { pickProvider } from '@/tools/swap/lib/pick'
import { describeDestination } from '@/tools/swap/lib/destination'
import type { Direction, ProviderInfo } from '@/tools/swap/lib/provider'
import { quoteSwap, startSwap, type FeeChoice, type SwapQuote } from '@/tools/swap/engine/swaps'
import { useApp } from '@/tools/swap/store/app'
import { useDiscovery } from '@/tools/swap/store/discovery'
import { ProviderAvatar, ProviderPicker } from './ProviderPicker'

const canPaste = typeof navigator !== 'undefined' && !!navigator.clipboard?.readText

// Five common sizes plus Custom keeps the choice within working-memory limits.
const QUICK_AMOUNTS = [10_000, 50_000, 100_000, 250_000, 1_000_000]

const RAILS = {
  'ln-to-chain': { from: 'Lightning', to: 'On-chain', FromIcon: Zap, ToIcon: Bitcoin },
  'chain-to-ln': { from: 'On-chain', to: 'Lightning', FromIcon: Bitcoin, ToIcon: Zap },
} as const

export function SwapForm({ onStarted }: { onStarted: (id: string) => void }) {
  const providersMap = useApp((s) => s.providers)
  const pinned = useApp((s) => s.pinnedProvider)
  const providers = useMemo(() => Object.values(providersMap), [providersMap])

  const [direction, setDirection] = useState<Direction>('ln-to-chain')
  // A first swap defaults to a small amount: cheaper to try, and less at stake with a new provider.
  const isFirstSwap = useApp((s) => s.swaps.length === 0)
  const [amount, setAmount] = useState<number | null>(() => (useApp.getState().swaps.length === 0 ? 10_000 : 50_000))
  const [custom, setCustom] = useState('')
  const [destInput, setDestInput] = useState('')
  const [turns, setTurns] = useState(0)
  const [picking, setPicking] = useState(false)
  const [quote, setQuote] = useState<SwapQuote | null>(null)
  const [choice, setChoice] = useState<FeeChoice | null>(null)
  const [busy, setBusy] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const destRef = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)

  const rails = RAILS[direction]
  const destination: Destination | null = destInput.trim()
    ? direction === 'ln-to-chain'
      ? parseBitcoin(destInput)
      : parseLightning(destInput)
    : null
  const invoiceAmount = destination?.kind === 'invoice' ? destination.amount : null
  const effectiveAmount = invoiceAmount ?? amount
  const discovered = useDiscovery((s) => s.found)
  // Grey out quick amounts nobody can serve, counting providers we could pick next as well as saved ones.
  const range = useMemo(() => {
    const ranges = [...providers.filter((p) => p.enabled), ...discovered].map((p) => payoutRange(p.caps, direction))
    if (!ranges.length) return null
    return { min: Math.min(...ranges.map((r) => r.min)), max: Math.max(...ranges.map((r) => r.max)) }
  }, [providers, discovered, direction])
  const provider = pickProvider(providers, pinned, direction, effectiveAmount)
  const providerRange = provider ? payoutRange(provider.caps, direction) : null
  const limitProblem = effectiveAmount && range ? checkLimit(effectiveAmount, range) : null

  const destError = (() => {
    if (!destInput.trim()) return null
    if (!destination) return direction === 'ln-to-chain' ? "That doesn't look like a Bitcoin address." : "That doesn't look like a Lightning invoice or address."
    if (destination.kind === 'invoice') {
      if (destination.amount === null) return 'Use an invoice with an amount, or a lightning address.'
      if (destination.expiresAt < Date.now() + 10 * 60_000)
        return 'This invoice expires too soon. On-chain deposits need time to confirm — use a lightning address or a longer invoice.'
    }
    return null
  })()

  const switchDirection = () => {
    setAttempted(false)
    setDirection((d) => (d === 'ln-to-chain' ? 'chain-to-ln' : 'ln-to-chain'))
    setTurns((t) => t + 1)
    setDestInput('')
    resetQuote()
  }
  const resetQuote = () => {
    setPicking(false)
    setQuote(null)
    setChoice(null)
    setError(null)
  }

  async function getQuote(chosen: ProviderInfo | null = provider) {
    if (!destination || !effectiveAmount) return
    if (!chosen) {
      setPicking(true)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const q = await quoteSwap(chosen, direction, effectiveAmount, destination)
      setPicking(false)
      setQuote(q)
      setChoice(q.choices.find((c) => speedName(c.blocks) === 'Standard') ?? q.choices[0])
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function start() {
    if (!quote || !choice) return
    setBusy(true)
    setError(null)
    try {
      const swap = await startSwap(quote, choice)
      onStarted(swap.id)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  if (picking && effectiveAmount) {
    return busy ? (
      <div key="quoting" className="step-enter text-muted-foreground flex flex-col items-center gap-3 py-16 text-sm" aria-live="polite">
        <Loader2 className="animate-spin" aria-hidden />
        Getting a quote…
      </div>
    ) : (
      <div key="picker" className="step-enter space-y-3">
        <ProviderPicker
          direction={direction}
          amount={effectiveAmount}
          current={provider?.url ?? null}
          onPicked={(info) => void getQuote(info)}
          onBack={() => setPicking(false)}
        />
        {error && <p className="text-destructive text-sm" role="alert">{error}</p>}
      </div>
    )
  }

  if (quote && choice) {
    const ppk = quote.provider.caps.inputFeePpk
    const deposit = depositNeeded(quote.payout, choice.reserve, ppk)
    const providerFee = deposit - quote.payout - choice.reserve
    const depositProblem = checkLimit(deposit, legsFor(quote.provider.caps, direction).deposit)
    return (
      <div key="review" className="step-enter space-y-5">
        <div className="space-y-0.5">
          <h2 className="text-base font-semibold">Review your swap</h2>
          <p className="text-muted-foreground text-sm">
            {rails.from} → {rails.to}
          </p>
        </div>
        {quote.choices.length > 1 && (
          <div className="space-y-2">
            <Label className="text-muted-foreground">Delivery speed</Label>
            <div className="grid grid-cols-3 gap-2">
              {quote.choices.slice(0, 3).map((c) => (
                <button
                  key={c.feeIndex}
                  onClick={() => setChoice(c)}
                  className={cn(
                    'rounded-xl border px-3 py-2.5 text-left transition-colors',
                    c.feeIndex === choice.feeIndex ? 'border-cashew bg-cashew-soft' : 'hover:bg-muted',
                  )}
                >
                  <div className="text-sm font-medium">{speedName(c.blocks)}</div>
                  <div className="text-muted-foreground text-xs">{blocksLabel(c.blocks)}</div>
                  <div className="tabular mt-1 text-xs">{sats(c.reserve)}</div>
                </button>
              ))}
            </div>
          </div>
        )}

        <dl className="bg-muted/60 space-y-2 rounded-xl p-4 text-sm">
          <Row label={`You send (${rails.from})`} value={sats(deposit)} strong />
          <Row label={direction === 'ln-to-chain' ? 'Mining fee (max)' : 'Routing fee (max)'} value={sats(choice.reserve)} />
          {providerFee > 0 && <Row label="Provider fee (max)" value={sats(providerFee)} />}
          <div className="border-border/70 border-t" />
          <Row label={`Arrives (${rails.to})`} value={sats(quote.payout)} strong />
        </dl>
        <dl className="space-y-2 px-4 text-sm">
          <Row label="To" value={describeDestination(quote.destination)} mono />
          <Row label="Provider" value={quote.provider.name} />
        </dl>
        <p className="text-muted-foreground px-4 text-xs leading-relaxed">
          Fees are worst-case. Whatever isn't used stays in your spare balance for the next swap.
          {direction === 'chain-to-ln' && ` Your deposit needs ${quote.provider.caps.confirmations} confirmation${quote.provider.caps.confirmations === 1 ? '' : 's'} before the payout goes out.`}
        </p>
        {direction === 'chain-to-ln' && (
          <p className="bg-cashew-soft text-accent-foreground mx-0 rounded-xl px-4 py-2.5 text-xs leading-relaxed" role="note">
            A Bitcoin address can't enforce an amount. Sending the wrong amount, or sending late, can lose funds, so you'll see the exact rules before the address is shown.
          </p>
        )}
        {depositProblem && (
          <p className="text-destructive text-sm">
            With fees, the deposit is {depositProblem.kind === 'above' ? 'above' : 'below'} this provider's {rails.from.toLowerCase()} limit of{' '}
            {sats(depositProblem.limit)}. Try a {depositProblem.kind === 'above' ? 'smaller' : 'larger'} amount.
          </p>
        )}
        {error && <p className="text-destructive text-sm">{error}</p>}
        <div className="flex gap-2">
          <Button variant="outline" size="lg" className="h-11 flex-1" onClick={resetQuote} disabled={busy}>
            Back
          </Button>
          <Button size="lg" className="h-11 flex-[2]" onClick={start} disabled={busy || !!depositProblem}>
            {busy && <Loader2 className="animate-spin" aria-hidden />}
            {busy ? 'Starting…' : 'Start swap'}
          </Button>
        </div>
      </div>
    )
  }

  const canQuote = !!destination && !destError && !!effectiveAmount && !limitProblem
  const shownDestError =
    destError ?? (attempted && !destInput.trim() ? (direction === 'ln-to-chain' ? 'Enter the Bitcoin address to receive at.' : 'Enter the invoice or lightning address to receive at.') : null)
  const amountMissing = attempted && !effectiveAmount

  return (
    <form
      key="form"
      className="step-enter space-y-5"
      onSubmit={(e) => {
        e.preventDefault()
        if (busy) return
        if (!canQuote) {
          // Keep the button enabled and explain inline, rather than a silent disabled state.
          setAttempted(true)
          if (!destination || destError) destRef.current?.focus()
          return
        }
        void getQuote()
      }}
    >
      <div className="flex items-center gap-2">
        <RailPill key={`from-${direction}`} icon={<rails.FromIcon className="size-4" aria-hidden />} label={rails.from} hint="You send" />
        <Button
          type="button"
          variant="outline"
          size="icon-lg"
          className="size-10 shrink-0 rounded-full"
          onClick={switchDirection}
          aria-label="Switch direction"
          title="Switch direction"
        >
          <ArrowLeftRight
            aria-hidden
            className="transition-[rotate] duration-300 ease-[var(--ease-in-out-strong)]"
            style={{ rotate: `${turns * 180}deg` }}
          />
        </Button>
        <RailPill key={`to-${direction}`} icon={<rails.ToIcon className="size-4" aria-hidden />} label={rails.to} hint="You receive" />
      </div>

      <div className="space-y-2" role="group" aria-labelledby="amount-label">
        <Label id="amount-label" className="text-muted-foreground">
          Amount to receive
        </Label>
        {invoiceAmount !== null ? (
          <div className="bg-muted/60 tabular rounded-xl px-4 py-3 text-sm">
            {sats(invoiceAmount)} <span className="text-muted-foreground">· set by the invoice</span>
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-2">
            {QUICK_AMOUNTS.map((a) => {
              const outOfRange = range ? a < range.min || a > range.max : false
              const active = amount === a && !custom
              return (
                <Button
                  key={a}
                  type="button"
                  variant={active ? 'default' : 'outline'}
                  aria-pressed={active}
                  className="tabular h-10"
                  disabled={outOfRange}
                  title={outOfRange ? 'No provider handles this amount' : undefined}
                  onClick={() => {
                    setAmount(a)
                    setCustom('')
                    resetQuote()
                  }}
                >
                  {compactSats(a)}
                </Button>
              )
            })}
            <div className="relative">
              <Input
                inputMode="numeric"
                name="custom-amount"
                aria-label="Custom amount in sats"
                placeholder="Custom"
                autoComplete="off"
                className={cn('tabular h-10 text-center', custom && 'border-primary pr-9 font-medium')}
                value={custom ? Number(custom).toLocaleString() : ''}
                onChange={(e) => {
                  const v = e.target.value.replace(/[^\d]/g, '').slice(0, 9)
                  setCustom(v)
                  setAmount(v ? Number(v) : null)
                  resetQuote()
                }}
              />
              {custom && (
                <span className="text-muted-foreground pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-xs">sats</span>
              )}
            </div>
          </div>
        )}
        {isFirstSwap && !amountMissing && !limitProblem && invoiceAmount === null && (
          <p className="text-muted-foreground text-xs">First swap? Starting small is a good way to try it out.</p>
        )}
        {amountMissing && (
          <p className="text-destructive text-xs" role="alert">
            Pick an amount or type one in.
          </p>
        )}
        {limitProblem && range && (
          <p className="text-destructive text-xs" role="alert">
            Providers can swap {compactSats(range.min)}–{compactSats(range.max)} sats this way.
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="dest" className="text-muted-foreground">
          {direction === 'ln-to-chain' ? 'Your Bitcoin address' : 'Lightning invoice or address'}
        </Label>
        <div className="relative">
          <Input
            ref={destRef}
            id="dest"
            name="destination"
            className="h-11 pr-16 font-mono text-sm"
            placeholder={direction === 'ln-to-chain' ? 'bc1q…' : 'lnbc… or you@wallet.com'}
            value={destInput}
            onChange={(e) => {
              setDestInput(e.target.value)
              resetQuote()
            }}
            aria-invalid={!!shownDestError}
            aria-describedby={shownDestError ? 'dest-error' : undefined}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
          />
          {!destInput && canPaste && (
            // The wrapper owns the positioning, so nothing on the button (like its hit-area helper) can move it.
            <span className="absolute inset-y-0 right-1.5 flex items-center">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground h-8"
              onClick={async () => {
                try {
                  const text = (await navigator.clipboard.readText()).trim()
                  if (text) {
                    setDestInput(text)
                    resetQuote()
                  }
                } catch {
                  destRef.current?.focus()
                }
              }}
            >
              <ClipboardPaste aria-hidden /> Paste
            </Button>
            </span>
          )}
        </div>
        {shownDestError && (
          <p id="dest-error" className="text-destructive text-xs text-pretty" role="alert">
            {shownDestError}
          </p>
        )}
      </div>

      {provider && effectiveAmount ? (
        <button
          type="button"
          onClick={() => setPicking(true)}
          className="hover:bg-muted/70 -mx-2 flex w-[calc(100%+1rem)] items-center gap-2.5 min-h-10 rounded-lg px-2 py-2 text-left text-xs transition-colors"
        >
          <ProviderAvatar info={provider} className="size-5 text-[10px]" />
          <span className="text-muted-foreground min-w-0 flex-1 truncate">
            Via <span className="text-foreground font-medium">{provider.name}</span>
            {providerRange && ` · ${compactSats(providerRange.min)}–${compactSats(providerRange.max)}`}
          </span>
          <span className="text-muted-foreground inline-flex items-center">
            Change <ChevronRight className="size-3.5" aria-hidden />
          </span>
        </button>
      ) : (
        <p className="text-muted-foreground text-xs">You'll choose a swap provider next.</p>
      )}

      {error && (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      )}
      <Button type="submit" size="lg" className="h-11 w-full" disabled={busy}>
        {busy && <Loader2 className="animate-spin" aria-hidden />}
        {busy ? 'Getting quote…' : 'Get quote'}
      </Button>
    </form>
  )
}

function RailPill({ icon, label, hint }: { icon: React.ReactNode; label: string; hint: string }) {
  return (
    <div className="step-enter bg-muted/60 flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-3 py-2.5">
      <span className="bg-background text-cashew grid size-8 shrink-0 place-items-center rounded-full shadow-xs max-[379px]:hidden">{icon}</span>
      <div className="min-w-0 leading-tight">
        <div className="text-sm font-medium">{label}</div>
        <div className="text-muted-foreground text-xs">{hint}</div>
      </div>
    </div>
  )
}

function Row({ label, value, strong, mono }: { label: string; value: string; strong?: boolean; mono?: boolean }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-muted-foreground shrink-0">{label}</dt>
      <dd className={cn('tabular min-w-0 truncate', strong && 'font-semibold', mono && 'font-mono text-xs leading-5')}>{value}</dd>
    </div>
  )
}
