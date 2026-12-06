import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, Bitcoin, Loader2, Plus, RefreshCw, Star, Store, Trash2, Zap } from 'lucide-react'
import { IconTile } from './IconTile'
import { toast } from 'sonner'
import { confirmAction } from '@/tools/swap/components/Confirm'
import { Button } from '@/tools/swap/components/ui/button'
import { Input } from '@/tools/swap/components/ui/input'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/tools/swap/components/ui/sheet'
import { Switch } from '@/tools/swap/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/tools/swap/components/ui/tabs'
import { cn } from '@/tools/swap/lib/utils'
import { payoutRange } from '@/tools/swap/lib/fees'
import { compactSats, host } from '@/tools/swap/lib/format'
import type { ProviderInfo } from '@/tools/swap/lib/provider'
import { adoptProvider } from '@/tools/swap/engine/swaps'
import { OPEN_STATUSES, useApp } from '@/tools/swap/store/app'
import { useDiscovery } from '@/tools/swap/store/discovery'
import { ProviderAvatar } from './ProviderPicker'

/** Management view for providers. Choosing one for a swap happens inline in the swap form. */
export function ProvidersSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const count = useApp((s) => Object.keys(s.providers).length)
  const [tab, setTab] = useState('saved')
  useEffect(() => {
    if (open) setTab(count ? 'saved' : 'discover')
    // Only pick the starting tab when the sheet opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 overflow-y-auto overscroll-contain data-[side=right]:w-full sm:max-w-md data-[side=right]:sm:max-w-md">
        <SheetHeader className="flex-row items-start gap-3 pr-11">
          <IconTile icon={Store} />
          <div className="min-w-0 flex-1 space-y-1">
            <SheetTitle>Providers</SheetTitle>
            <SheetDescription>Cashu mints that offer Lightning and on-chain both ways. They hold your sats only while a swap is in progress.</SheetDescription>
          </div>
        </SheetHeader>
        <Tabs value={tab} onValueChange={setTab} className="px-4 pb-8">
          <TabsList className="w-full">
            <TabsTrigger value="saved">Saved ({count})</TabsTrigger>
            <TabsTrigger value="discover">Discover</TabsTrigger>
          </TabsList>
          <TabsContent value="saved" className="mt-3 space-y-3">
            <SavedProviders />
            <AddByUrl />
          </TabsContent>
          <TabsContent value="discover" className="mt-3">
            <Discover onAdded={() => setTab('saved')} />
          </TabsContent>
        </Tabs>
      </SheetContent>
    </Sheet>
  )
}

function Limits({ info }: { info: ProviderInfo }) {
  const a = payoutRange(info.caps, 'ln-to-chain')
  const b = payoutRange(info.caps, 'chain-to-ln')
  return (
    <div className="text-muted-foreground tabular grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs">
      <span className="inline-flex items-center gap-1" title="Lightning to on-chain">
        <Zap className="size-3" aria-hidden />
        <ArrowRight className="size-2.5" aria-hidden />
        <Bitcoin className="size-3" aria-hidden />
        <span className="sr-only">Lightning to on-chain</span>
        {compactSats(a.min)}–{compactSats(a.max)}
      </span>
      <span className="inline-flex items-center gap-1" title="On-chain to Lightning">
        <Bitcoin className="size-3" aria-hidden />
        <ArrowRight className="size-2.5" aria-hidden />
        <Zap className="size-3" aria-hidden />
        <span className="sr-only">On-chain to Lightning</span>
        {compactSats(b.min)}–{compactSats(b.max)}
      </span>
      <span>{info.caps.inputFeePpk ? `${info.caps.inputFeePpk / 1000} sat fee per coin` : 'No provider fee'}</span>
      <span>
        {info.caps.confirmations} confirmation{info.caps.confirmations === 1 ? '' : 's'}
      </span>
    </div>
  )
}

