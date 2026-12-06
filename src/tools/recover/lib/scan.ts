// A scan's state, as one reducer: every mint has exactly one entry from the moment it's queued
// to its result, and what was found is kept apart from how the scan is going. Nothing here
// holds the seed, a token or a proof's secret beyond the results themselves, and the log is
// written only from mint addresses, keyset ids and counts.

import type { MintInfo } from './mint-info'
import { groupResultsByMint, type MintGroup, type MintResult, type ProgressEvent } from './restore'

export type MintStatus = 'queued' | 'scanning' | 'done' | 'unreachable' | 'not-scanned'

export interface MintState {
  url: string
  status: MintStatus
  /** Whether the mint answered in any pass (each profile is a pass over the mints). */
  reached: boolean
  /** Why the current pass skipped it, until the pass over it ends. */
  skipped: 'unreachable' | 'no-keysets' | null
  /** It answered, but has no sat keysets to restore from. */
  noKeysets: boolean
  /** The last restore error from this mint, in its words. */
  error: string | null
  info: MintInfo | null
}

export interface LogLine {
  /** Milliseconds since the scan began. */
  at: number
  level: 'info' | 'pass' | 'warn' | 'fail'
  text: string
}

export type ScanPhase = 'idle' | 'starting' | 'scanning' | 'done' | 'stopped' | 'failed'

export interface ScanState {
  phase: ScanPhase
  walletId: string
  source: 'discover' | 'manual'
  profileCount: number
  /** The profile being scanned, from 0. */
  profile: number
  mints: MintState[]
  /** Mints finished in the current profile's pass. */
  settled: number
  results: MintResult[]
  logs: LogLine[]
  startedAt: number
  endedAt: number | null
  error: string | null
}

export type ScanAction =
  | { type: 'start'; walletId: string; source: 'discover' | 'manual'; profileCount: number; at: number }
  | { type: 'mints'; urls: string[]; at: number }
  | { type: 'profile'; profile: number; at: number }
  | { type: 'event'; event: ProgressEvent; profile: number; at: number }
  | { type: 'info'; url: string; info: MintInfo }
  | { type: 'finish'; at: number }
  | { type: 'stop'; at: number }
  | { type: 'fail'; message: string; at: number }
  | { type: 'reset' }

export const idleScan: ScanState = {
  phase: 'idle',
  walletId: '',
  source: 'discover',
  profileCount: 1,
  profile: 0,
  mints: [],
  settled: 0,
  results: [],
  logs: [],
  startedAt: 0,
  endedAt: null,
  error: null,
}

const MAX_LOG_LINES = 1500

function log(state: ScanState, at: number, level: LogLine['level'], text: string): LogLine[] {
  const logs = [...state.logs, { at: at - state.startedAt, level, text }]
  return logs.length > MAX_LOG_LINES ? logs.slice(-MAX_LOG_LINES) : logs
}

const patch = (mints: MintState[], url: string, change: (mint: MintState) => MintState) => mints.map((m) => (m.url === url ? change(m) : m))

const logLevel: Partial<Record<ProgressEvent['type'], LogLine['level']>> = { found: 'pass', error: 'fail', 'mint-skip': 'warn' }

function applyEvent(state: ScanState, event: ProgressEvent, profile: number, at: number): ScanState {
  const url = event.mintUrl
  let { mints, settled, results } = state

  if (url) {
    switch (event.type) {
      case 'probing':
        if (!event.keysetId) mints = patch(mints, url, (m) => ({ ...m, status: 'scanning', skipped: null }))
        break
      case 'mint-skip':
        mints = patch(mints, url, (m) => ({ ...m, skipped: event.reason ?? 'unreachable' }))
        break
      case 'error':
        mints = patch(mints, url, (m) => ({ ...m, error: event.message }))
        break
      case 'found':
        if (event.result) results = [...results, { ...event.result, profileIndex: profile }]
        break
      case 'mint-done':
        settled += 1
        mints = patch(mints, url, (m) => {
          const reached = m.reached || m.skipped !== 'unreachable'
          return { ...m, reached, noKeysets: m.skipped === 'no-keysets', status: reached ? 'done' : 'unreachable', skipped: null }
        })
        break
    }
  }

  // A mint's own ending says nothing new, and the scan's ending is written when it's known how.
  const quiet = event.type === 'mint-done' || event.type === 'done' || event.type === 'discovery'
  return { ...state, mints, settled, results, logs: quiet ? state.logs : log(state, at, logLevel[event.type] ?? 'info', event.message) }
}

