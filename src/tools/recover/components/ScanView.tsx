import { useEffect, useState } from 'react'
import { formatAmount, formatDuration, mintLabel, plural } from '../lib/format'
import { mintRows, scanTotals, type MintRowView, type ScanState } from '../lib/scan'
import { getWallet, walletIcon } from '../lib/wallets'
import { ExportDialog, type TokenExport } from './ExportDialog'
import { ChevronRight, StatusMark, type Level } from './icons'
import { MintIcon, MintRow } from './MintRow'
import { ProgressLog } from './ProgressLog'
import { caption, card, cn, inkButton, pillButton } from './ui'

interface Props {
  scan: ScanState
  onStop: () => void
  onNewScan: () => void
}

/** How many rows show before the rest wait behind "Show all". */
const ROWS_SHOWN = 8

/** The clock while a scan runs, and its final time once it ends. */
function useElapsed(scan: ScanState): number {
  const [now, setNow] = useState(() => Date.now())
  const running = scan.endedAt === null
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  return Math.max(0, ((scan.endedAt ?? now) - scan.startedAt) / 1000)
}

const Dot = () => (
  <span aria-hidden="true" className="text-pill-line max-sm:hidden">
    ·
  </span>
)

export function ScanView({ scan, onStop, onNewScan }: Props) {
  const [exporting, setExporting] = useState<TokenExport | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [logOpen, setLogOpen] = useState(false)
  const elapsed = useElapsed(scan)

  const wallet = getWallet(scan.walletId)
  const running = scan.phase === 'starting' || scan.phase === 'scanning'
  const rows = mintRows(scan)
  const totals = scanTotals(scan)
  const found = totals.verifiedSats + totals.unverifiedSats
  const current = rows.find((row) => row.mint.status === 'scanning')
  const unreachable = rows.filter((row) => row.kind === 'unreachable').length

  // Mints with ecash, the one in progress and those needing another try always show.
  const pinned = rows.filter((row) => row.group || row.kind === 'scanning' || row.kind === 'failed' || row.kind === 'unreachable').length
  const shown = showAll ? rows : rows.slice(0, Math.max(ROWS_SHOWN, pinned))
  const hiddenCount = rows.length - shown.length

  const total = scan.mints.length * scan.profileCount
  const progress = total === 0 ? 0 : Math.min(1, (scan.profile * scan.mints.length + scan.settled) / total)

  // Only what the mint confirmed counts as recovered; the rest is found, and said to be so.
  const allUnverified = found > 0 && totals.verifiedSats === 0
  const headline = allUnverified ? totals.unverifiedSats : totals.verifiedSats

  let verdict: { level: Level | 'busy'; text: string }
  if (scan.phase === 'starting') verdict = { level: 'busy', text: 'Looking up mints' }
  else if (running) verdict = { level: 'busy', text: current ? `Scanning ${mintLabel(current.mint.url)}` : 'Scanning' }
  else if (scan.phase === 'failed') verdict = { level: 'fail', text: scan.error ?? 'The scan couldn’t finish.' }
  else if (found === 0) {
    verdict =
      scan.phase === 'stopped'
        ? { level: 'info', text: 'Stopped before anything was found.' }
        : { level: 'info', text: 'No unspent ecash found for this seed phrase.' }
  } else if (totals.unverifiedSats > 0) verdict = { level: 'warn', text: allUnverified ? 'Not verified: the spent check failed' : 'Partly verified' }
  else verdict = { level: 'pass', text: scan.phase === 'stopped' ? 'Verified unspent · scan stopped early' : 'Verified unspent' }

  const exportRow = (row: MintRowView) => {
    if (!row.group) return
    setExporting({
      token: row.group.token,
      title: row.mint.info?.name || mintLabel(row.mint.url),
      subtitle: row.mint.info?.name ? mintLabel(row.mint.url) : undefined,
      amount: formatAmount(row.group.totalSats),
      icon: <MintIcon info={row.mint.info} url={row.mint.url} className="size-9" />,
      caution: row.group.verified ? undefined : 'The mint didn’t confirm these proofs are unspent, so a wallet may receive less than this.',
    })
  }

  return (
    <div className="flex w-full max-w-[760px] flex-col pt-6 max-sm:pt-4">
      <h1 className="sr-only">Recover your Cashu ecash.</h1>

      {/* Where the scan stands, and the one thing to do about it. */}
      <div className="flex min-h-12 w-full items-center gap-x-3 gap-y-1 rounded-[24px] border bg-pill py-[5px] pr-[5px] pl-3 shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-0.5 py-1 text-[13px] text-text-2">
          <span className="flex items-center gap-2 font-semibold whitespace-nowrap text-foreground">
            <img src={walletIcon(wallet)} alt="" width={24} height={24} className="size-6 flex-none rounded-[7px] object-cover shadow-[0_0_0_1px_var(--icon-ring)]" />
            {wallet.name}
          </span>
          <span className="flex basis-full flex-wrap items-center gap-x-2.5 whitespace-nowrap tabular-nums sm:basis-auto">
            {scan.profileCount > 1 && (
              <>
                <Dot />
                <span>
                  Profile {Math.min(scan.profile + 1, scan.profileCount)} of {scan.profileCount}
                </span>
                <span aria-hidden="true" className="text-pill-line sm:hidden">
                  ·
                </span>
              </>
            )}
            {scan.mints.length > 0 && (
              <>
                <Dot />
                <span>
                  {scan.phase === 'done' ? plural(scan.mints.length, 'mint') : `${scan.settled} of ${plural(scan.mints.length, 'mint')}`}
                </span>
                <span aria-hidden="true" className="text-pill-line sm:hidden">
                  ·
                </span>
              </>
            )}
            <Dot />
            <span>{formatDuration(elapsed)}</span>
          </span>
        </div>
        {running ? (
          <button type="button" className={cn(pillButton, 'h-9 px-4 text-[13px]')} onClick={onStop}>
            <span aria-hidden="true" className="size-2.5 rounded-[2px] bg-current" />
            Stop
          </button>
        ) : (
          <button type="button" className={cn(inkButton, 'h-9 px-4 text-[13px]')} onClick={onNewScan}>
            New scan
          </button>
        )}
      </div>

      <div
        role="progressbar"
        aria-label="Scan progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round((running ? progress : 1) * 100)}
        className={cn('mx-5 mt-2 h-[2px] overflow-hidden rounded-full bg-soft transition-opacity duration-300', !running && 'opacity-0')}
      >
        <div className="h-full rounded-full bg-foreground transition-[width] duration-300 ease-out" style={{ width: `${progress * 100}%` }} />
      </div>

      {/* The answer. */}
      <section aria-live="polite" className="mt-7 max-sm:mt-5">
        <p className={caption}>{allUnverified ? 'Found · unverified' : 'Recovered'}</p>
        <p className={cn('mt-1.5 text-[60px] leading-[1.02] font-[650] tracking-[-0.045em] tabular-nums max-sm:text-[44px]', found === 0 && running && 'text-muted-foreground')}>
          {headline.toLocaleString('en')} <span className="tracking-[-0.03em]">sat</span>
        </p>
        {found > 0 && (
          <p className="mt-2 text-[15px] text-text-2">
            {plural(totals.proofs, 'proof')} across {plural(totals.mints, 'mint')}
            {!allUnverified && totals.unverifiedSats > 0 && `, plus ${formatAmount(totals.unverifiedSats)} found but unverified`}
          </p>
        )}
        <p className={cn('mt-3 flex items-start gap-2 text-[14px] font-medium', verdict.level === 'pass' ? 'text-pass' : verdict.level === 'warn' ? 'text-warn' : verdict.level === 'fail' ? 'text-fail' : 'text-text-2')}>
          {verdict.level === 'busy' ? <span className="spinner mt-[3px] size-3.5" /> : <StatusMark level={verdict.level} className="mt-[2px] size-4" />}
          <span className="min-w-0 wrap-anywhere">{verdict.text}</span>
        </p>
        {!running && found === 0 && scan.phase === 'done' && (
          <p className="mt-2 max-w-[60ch] text-[13px] text-muted-foreground">
            The ecash may have been spent, or this phrase belongs to a different wallet: each wallet derives its keys its own way, so the same words give a different result under another one.
            {unreachable > 0 && ` ${plural(unreachable, 'mint')} didn’t answer and may be worth another scan.`}
          </p>
        )}
        {!running && allUnverified && (
          <p className="mt-2 max-w-[60ch] text-[13px] text-muted-foreground">
            The mint signed these proofs for your seed but didn’t say which are spent. Export the token and run it through Token cleaner to check again.
          </p>
        )}
      </section>

      {/* One row per mint. */}
      {rows.length > 0 && (
        <section className="mt-8 max-sm:mt-6" aria-labelledby="mints-title">
          <header className="mb-2.5 flex items-baseline justify-between gap-3 px-0.5">
            <h2 id="mints-title" className={caption}>
              Mints
            </h2>
            <span className={caption}>
              {totals.mints > 0 && `${totals.mints} with ecash · `}
              {rows.length} in all
            </span>
          </header>
          <ul className={cn(card, 'm-0 list-none divide-y overflow-hidden p-0')}>
            {shown.map((row) => (
              <MintRow key={row.mint.url} row={row} profiles={scan.profileCount > 1} onExport={exportRow} />
            ))}
          </ul>
          {(hiddenCount > 0 || (showAll && rows.length > Math.max(ROWS_SHOWN, pinned))) && (
            <button type="button" className={cn(pillButton, 'mt-3 h-8 px-3.5 text-[13px] font-medium text-text-2 pointer-coarse:h-9')} aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
              {showAll ? 'Show fewer' : `Show all ${rows.length} mints`}
            </button>
          )}
        </section>
      )}

      {/* The record of what was done, for those who want it. */}
      <section className="mt-8 border-t">
        <button
          type="button"
          aria-expanded={logOpen}
          aria-controls="scan-activity"
          onClick={() => setLogOpen(!logOpen)}
          className="flex w-full items-center gap-2 rounded-sm py-3.5 text-left text-[13px] font-medium"
        >
          <ChevronRight className={cn('size-3.5 flex-none transition-transform duration-150 motion-reduce:transition-none', logOpen && 'rotate-90')} />
          Scan activity
          <span className={cn(caption, 'ml-auto')}>{plural(scan.logs.length, 'event')}</span>
        </button>
        {logOpen && (
          <div id="scan-activity" className="arrive pb-2">
            <ProgressLog logs={scan.logs} />
          </div>
        )}
      </section>

      {exporting && <ExportDialog {...exporting} onClose={() => setExporting(null)} />}
    </div>
  )
}
