import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { ArrowRight, Bitcoin, Coins, ShieldCheck, Store, Zap } from 'lucide-react'
import { toast, Toaster } from 'sonner'
import { Button } from '@/tools/swap/components/ui/button'
import { Card, CardContent } from '@/tools/swap/components/ui/card'
import { Skeleton } from '@/tools/swap/components/ui/skeleton'
import { Art } from '@/tools/swap/components/Art'
import { ConfirmHost } from '@/tools/swap/components/Confirm'
import { SwapForm } from '@/tools/swap/components/SwapForm'
import { StatusBadge, SwapView } from '@/tools/swap/components/SwapView'
import { takePendingRestore } from '@/tools/swap/lib/backup'
import { compactSats, sats } from '@/tools/swap/lib/format'
import { cn } from '@/tools/swap/lib/utils'
import { probeProvider } from '@/tools/swap/lib/provider'
import { requestPersistentStorage } from '@/tools/swap/lib/wallet'
import { restoreFromProviders, startEngine } from '@/tools/swap/engine/swaps'
import { useDiscovery } from '@/tools/swap/store/discovery'
import { OPEN_STATUSES, heldForSwaps, useApp, type Swap } from '@/tools/swap/store/app'
import type { ToolProps } from '@/shell/routes'

let booting: Promise<void> | null = null
const boot = () => (booting ??= bootOnce())

async function bootOnce() {
  useDiscovery.getState().ensureFresh()
  await startEngine()
  void requestPersistentStorage()
  const app = useApp.getState()
  // Refresh provider limits/fees in the background; they can change.
  for (const p of Object.values(app.providers)) {
    probeProvider(p.url)
      .then((info) => useApp.getState().upsertProvider(info))
      .catch(() => undefined)
  }
  // After a restore, or if local wallet data vanished while swaps still hold sats, rescan providers.
  const lostData = app.walletTotal === 0 && heldForSwaps(app.swaps) > 0
  if (takePendingRestore() || lostData) {
    toast.info('Recovering your sats from providers…')
    const failed = await restoreFromProviders()
    if (failed.length) toast.warning('Some providers could not be reached. Rescan again from Backup later.')
    else toast.success('Recovery complete')
  }
}

// Sheets, dialogs and onboarding aren't needed for first paint; load them on demand.
const BackupSheet = lazy(() => import('@/tools/swap/components/BackupSheet').then((m) => ({ default: m.BackupSheet })))
const Onboarding = lazy(() => import('@/tools/swap/components/Onboarding').then((m) => ({ default: m.Onboarding })))
const ProvidersSheet = lazy(() => import('@/tools/swap/components/ProvidersSheet').then((m) => ({ default: m.ProvidersSheet })))
const SpareDialog = lazy(() => import('@/tools/swap/components/SpareDialog').then((m) => ({ default: m.SpareDialog })))

/** True from the first time `flag` is set; keeps a lazy panel mounted so its close animation still plays. */
function useOnceTrue(flag: boolean) {
  const [seen, setSeen] = useState(flag)
  if (flag && !seen) setSeen(true)
  return seen || flag
}

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const onChange = () => setMatches(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [query])
  return matches
}

