import { Activity, Check, ExternalLink, Loader2 } from 'lucide-react'
import { Button } from '@/tools/swap/components/ui/button'
import { cn } from '@/tools/swap/lib/utils'
import { sats } from '@/tools/swap/lib/format'
import { mempoolBase, txUrl, useAddressPayments } from '@/tools/swap/lib/mempool'
import { useApp } from '@/tools/swap/store/app'

/**
 * Opt-in live view of an onchain deposit. Asks first, because looking an
 * address up on mempool.space tells them the address and your IP.
 */
export function MempoolPanel({
  address,
  expected,
  minPerTx,
  confirmations,
}: {
  address: string
  expected: number
  minPerTx: number
  confirmations: number
}) {
  const consent = useApp((s) => s.mempoolUpdates)
  const setConsent = useApp((s) => s.setMempoolUpdates)
  const supported = mempoolBase(address) !== null
  const { payments, error } = useAddressPayments(address, consent === true && supported)

  if (!supported) return null

  if (consent === null) {
    return (
      <div className="step-enter space-y-3 rounded-xl border p-4">
        <div className="flex gap-3">
          <Activity className="text-cashew mt-0.5 size-4 shrink-0" aria-hidden />
          <div className="space-y-1 text-sm">
            <p className="font-medium">Watch for your payment on mempool.space?</p>
            <p className="text-muted-foreground text-xs text-pretty">
              You'll see the moment your bitcoin hits the network and how many confirmations it has. To do that, this browser asks
              mempool.space about this address, which shares the address and your IP address with them.
            </p>
          </div>
        </div>
        <div className="flex flex-col gap-2 min-[380px]:flex-row">
          <Button className="h-10 flex-1" onClick={() => setConsent(true)}>
            Show live updates
          </Button>
          <Button variant="ghost" className="text-muted-foreground h-10" onClick={() => setConsent(false)}>
            No thanks
          </Button>
        </div>
      </div>
    )
  }

  if (consent === false) {
    return (
      <p className="text-muted-foreground flex items-center justify-between gap-2 text-xs">
        Live updates from mempool.space are off.
        <button className="text-foreground min-h-10 min-w-10 px-1 underline underline-offset-4" onClick={() => setConsent(true)}>
          Turn on
        </button>
      </p>
    )
  }

  // Payments under the provider's per-transaction minimum are never credited, so they don't count.
  const received = payments?.filter((p) => p.amount >= minPerTx).reduce((sum, p) => sum + p.amount, 0) ?? 0
  return (
    <div className="step-enter space-y-2 rounded-xl border p-4 text-sm" aria-live="polite">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-2 font-medium">
          <span className="relative flex size-2" aria-hidden>
            <span className="bg-cashew absolute inline-flex size-full animate-ping rounded-full opacity-60" />
            <span className="bg-cashew relative inline-flex size-2 rounded-full" />
          </span>
          Live from mempool.space
        </p>
        <button className="text-muted-foreground hover:text-foreground min-h-10 min-w-10 px-1 text-xs underline underline-offset-4" onClick={() => setConsent(false)}>
          Turn off
        </button>
      </div>

      {payments === null && !error && (
        <p className="text-muted-foreground flex items-center gap-2 text-xs">
          <Loader2 className="size-3.5 animate-spin" aria-hidden /> Checking the address…
        </p>
      )}
      {error && <p className="text-muted-foreground text-xs">Couldn't reach mempool.space right now. Trying again shortly.</p>}
      {payments?.length === 0 && <p className="text-muted-foreground text-xs">No payment seen yet. It shows up here seconds after you send it.</p>}

      {payments && payments.length > 0 && (
        <ul className="space-y-2">
          {payments.map((p) => {
            const tooSmall = p.amount < minPerTx
            const confirmed = p.confirmations >= confirmations
            return (
              <li key={p.txid} className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="tabular font-medium whitespace-nowrap">{sats(p.amount)}</span>
                  <span className={cn('text-xs', confirmed ? 'text-success' : 'text-muted-foreground')}>
                    {confirmed ? (
                      <span className="inline-flex items-center gap-1">
                        <Check className="size-3.5" aria-hidden /> Confirmed
                      </span>
                    ) : p.confirmations === 0 ? (
                      'Seen, waiting for a block'
                    ) : (
                      `${p.confirmations} of ${confirmations} confirmations`
                    )}
                  </span>
                </div>
                {tooSmall && (
                  <p className="text-destructive text-xs">Below the provider's {sats(minPerTx)} minimum per transaction, so it won't be credited.</p>
                )}
                <a
                  href={txUrl(address, p.txid)}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="text-muted-foreground inline-flex min-h-10 items-center gap-1 text-xs underline underline-offset-4"
                >
                  View on mempool.space <ExternalLink className="size-3" aria-hidden />
                </a>
              </li>
            )
          })}
        </ul>
      )}

      {payments && payments.length > 0 && received < expected && (
        <p className="text-muted-foreground text-xs">
          {sats(received)} that counts seen so far, of the {sats(expected)} this swap needs.
        </p>
      )}
    </div>
  )
}