function SavedProviders() {
  const providers = useApp((s) => s.providers)
  const pinned = useApp((s) => s.pinnedProvider)
  const swaps = useApp((s) => s.swaps)
  const { setProviderEnabled, pinProvider, removeProvider } = useApp.getState()
  const list = Object.values(providers)

  if (!list.length) {
    return <p className="text-muted-foreground py-6 text-center text-sm">None saved yet. You'll pick one the first time you swap.</p>
  }
  return (
    <ul className="space-y-2">
      {list.map((p) => {
        const busy = swaps.some((s) => s.providerUrl === p.url && OPEN_STATUSES.includes(s.status))
        return (
          <li key={p.url} className="space-y-2.5 rounded-xl border p-3">
            <div className={cn('flex items-center gap-3', !p.enabled && 'opacity-60')}>
              <ProviderAvatar info={p} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{p.name}</div>
                <div className="text-muted-foreground truncate text-xs">{host(p.url)}</div>
              </div>
              <Switch checked={p.enabled} onCheckedChange={(v) => setProviderEnabled(p.url, v)} aria-label={`Use ${p.name}`} />
            </div>
            <div className={cn(!p.enabled && 'opacity-60')}>
              <Limits info={p} />
            </div>
            <div className="-mx-1 flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                aria-pressed={pinned === p.url}
                onClick={() => pinProvider(pinned === p.url ? null : p.url)}
              >
                <Star className={cn(pinned === p.url && 'fill-cashew text-cashew')} aria-hidden />
                {pinned === p.url ? 'Preferred' : 'Prefer'}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-muted-foreground ml-auto"
                disabled={busy}
                title={busy ? 'A swap is still using this provider' : undefined}
                onClick={async () => {
                  const ok = await confirmAction({
                    title: `Remove ${p.name}?`,
                    description: 'Any spare balance there stays recoverable — add the provider again and rescan from Backup.',
                    confirmLabel: 'Remove',
                    destructive: true,
                  })
                  if (ok) removeProvider(p.url)
                }}
              >
                <Trash2 aria-hidden /> Remove
              </Button>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function AddByUrl() {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="flex gap-2 pt-1"
      onSubmit={async (e) => {
        e.preventDefault()
        if (!url.trim()) return
        setBusy(true)
        try {
          const info = await adoptProvider(url.trim())
          toast.success(`Added ${info.name}`)
          setUrl('')
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err))
        } finally {
          setBusy(false)
        }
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
        className="text-sm"
      />
      <Button type="submit" variant="outline" disabled={busy || !url.trim()}>
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Plus aria-hidden />} Add
      </Button>
    </form>
  )
}

function Discover({ onAdded }: { onAdded: () => void }) {
  const saved = useApp((s) => s.providers)
  const { found, phase, checked, total, refresh, ensureFresh } = useDiscovery()
  const [adding, setAdding] = useState<string | null>(null)
  const sorted = useMemo(
    () => [...found].sort((a, b) => b.recommendations - a.recommendations || (b.rating ?? 0) - (a.rating ?? 0)),
    [found],
  )
  const searching = phase !== 'idle'

  useEffect(() => ensureFresh(), [ensureFresh])

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-muted-foreground text-xs" aria-live="polite">
          {phase === 'relays'
            ? 'Searching Nostr…'
            : phase === 'checking'
              ? `Checking providers… ${checked} of ${total}`
              : `${sorted.length} found on Nostr. Recommendations are a social signal, not a guarantee.`}
        </p>
        <Button variant="outline" size="sm" onClick={() => void refresh()} disabled={searching}>
          <RefreshCw className={cn(searching && 'animate-spin')} aria-hidden /> Refresh
        </Button>
      </div>
      <ul className="space-y-2">
        {sorted.map((p) => {
          const added = !!saved[p.url]
          return (
            <li key={p.url} className="space-y-2.5 rounded-xl border p-3">
              <div className="flex items-center gap-3">
                <ProviderAvatar info={p} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{p.name}</div>
                  <div className="text-muted-foreground tabular truncate text-xs">
                    {p.recommendations} recommendation{p.recommendations === 1 ? '' : 's'}
                    {p.rating ? ` · ${p.rating.toFixed(1)}★` : ''}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant={added ? 'ghost' : 'outline'}
                  disabled={added || adding === p.url}
                  onClick={async () => {
                    setAdding(p.url)
                    try {
                      await adoptProvider(p.url)
                      toast.success(`Added ${p.name}`)
                      onAdded()
                    } catch (err) {
                      toast.error(err instanceof Error ? err.message : String(err))
                    } finally {
                      setAdding(null)
                    }
                  }}
                >
                  {adding === p.url && <Loader2 className="animate-spin" aria-hidden />}
                  {added ? 'Saved' : 'Add'}
                </Button>
              </div>
              <Limits info={p} />
            </li>
          )
        })}
      </ul>
    </div>
  )
}
