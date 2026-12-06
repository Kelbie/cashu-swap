import { useId, useState, type ReactNode } from 'react'
import { formatAmount, mintLabel, plural } from '../lib/format'
import type { MintInfo } from '../lib/mint-info'
import type { MintRowView, RowKind } from '../lib/scan'
import { ChevronRight, QrCode, StatusMark } from './icons'
import { cn, pillButton } from './ui'

/** A mint's own icon, or its initial on a tile until (or unless) one loads. */
export function MintIcon({ info, url, className = 'size-8' }: { info: MintInfo | null; url: string; className?: string }) {
  const [broken, setBroken] = useState(false)
  const name = info?.name || mintLabel(url)
  return (
    <span
      aria-hidden="true"
      className={cn('flex flex-none items-center justify-center overflow-hidden rounded-full bg-soft text-[13px] font-semibold text-muted-foreground shadow-[0_0_0_1px_var(--icon-ring)]', className)}
    >
      {info?.icon_url && !broken ? (
        <img src={info.icon_url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} className="size-full object-cover" />
      ) : (
        name.charAt(0).toUpperCase()
      )}
    </span>
  )
}

const badges: Record<RowKind, { label: string; tone: string; mark?: 'pass' | 'warn' | 'fail' }> = {
  recovered: { label: 'Recovered', tone: 'text-pass', mark: 'pass' },
  unverified: { label: 'Found · unverified', tone: 'text-warn', mark: 'warn' },
  scanning: { label: 'Scanning', tone: 'text-foreground' },
  failed: { label: 'Scan failed', tone: 'text-fail', mark: 'fail' },
  unreachable: { label: 'Unreachable', tone: 'text-warn', mark: 'warn' },
  empty: { label: 'Nothing found', tone: 'text-muted-foreground' },
  queued: { label: 'Queued', tone: 'text-muted-foreground' },
  'not-scanned': { label: 'Not scanned', tone: 'text-muted-foreground' },
}

export function StatusBadge({ kind, className }: { kind: RowKind; className?: string }) {
  const badge = badges[kind]
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-[13px] font-medium whitespace-nowrap', badge.tone, className)}>
      {kind === 'scanning' ? <span className="spinner size-3.5" /> : badge.mark && <StatusMark level={badge.mark} className="size-3.5" />}
      {badge.label}
    </span>
  )
}

/** What a row's status means, for someone deciding what to do about it. */
function explain({ mint, group, kind }: MintRowView): string {
  switch (kind) {
    case 'recovered':
      return 'The mint confirmed these proofs are unspent.'
    case 'unverified':
      return 'The mint signed these proofs but didn’t answer the spent check, so some may already be spent. Token cleaner can check the exported token again.'
    case 'scanning':
      return group ? 'Scanning again for another profile.' : 'Asking the mint what it signed for this seed.'
    case 'failed':
      return mint.error ?? 'The mint returned an error while restoring.'
    case 'unreachable':
      return 'The mint didn’t answer. Anything it holds is still there: scan it again later.'
    case 'empty':
      return mint.noKeysets ? 'This mint has no keysets in sats to restore from.' : 'This seed has no unspent ecash at this mint.'
    case 'queued':
      return 'Waiting its turn.'
    case 'not-scanned':
      return 'The scan ended before it got to this mint.'
  }
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-4 gap-y-0.5 border-t py-2.5 text-[13px] sm:grid-cols-[132px_minmax(0,1fr)]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="m-0 min-w-0 wrap-anywhere">{children}</dd>
    </div>
  )
}

interface Props {
  row: MintRowView
  /** Whether the scan covers more than one profile, so which ones matters. */
  profiles: boolean
  onExport: (row: MintRowView) => void
}

/** One mint, from queued to its result: a line that says where things stand, and the detail
 *  behind it on request. */
export function MintRow({ row, profiles, onExport }: Props) {
  const [open, setOpen] = useState(false)
  const detailsId = useId()
  const { mint, group, kind } = row
  // A mint that hasn't given its name goes by its address, said once.
  const name = mint.info?.name
  const quiet = !group && kind !== 'scanning'

  return (
    <li className="group/row">
      <div className="relative flex min-h-[60px] items-center gap-3 px-4 py-2.5 transition-colors duration-100 hover:bg-pill-hover/50 sm:px-5">
        <MintIcon info={mint.info} url={mint.url} />
        <div className="min-w-0 flex-1">
          {/* The whole row opens the detail; the export button sits above that target. */}
          <button
            type="button"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen(!open)}
            className={cn('block max-w-full truncate rounded-sm text-left text-[14px] leading-5 font-medium after:absolute after:inset-0 after:content-[\'\']', quiet && 'text-text-2')}
          >
            {name ?? mintLabel(mint.url)}
          </button>
          {name && <p className="truncate font-mono text-[11px] leading-4 text-muted-foreground max-sm:hidden">{mintLabel(mint.url)}</p>}
          <StatusBadge kind={kind} className="text-[12px] sm:hidden" />
        </div>
        <StatusBadge kind={kind} className="max-sm:hidden" />
        {group && <span className="min-w-[84px] text-right text-[14px] font-semibold whitespace-nowrap tabular-nums max-sm:min-w-0">{formatAmount(group.totalSats)}</span>}
        {group && (
          <button type="button" className={cn(pillButton, 'z-[1] h-8 px-3 text-[13px] pointer-coarse:h-9')} onClick={() => onExport(row)}>
            <QrCode className="size-3.5 max-sm:hidden" />
            Export<span className="max-sm:sr-only"> token</span>
          </button>
        )}
        <ChevronRight className={cn('size-4 flex-none text-muted-foreground transition-transform duration-150 motion-reduce:transition-none', open && 'rotate-90')} />
      </div>

      {open && (
        <dl id={detailsId} className="arrive m-0 px-4 pb-2 sm:pr-5 sm:pl-[64px]">
          <Detail label="Status">{explain(row)}</Detail>
          <Detail label="Mint URL">
            <span className="font-mono text-[12px]">{mint.url}</span>
          </Detail>
          {group && (
            <>
              <Detail label="Proofs">
                {plural(group.proofs.length, 'proof')}
                {group.unverifiedSats > 0 && group.verifiedSats > 0 && (
                  <span className="text-muted-foreground">
                    {' '}
                    ({formatAmount(group.verifiedSats)} verified, {formatAmount(group.unverifiedSats)} unverified)
                  </span>
                )}
              </Detail>
              <Detail label={group.keysetIds.length === 1 ? 'Keyset' : 'Keysets'}>
                <span className="font-mono text-[12px]">{group.keysetIds.join(', ')}</span>
              </Detail>
              {profiles && <Detail label={group.profileIndexes.length === 1 ? 'Profile' : 'Profiles'}>{group.profileIndexes.map((i) => i + 1).join(', ')}</Detail>}
            </>
          )}
          {mint.info?.version && <Detail label="Software">{mint.info.version}</Detail>}
        </dl>
      )}
    </li>
  )
}
