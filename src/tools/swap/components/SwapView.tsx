import { useEffect, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { AlertTriangle, Check, ChevronRight, ExternalLink, Loader2, Plus, RefreshCw, Wallet } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/tools/swap/components/ui/badge'
import { confirmAction } from '@/tools/swap/components/Confirm'
import { Button } from '@/tools/swap/components/ui/button'
import { Input } from '@/tools/swap/components/ui/input'
import { copyText } from '@/lib/copy'
import { cn } from '@/tools/swap/lib/utils'
import { bip321Uri } from '@/tools/swap/lib/bip321'
import { describeDestination, parseLightning } from '@/tools/swap/lib/destination'
import { host, sats, timeLeft } from '@/tools/swap/lib/format'
import {
  cancelSwap,
  acknowledgeDepositRules,
  checkDeposits,
  payoutWhatsThere,
  renewDeposit,
  replaceDestination,
  topUp,
  tryPayout,
} from '@/tools/swap/engine/swaps'
import { useApp, type Swap } from '@/tools/swap/store/app'
import { Art } from './Art'
import { CopyButton } from './CopyButton'
import { MempoolPanel } from './MempoolPanel'

function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}

export function StatusBadge({ swap }: { swap: Swap }) {
  const map = {
    awaiting_deposit: ['Waiting for deposit', 'bg-cashew-soft text-accent-foreground'],
    paying: ['Delivering', 'bg-cashew-soft text-accent-foreground'],
    complete: ['Delivered', 'bg-success/10 text-success'],
    needs_attention: ['Needs a tap', 'bg-destructive/10 text-destructive'],
    cancelled: ['Cancelled', 'bg-muted text-muted-foreground'],
  } as const
  const [label, cls] = map[swap.status]
  return <Badge className={cn('border-0 font-medium', cls)}>{label}</Badge>
}

async function copy(text: string, what: string) {
  if (await copyText(text)) toast.success(`${what} copied`)
  else toast.error(`Couldn’t copy ${what.toLowerCase()}`)
}