export function scanReducer(state: ScanState, action: ScanAction): ScanState {
  switch (action.type) {
    case 'start':
      return {
        ...idleScan,
        phase: 'starting',
        walletId: action.walletId,
        source: action.source,
        profileCount: action.profileCount,
        startedAt: action.at,
        logs: [{ at: 0, level: 'info', text: action.source === 'manual' ? 'Scanning one mint' : 'Looking up mints' }],
      }
    case 'mints':
      return {
        ...state,
        phase: 'scanning',
        mints: action.urls.map((url) => ({ url, status: 'queued', reached: false, skipped: null, noKeysets: false, error: null, info: null })),
        logs: state.source === 'manual' ? state.logs : log(state, action.at, 'info', `Found ${action.urls.length} mints to scan`),
      }
    case 'profile':
      return {
        ...state,
        profile: action.profile,
        settled: 0,
        logs: state.profileCount > 1 ? log(state, action.at, 'info', `Profile ${action.profile + 1} of ${state.profileCount}`) : state.logs,
      }
    case 'event':
      return applyEvent(state, action.event, action.profile, action.at)
    case 'info':
      return { ...state, mints: patch(state.mints, action.url, (m) => ({ ...m, info: action.info })) }
    case 'finish':
      return { ...state, phase: 'done', endedAt: action.at, logs: log(state, action.at, 'info', 'Scan complete') }
    case 'stop':
    case 'fail': {
      // A mint that was mid-scan keeps what an earlier pass learned of it, or counts as not scanned.
      const mints = state.mints.map((m): MintState =>
        m.status === 'scanning' ? { ...m, status: m.reached ? 'done' : 'not-scanned' } : m.status === 'queued' ? { ...m, status: 'not-scanned' } : m,
      )
      return action.type === 'stop'
        ? { ...state, phase: 'stopped', mints, endedAt: action.at, logs: log(state, action.at, 'warn', 'Scan stopped') }
        : { ...state, phase: 'failed', mints, endedAt: action.at, error: action.message, logs: log(state, action.at, 'fail', action.message) }
    }
    case 'reset':
      return idleScan
  }
}

export type RowKind = 'recovered' | 'unverified' | 'scanning' | 'failed' | 'unreachable' | 'empty' | 'queued' | 'not-scanned'

export interface MintRowView {
  mint: MintState
  group: MintGroup | null
  kind: RowKind
}

const rank: Record<RowKind, number> = { recovered: 0, unverified: 0, scanning: 1, failed: 2, unreachable: 2, empty: 3, queued: 4, 'not-scanned': 4 }

/** One row per mint: mints holding ecash first, then the one being scanned, the ones that need
 *  another try, the empty ones, and those still waiting. Scan order within each. */
export function mintRows(state: ScanState): MintRowView[] {
  const groups = new Map(groupResultsByMint(state.results).map((g) => [g.mintUrl, g]))
  const rows = state.mints.map((mint): MintRowView => {
    const group = groups.get(mint.url) ?? null
    const kind: RowKind =
      mint.status === 'scanning'
        ? 'scanning'
        : group
          ? group.verified ? 'recovered' : 'unverified'
          : mint.status === 'queued' || mint.status === 'not-scanned' || mint.status === 'unreachable'
            ? mint.status
            : mint.error ? 'failed' : 'empty'
    return { mint, group, kind }
  })
  const order = (row: MintRowView) => (row.group ? 0 : rank[row.kind])
  return rows.map((row, i) => ({ row, i })).sort((a, b) => order(a.row) - order(b.row) || a.i - b.i).map(({ row }) => row)
}

export interface ScanTotals {
  verifiedSats: number
  unverifiedSats: number
  proofs: number
  mints: number
}

export function scanTotals(state: ScanState): ScanTotals {
  const groups = groupResultsByMint(state.results)
  return {
    verifiedSats: groups.reduce((sum, g) => sum + g.verifiedSats, 0),
    unverifiedSats: groups.reduce((sum, g) => sum + g.unverifiedSats, 0),
    proofs: groups.reduce((sum, g) => sum + g.proofs.length, 0),
    mints: groups.length,
  }
}
