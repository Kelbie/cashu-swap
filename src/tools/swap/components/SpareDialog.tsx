import { useEffect, useState } from 'react'
import { Coins, Loader2 } from 'lucide-react'
import { IconTile } from './IconTile'
import { toast } from 'sonner'
import { confirmAction } from '@/tools/swap/components/Confirm'
import { Button } from '@/tools/swap/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/tools/swap/components/ui/dialog'
import { Input } from '@/tools/swap/components/ui/input'
import { cn } from '@/tools/swap/lib/utils'
import { parseBitcoin, parseLightning } from '@/tools/swap/lib/destination'
import { host, sats } from '@/tools/swap/lib/format'
import { planSpareSend, spareByProvider, startSpareSend } from '@/tools/swap/engine/swaps'
import { useApp } from '@/tools/swap/store/app'

/** Spare balance is leftover change and overpayments. This sends it out on either rail. */
export function SpareDialog({ open, onOpenChange, onStarted }: { open: boolean; onOpenChange: (v: boolean) => void; onStarted: (id: string) => void }) {
  const providers = useApp((s) => s.providers)
  const [spare, setSpare] = useState<Record<string, number> | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [attempted, setAttempted] = useState(false)

  useEffect(() => {
    if (!open) return
    setSpare(null)
    spareByProvider()
      .then((s) => {
        setSpare(s)
        setSelected(Object.entries(s).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null)
      })
      .catch(() => setSpare({}))
  }, [open])

  const destination = input.trim() ? (parseLightning(input) ?? parseBitcoin(input)) : null
  const provider = selected ? providers[selected] : undefined

  async function send() {
    if (!destination) {
      setAttempted(true)
      return
    }
    if (!provider || !spare || !selected) return
    setBusy(true)
    try {
      const plan = await planSpareSend(provider, destination, spare[selected])
      const ok = await confirmAction({
        title: `Send ${sats(plan.payout)}?`,
        description: `Network fees are at most ${sats(plan.choice.reserve)}; anything unused comes back as spare.`,
        confirmLabel: 'Send',
        cancelLabel: 'Cancel',
      })
      if (!ok) return
      const swap = await startSpareSend(provider, destination, plan.payout, plan.choice)
      onOpenChange(false)
      setInput('')
      onStarted(swap.id)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const entries = Object.entries(spare ?? {})
  const total = entries.reduce((sum, [, n]) => sum + n, 0)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="flex-row items-start gap-3 pr-8 text-left">
          <IconTile icon={Coins} />
          <div className="min-w-0 flex-1 space-y-1">
          <DialogTitle>
            Spare balance{total > 0 && <span className="text-muted-foreground tabular font-normal"> · {sats(total)}</span>}
          </DialogTitle>
          <DialogDescription>
            Leftover fees and overpayments from past swaps. Send it anywhere, or keep it for your next swap.
          </DialogDescription>
          </div>
        </DialogHeader>
        {spare === null ? (
          <Loader2 className="text-muted-foreground mx-auto my-6 animate-spin" />
        ) : entries.length === 0 ? (
          <p className="text-muted-foreground py-4 text-center text-sm">Nothing spare right now.</p>
        ) : (
          <div className="space-y-4">
            <ul className="space-y-1.5">
              {entries.map(([url, amount]) => (
                <li key={url}>
                  <button
                    onClick={() => setSelected(url)}
                    className={cn(
                      'flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-sm transition-colors',
                      selected === url ? 'border-cashew bg-cashew-soft' : 'hover:bg-muted',
                    )}
                  >
                    <span>{providers[url]?.name ?? host(url)}</span>
                    <span className="tabular font-medium">{sats(amount)}</span>
                  </button>
                </li>
              ))}
            </ul>
            <Input
              className="h-10 font-mono text-xs"
              aria-label="Where to send"
              name="spare-destination"
              autoComplete="off"
              spellCheck={false}
              placeholder="Invoice, lightning or Bitcoin address…"
              value={input}
              onChange={(e) => setInput(e.target.value)}
            />
            {attempted && !destination && (
              <p className="text-destructive text-xs" role="alert">
                {input.trim() ? "That doesn't look like an invoice or address." : 'Enter where to send it.'}
              </p>
            )}
            {!provider && selected && <p className="text-destructive text-xs">Re-add this provider to send from it.</p>}
            <Button className="h-10 w-full" disabled={busy || !provider} onClick={send}>
              {busy && <Loader2 className="animate-spin" aria-hidden />} {busy ? 'Working out fees…' : 'Send spare'}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
