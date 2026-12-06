import { useEffect, useMemo, useState } from 'react'
import { Check, ChevronRight, Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/tools/swap/components/ui/button'
import { Input } from '@/tools/swap/components/ui/input'
import { Art } from './Art'
import { Skeleton } from '@/tools/swap/components/ui/skeleton'
import { cn } from '@/tools/swap/lib/utils'
import { payoutRange } from '@/tools/swap/lib/fees'
import { compactSats, host, sats } from '@/tools/swap/lib/format'
import type { Direction, ProviderInfo } from '@/tools/swap/lib/provider'
import { adoptProvider } from '@/tools/swap/engine/swaps'
import { useApp } from '@/tools/swap/store/app'
import { useDiscovery } from '@/tools/swap/store/discovery'

interface Option {
  info: ProviderInfo
  yours: boolean
  recommendations: number
  rating: number | null
}

export function ProviderAvatar({ info, className }: { info: Pick<ProviderInfo, 'iconUrl' | 'name'>; className?: string }) {
  const [broken, setBroken] = useState(false)
  return info.iconUrl && !broken ? (
    <img
      src={info.iconUrl}
      alt=""
      width={32}
      height={32}
      onError={() => setBroken(true)}
      className={cn('size-8 shrink-0 rounded-full object-cover outline outline-1 -outline-offset-1 outline-black/10', className)}
    />
  ) : (
    <span
      aria-hidden
      className={cn('bg-cashew-soft text-accent-foreground grid size-8 shrink-0 place-items-center rounded-full text-sm font-semibold', className)}
    >
      {info.name.slice(0, 1).toUpperCase()}
    </span>
  )
}

/**
 * Inline step of the swap flow: choose who handles this swap. Lists saved and
 * Nostr-discovered providers that can serve this direction and amount.
 */
export function ProviderPicker({
  direction,
  amount,
  current,
  onPicked,
  onBack,
}: {
  direction: Direction
  amount: number
  current: string | null
  onPicked: (info: ProviderInfo) => void
  onBack: () => void
}) {
  const yours = useApp((s) => s.providers)
  const { found, phase, checked, total, refresh, ensureFresh, checkedAt } = useDiscovery()
  const [adding, setAdding] = useState<string | null>(null)
  const [url, setUrl] = useState('')
  const [showUrl, setShowUrl] = useState(false)

  useEffect(() => ensureFresh(), [ensureFresh])

  const { fitting, tooSmall, tooBig } = useMemo(() => {
    const byUrl = new Map<string, Option>()
    for (const f of found) byUrl.set(f.url, { info: f, yours: false, recommendations: f.recommendations, rating: f.rating })
    for (const p of Object.values(yours)) {
      const prev = byUrl.get(p.url)
      byUrl.set(p.url, { info: p, yours: true, recommendations: prev?.recommendations ?? 0, rating: prev?.rating ?? null })
    }
    const all = [...byUrl.values()]
    const fitting: Option[] = []
    let tooSmall = 0
    let tooBig = 0
    for (const o of all) {
      const r = payoutRange(o.info.caps, direction)
      if (amount < r.min) tooSmall++
      else if (amount > r.max) tooBig++
      else fitting.push(o)
    }
    fitting.sort(
      (a, b) =>
        Number(b.yours) - Number(a.yours) ||
        b.recommendations - a.recommendations ||
        (b.rating ?? 0) - (a.rating ?? 0) ||
        a.info.caps.inputFeePpk - b.info.caps.inputFeePpk,
    )
    return { fitting, tooSmall, tooBig }
  }, [found, yours, direction, amount])
  // Nostr recommendations are the only social signal; surface the strongest one.
  const topPick = useMemo(() => {
    const best = [...fitting].sort((a, b) => b.recommendations - a.recommendations)[0]
    return best && best.recommendations >= 3 ? best.info.url : null
  }, [fitting])

  async function pick(target: string) {
    setAdding(target)
    try {
      const info = await adoptProvider(target)
      useApp.getState().pinProvider(info.url)
      onPicked(info)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setAdding(null)
    }
  }

  const searching = phase !== 'idle'
  const route = direction === 'ln-to-chain' ? 'Lightning to on-chain' : 'on-chain to Lightning'

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h2 className="text-base font-semibold text-balance">Choose a provider</h2>
        <p className="text-muted-foreground text-sm text-pretty">
          Providers are Cashu mints that hold your sats for the few minutes a swap takes. These can swap {sats(amount)} {route}.
        </p>
      </div>

      <ul className="space-y-2" aria-busy={searching}>
        {fitting.map((o) => {
          const r = payoutRange(o.info.caps, direction)
          const selected = o.info.url === current
          return (
            <li key={o.info.url}>
              <button
                onClick={() => pick(o.info.url)}
                disabled={!!adding}
                className={cn(
                  'flex w-full items-center gap-3 rounded-xl border px-3 py-3 text-left transition-[background-color,border-color,scale] duration-150 active:scale-[0.98] disabled:opacity-60',
                  selected ? 'border-cashew bg-cashew-soft' : 'hover:bg-muted/70 focus-visible:bg-muted/70',
                )}
              >
                <ProviderAvatar info={o.info} />
                <div className="min-w-0 flex-1" title={host(o.info.url)}>
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{o.info.name}</span>
                    {o.yours && (
                      <span className="bg-muted text-muted-foreground shrink-0 rounded px-1.5 py-px text-xs font-medium">Saved</span>
                    )}
                    {o.info.url === topPick && (
                      <span className="bg-cashew-soft text-accent-foreground shrink-0 rounded px-1.5 py-px text-xs font-medium" title="Most recommended on Nostr">Top pick</span>
                    )}
                  </div>
                  <div className="text-muted-foreground text-xs text-pretty">
                    {[
                      o.recommendations > 0 && `${o.recommendations} rec${o.recommendations === 1 ? '' : 's'}${o.rating ? ` · ${o.rating.toFixed(1)}★` : ''}`,
                      `${compactSats(r.min)}–${compactSats(r.max)}`,
                      !o.info.caps.inputFeePpk && 'no fee',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
                {adding === o.info.url ? (
                  <Loader2 className="text-muted-foreground size-4 shrink-0 animate-spin" />
                ) : selected ? (
                  <Check className="text-cashew size-4 shrink-0" />
                ) : (
                  <ChevronRight className="text-muted-foreground size-4 shrink-0" />
                )}
              </button>
            </li>
          )
        })}
        {searching &&
          Array.from({ length: fitting.length ? 1 : 2 }, (_, i) => (
            <li key={`skeleton-${i}`} aria-hidden className="flex items-center gap-3 rounded-xl border px-3 py-3">
              <Skeleton className="size-8 rounded-full" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-3.5 w-28" />
                <Skeleton className="h-3 w-40" />
              </div>
            </li>
          ))}
      </ul>

      {searching && (
        <p className="text-muted-foreground flex items-center gap-2 text-xs" aria-live="polite">
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          {phase === 'relays' ? 'Searching Nostr for providers…' : `Checking providers… ${checked} of ${total}`}
        </p>
      )}

      {!searching && fitting.length === 0 && (
        <div className="bg-muted/60 flex items-center gap-3 rounded-xl p-4 text-sm">
          <Art name="empty" size={64} />
          <div className="space-y-1">
          <p className="font-medium">No provider can swap {sats(amount)} this way right now.</p>
          <p className="text-muted-foreground">
            {tooBig > tooSmall ? 'Try a smaller amount' : tooSmall > 0 ? 'Try a larger amount' : 'Try again in a moment'}, or add one you know by URL.
          </p>
          </div>
        </div>
      )}

      {(tooSmall > 0 || tooBig > 0) && fitting.length > 0 && (
        <p className="text-muted-foreground text-xs">
          {tooSmall + tooBig} more {tooSmall + tooBig === 1 ? "isn't" : "aren't"} shown because {sats(amount)} is outside their limits.
        </p>
      )}

      {showUrl ? (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (url.trim()) void pick(url.trim())
          }}
        >
          <Input
            name="provider-url"
            aria-label="Provider URL"
            placeholder="https://mint.example.com"
            autoComplete="off"
            spellCheck={false}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <Button type="submit" variant="outline" disabled={!!adding || !url.trim()}>
            Add
          </Button>
        </form>
      ) : null}

      <div className="flex items-center gap-2">
        <Button variant="outline" size="lg" className="h-11 flex-1" onClick={onBack}>
          Back
        </Button>
        {!showUrl && (
          <Button variant="ghost" size="lg" className="text-muted-foreground h-11" onClick={() => setShowUrl(true)}>
            Add by URL
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-lg"
          className="text-muted-foreground size-11"
          onClick={() => void refresh()}
          disabled={searching}
          aria-label="Search again"
          title={checkedAt ? `Last searched ${new Date(checkedAt).toLocaleTimeString()}` : 'Search Nostr'}
        >
          <RefreshCw className={cn(searching && 'animate-spin')} />
        </Button>
      </div>
    </div>
  )
}