export function SwapView({ swapId, onNew }: { swapId: string; onNew: () => void }) {
  const swap = useApp((s) => s.swaps.find((w) => w.id === swapId))
  const now = useNow()
  const [busy, setBusy] = useState(false)

  if (!swap) return null

  const run = async (fn: () => Promise<void> | void) => {
    setBusy(true)
    try {
      await fn()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const fromLn = swap.direction === 'ln-to-chain'
  const fromSpare = swap.deposits.length === 0
  const deposit = swap.deposits.at(-1)
  const remaining = Math.max(0, swap.needed - swap.funded)
  const steps = fromSpare
    ? ['Deliver', 'Done']
    : fromLn
      ? ['Pay invoice', 'Deliver', 'Done']
      : ['Send bitcoin', 'Confirm', 'Deliver', 'Done']
  const toLabel = swap.destination.kind === 'bitcoin-address' ? 'On-chain' : 'Lightning'
  const routeLabel = fromSpare ? `Spare balance → ${toLabel}` : fromLn ? 'Lightning → On-chain' : 'On-chain → Lightning'
  const stepIndex = (() => {
    if (swap.status === 'complete') return steps.length - 1
    if (swap.status === 'paying') return steps.length - 2
    if (fromSpare) return 0
    if (!fromLn && swap.funded === 0 && swap.status === 'awaiting_deposit') return 0
    if (!fromLn) return swap.funded >= swap.needed ? 2 : 1
    return swap.funded >= swap.needed ? 1 : 0
  })()

  return (
    <div key={swap.id} className="step-enter space-y-5">
      <div className="flex flex-wrap-reverse items-start justify-between gap-x-3 gap-y-2">
        <div className="min-w-0">
          <div className="text-muted-foreground text-xs">{routeLabel}</div>
          <div className="tabular text-2xl font-semibold tracking-tight whitespace-nowrap">{sats(swap.payout)}</div>
          <div className="text-muted-foreground font-mono text-xs">to {describeDestination(swap.destination)}</div>
        </div>
        <StatusBadge swap={swap} />
      </div>

      <ol className="flex items-center gap-1.5">
        {steps.map((label, i) => (
          <li key={label} className="flex flex-1 flex-col gap-1.5">
            <div className={cn('h-1 rounded-full', i <= stepIndex ? (swap.status === 'cancelled' ? 'bg-muted-foreground/30' : 'bg-cashew') : 'bg-muted')} />
            <span className={cn('text-xs', i === stepIndex ? 'text-foreground font-medium' : 'text-muted-foreground')}>
              {label}
            </span>
          </li>
        ))}
      </ol>

      {swap.status === 'awaiting_deposit' && deposit && (
        <DepositPanel swap={swap} remaining={remaining} now={now} busy={busy} run={run} />
      )}

      {swap.status === 'paying' && (
        <div className="step-enter bg-muted/60 flex items-center gap-4 rounded-xl p-4 text-sm" aria-live="polite">
          <Art name="waiting" size={64} />
          <div className="space-y-0.5">
            <div className="flex items-center gap-2 font-medium">
              <Loader2 className="text-cashew size-4 animate-spin" aria-hidden />
              Swapping your sats
            </div>
            <div className="text-muted-foreground text-xs text-pretty">
              {toLabel === 'On-chain'
                ? 'The provider is broadcasting your transaction. Confirmation can take a while; you can close this page and come back.'
                : 'Routing the Lightning payment. Usually just seconds.'}
            </div>
          </div>
        </div>
      )}

      {swap.status === 'complete' && <CompletePanel swap={swap} />}

      {swap.status === 'needs_attention' && swap.attention && <AttentionPanel swap={swap} busy={busy} run={run} />}

      {swap.status === 'cancelled' && (
        <p className="text-muted-foreground text-sm">
          This swap was cancelled.{swap.funded > 0 && ` The ${sats(swap.funded)} it received are in your spare balance.`}
        </p>
      )}

      <div className="flex items-center justify-between gap-2">
        <Button variant={swap.status === 'complete' || swap.status === 'cancelled' ? 'outline' : 'ghost'} className="h-10" onClick={onNew}>
          <Plus aria-hidden /> New swap
        </Button>
        {(swap.status === 'awaiting_deposit' || swap.status === 'needs_attention') && (
          <Button
            variant="ghost"
            className="text-muted-foreground h-10"
            disabled={busy}
            onClick={async () => {
              const ok = await confirmAction({
                title: 'Cancel this swap?',
                description:
                  swap.funded > 0
                    ? `The ${sats(swap.funded)} already received move to your spare balance.`
                    : "Don't send anything to the deposit address after cancelling.",
                confirmLabel: 'Cancel swap',
                destructive: true,
              })
              if (ok) cancelSwap(swap.id)
            }}
          >
            Cancel swap
          </Button>
        )}
      </div>

      <details className="group text-muted-foreground text-xs">
        <summary className="hover:text-foreground flex w-fit cursor-pointer list-none min-h-10 items-center gap-1 rounded py-2 pr-2 select-none [&::-webkit-details-marker]:hidden">
          <ChevronRight className="size-3.5 transition-[rotate] duration-150 group-open:rotate-90" aria-hidden />
          Details
        </summary>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <dt>Provider</dt>
          <dd className="text-foreground truncate">{host(swap.providerUrl)}</dd>
          <dt>Received</dt>
          <dd className="text-foreground tabular">
            {sats(swap.funded)} of {sats(swap.needed)}
          </dd>
        </dl>
        <ol className="border-border mt-3 ml-1.5 space-y-2 border-l pl-4">
          {swap.log.map((e, i) => (
            <li key={i} className="relative">
              <span
                aria-hidden
                className={cn(
                  'ring-card absolute top-1 -left-[21px] size-2 rounded-full ring-2',
                  i === swap.log.length - 1 ? 'bg-cashew' : 'bg-border',
                )}
              />
              <span className={cn(i === swap.log.length - 1 && 'text-foreground')}>{e.text}</span>
              <span className="tabular ml-2">{timeOfDay.format(e.at)}</span>
            </li>
          ))}
        </ol>
      </details>
    </div>
  )
}

type Run = (fn: () => Promise<void> | void) => Promise<void>

function DepositPanel({ swap, remaining, now, busy, run }: { swap: Swap; remaining: number; now: number; busy: boolean; run: Run }) {
  const deposit = swap.deposits.at(-1)!
  const isLn = deposit.method === 'bolt11'
  const expired = deposit.expiresAt !== null && deposit.expiresAt < now
  const provider = useApp((s) => s.providers[swap.providerUrl])
  const toSend = isLn ? deposit.amount : remaining
  const limits = provider?.caps.mintOnchain
  const minPerTx = limits?.min ?? 1
  const maxPerTx = limits && limits.max < Number.MAX_SAFE_INTEGER ? limits.max : null
  const qrValue = isLn
    ? `lightning:${deposit.request.toUpperCase()}`
    : bip321Uri(deposit.request, {
        sats: toSend,
        label: 'Cashu Swap',
        message: `Swap deposit: send exactly ${toSend.toLocaleString('en-US')} sats`,
      })

  if (!isLn && expired) {
    return (
      <div className="border-destructive/20 bg-destructive/5 space-y-3 rounded-xl border p-4 text-sm" role="alert">
        <div className="flex gap-2.5">
          <AlertTriangle className="text-destructive mt-0.5 size-4 shrink-0" aria-hidden />
          <p>
            <span className="font-medium">This deposit address has expired. Don't send to it.</span> Payments the provider sees from now on
            won't be credited. Anything already broadcast before {timeOfDay.format(deposit.expiresAt!)} still counts.
          </p>
        </div>
        {remaining > 0 && (
          <Button className="h-10 w-full" disabled={busy} onClick={() => run(() => renewDeposit(swap.id))}>
            {busy && <Loader2 className="animate-spin" aria-hidden />} Get a new address
          </Button>
        )}
      </div>
    )
  }

  if (!isLn && !swap.depositAckAt) {
    return (
      <OnchainRules
        toSend={toSend}
        minPerTx={minPerTx}
        maxPerTx={maxPerTx}
        expiresAt={deposit.expiresAt}
        confirmations={provider?.caps.confirmations ?? 1}
        onAccept={() => acknowledgeDepositRules(swap.id)}
      />
    )
  }

  if (isLn && expired) {
    return (
      <div className="bg-muted/60 space-y-3 rounded-xl p-4 text-sm">
        <p>This invoice expired before it was paid. Nothing was sent.</p>
        <Button className="h-10 w-full" disabled={busy} onClick={() => run(() => renewDeposit(swap.id))}>
          {busy && <Loader2 className="animate-spin" />} Get a fresh invoice
        </Button>
      </div>
    )
  }

  const label = isLn ? 'invoice' : 'address'
  return (
    <div key={deposit.quoteId} className="step-enter space-y-4">
      <div className="flex flex-col items-center gap-3">
        <button
          className="rounded-2xl bg-white p-3 shadow-[0_0_0_1px_oklch(0_0_0/0.08),0_2px_8px_-2px_oklch(0_0_0/0.08)] transition-[scale] duration-150 active:scale-[0.98]"
          onClick={() => copy(deposit.request, isLn ? 'Invoice' : 'Address')}
          aria-label={`Copy ${label}`}
          title={`Tap to copy ${label}`}
        >
          <QRCodeSVG value={qrValue} size={208} marginSize={0} fgColor="#2b2620" title={`QR code for the deposit ${label}`} />
        </button>
        <div className="text-center" aria-live="polite">
          <div className="text-muted-foreground text-xs">
            {isLn ? 'Pay this Lightning invoice' : swap.funded > 0 ? 'Send the rest' : 'Send exactly'}
          </div>
          <div className="tabular text-lg font-semibold">{sats(toSend)}</div>
          {!isLn && swap.funded > 0 && <div className="text-muted-foreground text-xs">Received so far: {sats(swap.funded)}</div>}
        </div>
      </div>

      {!isLn && (
        <div className="bg-cashew-soft text-accent-foreground flex gap-2.5 rounded-xl px-3 py-2.5 text-xs leading-relaxed" role="note">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <p>
            Check the amount in your wallet before sending: <span className="font-semibold">{sats(toSend)}</span> in one transaction
            {minPerTx > 1 && <>, never below {sats(minPerTx)}</>}
            {maxPerTx !== null && <>, never above {sats(maxPerTx)}</>}
            {deposit.expiresAt && <>, before {timeOfDay.format(deposit.expiresAt)}</>}.
          </p>
        </div>
      )}

      <div className="flex gap-2">
        <Button asChild size="lg" className="h-11 flex-1">
          <a href={qrValue}>
            <Wallet aria-hidden /> Open in wallet
          </a>
        </Button>
        <CopyButton value={deposit.request} label={isLn ? 'Invoice' : 'Address'} />
      </div>

      <div className="text-muted-foreground flex items-center justify-between gap-2 text-xs">
        <span className="tabular">
          {isLn
            ? deposit.expiresAt
              ? `Expires in ${timeLeft(deposit.expiresAt - now)}`
              : 'Waiting for payment…'
            : deposit.expiresAt
              ? `Address expires in ${timeLeft(deposit.expiresAt - now)}`
              : `${provider?.caps.confirmations ?? 1} confirmation${(provider?.caps.confirmations ?? 1) === 1 ? '' : 's'} needed`}
        </span>
        <Button variant="ghost" size="sm" className="text-muted-foreground" disabled={busy} onClick={() => run(() => checkDeposits(swap.id))}>
          <RefreshCw className={cn(busy && 'animate-spin')} aria-hidden /> Check now
        </Button>
      </div>
      {!isLn && <p className="text-muted-foreground text-xs">Sent a little more? The extra lands in your spare balance.</p>}
      {!isLn && (
        <MempoolPanel
          address={deposit.request}
          expected={deposit.amount}
          minPerTx={minPerTx}
          confirmations={provider?.caps.confirmations ?? 1}
        />
      )}
      {!isLn && swap.funded > 0 && swap.destination.kind !== 'invoice' && (
        <Button variant="outline" className="w-full" disabled={busy} onClick={() => run(() => payoutWhatsThere(swap.id))}>
          Deliver what arrived instead
        </Button>
      )}
    </div>
  )
}

const timeOfDay = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

/**
 * Shown once per onchain deposit address before it is revealed. The address
 * can't enforce an amount, so the rules that protect the deposit have to be
 * read up front.
 */
function OnchainRules({
  toSend,
  minPerTx,
  maxPerTx,
  expiresAt,
  confirmations,
  onAccept,
}: {
  toSend: number
  minPerTx: number
  maxPerTx: number | null
  expiresAt: number | null
  confirmations: number
  onAccept: () => void
}) {
  const rules: { title: string; detail: string }[] = [
    {
      title: `Send exactly ${sats(toSend)}`,
      detail:
        minPerTx > 1
          ? `Anything under ${sats(minPerTx)} in a single transaction is never credited and can't be recovered. Sending less than ${sats(toSend)} pauses the swap until you top up.`
          : `Sending less pauses the swap until you top up.`,
    },
    ...(maxPerTx !== null
      ? [{ title: `Never more than ${sats(maxPerTx)}`, detail: "That's this provider's limit. Amounts above it may not be credited." }]
      : []),
    {
      title: 'One transaction, from a wallet you control',
      detail: 'Exchanges can split, batch or delay withdrawals, which can push a payment under the minimum or past the deadline.',
    },
    ...(expiresAt
      ? [{ title: `Send before ${timeOfDay.format(expiresAt)}`, detail: 'Payments the provider first sees after that are not credited.' }]
      : []),
    {
      title: 'Bitcoin mainnet only',
      detail: `It then needs ${confirmations} confirmation${confirmations === 1 ? '' : 's'} before your payout goes out.`,
    },
  ]
  return (
    <div className="step-enter space-y-4">
      <div className="flex items-center gap-2.5">
        <span className="bg-cashew-soft text-accent-foreground grid size-8 shrink-0 place-items-center rounded-full">
          <AlertTriangle className="size-4" aria-hidden />
        </span>
        <h2 className="text-base font-semibold">Before you send bitcoin</h2>
      </div>
      <ol className="space-y-3">
        {rules.map((r, i) => (
          <li key={r.title} className="flex gap-3 text-sm">
            <span className="bg-muted text-muted-foreground tabular grid size-5 shrink-0 place-items-center rounded-full text-xs font-medium">
              {i + 1}
            </span>
            <div className="space-y-0.5">
              <p className="font-medium">{r.title}</p>
              <p className="text-muted-foreground text-xs leading-relaxed">{r.detail}</p>
            </div>
          </li>
        ))}
      </ol>
      <p className="text-muted-foreground text-xs leading-relaxed">
        The QR code asks your wallet for the exact amount, but wallets can let you change it. Always double-check before sending.
      </p>
      <Button size="lg" className="h-11 w-full" onClick={onAccept}>
        I understand, show the address
      </Button>
    </div>
  )
}

function AttentionPanel({ swap, busy, run }: { swap: Swap; busy: boolean; run: Run }) {
  const [input, setInput] = useState('')
  const [showReplace, setShowReplace] = useState(false)
  const attention = swap.attention!
  const parsed = input.trim() ? parseLightning(input) : null
  const flexibleAmount = swap.destination.kind !== 'invoice'

  return (
    <div className="step-enter border-destructive/20 bg-destructive/5 space-y-3 rounded-xl border p-4" role="alert">
      <div className="flex gap-3 text-sm">
        <Art name="stuck" size={56} className="hidden min-[380px]:block" />
        <div className="space-y-1">
          <p className="flex items-center gap-1.5 font-medium">
            <AlertTriangle className="text-destructive size-4 shrink-0" aria-hidden />
            Hit a snag
          </p>
          <p>{attention.message}</p>
          {swap.funded > 0 && (
            <p className="text-muted-foreground text-xs">
              {sats(swap.funded)} are set aside for this swap — they won't be spent on anything else.
            </p>
          )}
        </div>
      </div>

      {attention.kind === 'retry' && (
        <Button className="h-10 w-full" disabled={busy} onClick={() => run(() => tryPayout(swap.id))}>
          {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />} Retry payout
        </Button>
      )}

      {attention.kind === 'retry' && swap.destination.kind !== 'bitcoin-address' && !showReplace && (
        <button className="text-muted-foreground hover:text-foreground min-h-10 w-full text-xs underline underline-offset-4" onClick={() => setShowReplace(true)}>
          Pay a different invoice instead
        </button>
      )}

      {(attention.kind === 'new_invoice' || showReplace) && (
        <div className="space-y-2">
          <Input
            className="bg-background font-mono text-xs"
            placeholder={`Invoice for ${sats(swap.payout)}, or a lightning address`}
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
          <Button
            className="w-full"
            disabled={
              busy ||
              !parsed ||
              (parsed.kind === 'invoice' && parsed.amount !== swap.payout)
            }
            onClick={() => parsed && run(() => replaceDestination(swap.id, parsed))}
          >
            {busy && <Loader2 className="animate-spin" />} Pay this instead
          </Button>
          {parsed?.kind === 'invoice' && parsed.amount !== swap.payout && (
            <p className="text-destructive text-xs">The invoice must be for exactly {sats(swap.payout)}.</p>
          )}
        </div>
      )}

      {attention.kind === 'top_up' && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button className="sm:flex-1" disabled={busy} onClick={() => run(() => topUp(swap.id))}>
            Top up {sats(Math.max(0, swap.needed - swap.funded))}
          </Button>
          {flexibleAmount && (
            <Button variant="outline" className="sm:flex-1" disabled={busy} onClick={() => run(() => payoutWhatsThere(swap.id))}>
              Send what's there
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

function CompletePanel({ swap }: { swap: Swap }) {
  const txid = swap.result?.outpoint?.split(':')[0]
  // Celebrate the moment of delivery only, not every later visit to this swap.
  const [justDelivered] = useState(() => Date.now() - swap.updatedAt < 60_000)
  const isFirst = useApp((s) => s.swaps.filter((w) => w.status === 'complete').length === 1 && s.swaps.find((w) => w.status === 'complete')?.id === swap.id)
  return (
    <div className="step-enter bg-success/10 space-y-2 rounded-xl p-4 text-sm">
      <div className="flex items-center gap-3">
        <span className="relative shrink-0">
          {justDelivered && (
            <span aria-hidden className="sparkle-burst">
              {Array.from({ length: 8 }, (_, i) => (
                <span key={i} style={{ '--a': `${i * 45}deg` } as React.CSSProperties} />
              ))}
            </span>
          )}
        <picture className="shrink-0">
          <source media="(prefers-color-scheme: dark)" srcSet="/onboarding/welcome-dark.jpg" />
          <img
            src="/onboarding/welcome.jpg"
            alt=""
            width={80}
            height={80}
            className={cn('celebrate-enter shrink-0 rounded-xl object-cover paper-art', isFirst ? 'size-20' : 'size-14')}
          />
        </picture>
        </span>
        <div>
          <div className="flex items-center gap-1.5 font-medium">
            <Check className="text-success size-4" aria-hidden />
            Delivered {sats(swap.payout)}
          </div>
          <div className="text-muted-foreground text-xs">{isFirst ? 'Your first swap, safely on the other side!' : 'Safely on the other side.'}</div>
        </div>
      </div>
      {swap.result?.feePaid !== undefined && (
        <div className="text-muted-foreground text-xs">Fees paid: {sats(swap.result.feePaid)}. Anything left over is in your spare balance.</div>
      )}
      {txid && (
        <a
          href={`https://mempool.space/tx/${txid}`}
          target="_blank"
          rel="noreferrer"
          className="text-foreground inline-flex min-h-10 items-center gap-1 text-xs underline underline-offset-4"
        >
          View transaction <ExternalLink className="size-3" />
        </a>
      )}
      {swap.result?.preimage && (
        <button className="text-muted-foreground block font-mono text-xs" onClick={() => copy(swap.result!.preimage!, 'Proof of payment')}>
          Proof of payment: {swap.result.preimage.slice(0, 16)}…
        </button>
      )}
    </div>
  )
}