export default function SwapTool({ active }: ToolProps) {
  const swaps = useApp((s) => s.swaps)
  const walletTotal = useApp((s) => s.walletTotal)
  const backedUpAt = useApp((s) => s.backedUpAt)
  const onboarded = useApp((s) => s.onboarded)
  const [ready, setReady] = useState(false)
  const [bootError, setBootError] = useState<string | null>(null)
  const [focused, setFocused] = useState<string | null>(null)
  const [providersOpen, setProvidersOpen] = useState(false)
  const [backupOpen, setBackupOpen] = useState(false)
  const [spareOpen, setSpareOpen] = useState(false)
  const isWide = useMediaQuery('(min-width: 1000px)')
  const providersMounted = useOnceTrue(providersOpen)
  const backupMounted = useOnceTrue(backupOpen)
  const spareMounted = useOnceTrue(spareOpen)

  useEffect(() => {
    boot()
      .then(() => setReady(true))
      .catch((err) => setBootError(err instanceof Error ? err.message : String(err)))
  }, [])

  // Re-open the swap the user was last looking at if it's still in progress.
  useEffect(() => {
    if (focused === null) {
      const open = swaps.find((s) => OPEN_STATUSES.includes(s.status))
      if (open) setFocused(open.id)
    }
    // Only on first load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const spare = Math.max(0, walletTotal - heldForSwaps(swaps))
  const recent = useMemo(
    () =>
      [...swaps]
        // A swap cancelled before anything arrived is noise, not history.
        .filter((s) => !(s.status === 'cancelled' && s.funded === 0))
        .sort((a, b) => Number(OPEN_STATUSES.includes(b.status)) - Number(OPEN_STATUSES.includes(a.status)) || b.createdAt - a.createdAt)
        .slice(0, 8),
    [swaps],
  )

  return (
    <div className="mx-auto flex w-full max-w-lg flex-1 flex-col px-4 pt-2 pb-4 sm:pt-6 lg:max-w-[1120px] lg:px-8 lg:pt-8">
      {/* The wallet's own controls. The suite's header, above, carries the name and the tabs. */}
      <div className="mb-4 flex min-h-10 items-center gap-1.5 lg:mb-8 lg:items-start lg:gap-2">
        <p className="text-muted-foreground mr-auto text-sm whitespace-nowrap lg:hidden">Lightning ⇄ on-chain</p>
        <div className="mr-auto hidden lg:block">
          <h1 className="text-3xl font-semibold tracking-tight text-balance">Swap sats between Lightning and on-chain.</h1>
          <p className="text-muted-foreground mt-2 max-w-lg text-pretty">
            No account, no server of ours. Pick an amount, say where it should land, and a provider does the swap.
          </p>
        </div>
        {spare > 0 && (
          <Button
            variant="outline"
            size="sm"
            className="tabular relative h-8 rounded-full px-2.5 after:absolute after:-inset-1 after:content-['']"
            onClick={() => setSpareOpen(true)}
            title="Spare balance"
          >
            <Coins className="text-muted-foreground sm:hidden" aria-hidden />
            <span className="text-muted-foreground sr-only font-normal sm:not-sr-only">Spare</span>
            <span className="sm:hidden" aria-hidden>
              {compactSats(spare)}
            </span>
            <span className="max-sm:sr-only">{spare.toLocaleString()}</span>
            <span className="sr-only"> sats</span>
          </Button>
        )}
        <Button variant="ghost" size="icon-lg" className="size-10" onClick={() => setProvidersOpen(true)} aria-label="Providers" title="Providers">
          <Store aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon-lg"
          className="relative size-10"
          onClick={() => setBackupOpen(true)}
          aria-label={backedUpAt ? 'Backup' : 'Backup (not backed up yet)'}
          title="Backup & recovery"
        >
          <ShieldCheck aria-hidden />
          {!backedUpAt && onboarded && <span aria-hidden className="bg-cashew ring-background absolute top-2 right-2 size-2 rounded-full ring-2" />}
        </Button>
      </div>

      <main>
      <div className="lg:grid lg:grid-cols-[minmax(0,34rem)_minmax(0,1fr)] lg:items-start lg:gap-12">
        <div className="min-w-0">
        <Card className="shadow-sm">
          <CardContent>
            {bootError ? (
              <div className="flex flex-col items-center space-y-2 py-6 text-center text-sm">
                <Art name="stuck" size={96} />
                <p className="font-medium">This browser couldn't open the wallet.</p>
                <p className="text-muted-foreground">{bootError}</p>
                <p className="text-muted-foreground text-xs">Private windows often block storage. Try a regular window.</p>
              </div>
            ) : !ready ? (
              <div className="space-y-5" aria-busy="true" aria-label="Loading wallet">
                <div className="flex gap-2">
                  <Skeleton className="h-14 flex-1 rounded-xl" />
                  <Skeleton className="size-10 self-center rounded-full" />
                  <Skeleton className="h-14 flex-1 rounded-xl" />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {Array.from({ length: 6 }, (_, i) => (
                    <Skeleton key={i} className="h-10 rounded-lg" />
                  ))}
                </div>
                <Skeleton className="h-11 rounded-lg" />
                <Skeleton className="h-11 rounded-lg" />
              </div>
            ) : focused && swaps.some((w) => w.id === focused) ? (
              <SwapView swapId={focused} onNew={() => setFocused(null)} />
            ) : (
              <SwapForm onStarted={setFocused} />
            )}
          </CardContent>
        </Card>
        </div>

        <aside className="min-w-0 lg:sticky lg:top-6">
        {ready && recent.length === 0 && (!focused || isWide) && (
          <section className="step-enter mt-10 flex flex-col items-center gap-3 text-center lg:mt-0 lg:rounded-2xl lg:border lg:border-dashed lg:px-6 lg:py-10">
            <Art name="empty" size={112} className="lg:size-40" />
            <div className="space-y-1">
              <h2 className="text-sm font-medium">No swaps yet</h2>
              <p className="text-muted-foreground max-w-64 text-xs">Pick an amount, paste where it should land, and your first swap will show up here.</p>
            </div>
          </section>
        )}

        {recent.length > 0 && (
          <section className="mt-8 space-y-2 lg:mt-0">
            <h2 className="text-muted-foreground px-1 text-xs font-medium tracking-wide uppercase">Recent swaps</h2>
            <ul className="space-y-1">
              {recent.map((s) => (
                <SwapRow key={s.id} swap={s} active={s.id === focused} onClick={() => setFocused(s.id)} />
              ))}
            </ul>
          </section>
        )}
          {ready && !backedUpAt && onboarded && (
            <div className="step-enter mt-6 hidden items-center gap-4 rounded-2xl border p-4 lg:flex">
              <picture className="shrink-0">
                <source media="(prefers-color-scheme: dark)" srcSet="/onboarding/backup-dark.jpg" />
                <img src="/onboarding/backup.jpg" alt="" width={64} height={64} className="size-16 shrink-0 rounded-xl object-cover paper-art" />
              </picture>
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-sm font-medium">Stash a backup</p>
                <p className="text-muted-foreground text-xs text-pretty">Your recovery phrase is the only way back if this browser loses its data.</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => setBackupOpen(true)}>
                Back up
              </Button>
            </div>
          )}
        </aside>
      </div>
      </main>

      {/* Sheets, dialogs and toasts are drawn over the whole page, so they belong to the tab
          that's showing: while another tool is open, none of Swap's are. */}
      {active && (
        <>
          <Suspense fallback={null}>
            {!onboarded && <Onboarding />}
            {providersMounted && <ProvidersSheet open={providersOpen} onOpenChange={setProvidersOpen} />}
            {backupMounted && <BackupSheet open={backupOpen} onOpenChange={setBackupOpen} />}
            {spareMounted && <SpareDialog open={spareOpen} onOpenChange={setSpareOpen} onStarted={setFocused} />}
          </Suspense>
          <ConfirmHost />
          <Toaster
            position="top-center"
            toastOptions={{
              classNames: {
                success: '[&_[data-icon]]:text-success',
                error: '[&_[data-icon]]:text-destructive',
                warning: '[&_[data-icon]]:text-cashew',
              },
            }}
            style={
              {
                '--normal-bg': 'var(--popover)',
                '--normal-text': 'var(--popover-foreground)',
                '--normal-border': 'var(--border)',
                '--border-radius': 'var(--radius)',
              } as React.CSSProperties
            }
          />
        </>
      )}
    </div>
  )
}

const dayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

function when(ts: number) {
  const d = new Date(ts)
  return d.toDateString() === new Date().toDateString() ? timeFormat.format(d) : dayFormat.format(d)
}

function SwapRow({ swap, active, onClick }: { swap: Swap; active: boolean; onClick: () => void }) {
  const toChain = swap.destination.kind === 'bitcoin-address'
  const From = swap.deposits.length === 0 ? Coins : toChain ? Zap : Bitcoin
  const To = toChain ? Bitcoin : Zap
  return (
    <li>
      <button
        onClick={onClick}
        aria-current={active || undefined}
        className={cn(
          'flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-3 py-2.5 text-left transition-[background-color,box-shadow] duration-150',
          active ? 'bg-card shadow-xs' : 'hover:bg-card/70',
        )}
      >
        <span className="text-muted-foreground flex items-center gap-1" aria-hidden>
          <From className="size-3.5" />
          <ArrowRight className="size-3" />
          <To className="size-3.5" />
        </span>
        <span className="flex flex-1 flex-col leading-tight">
          <span className="tabular text-sm font-medium whitespace-nowrap">{sats(swap.payout)}</span>
          <span className="text-muted-foreground tabular text-xs">{when(swap.createdAt)}</span>
        </span>
        <span className="ml-auto">
          <StatusBadge swap={swap} />
        </span>
      </button>
    </li>
  )
}
