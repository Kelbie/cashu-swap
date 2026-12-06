import { useApp, type Provider, type Swap } from '@/tools/swap/store/app'
import { getPhrase, isValidPhrase, normalizePhrase, replacePhrase } from './wallet'

/**
 * A backup is the recovery phrase plus the swap journal. The phrase alone can
 * recover every coin from the providers; the journal tells the app which
 * payouts those coins were meant for, so unfinished swaps can be resumed.
 */
export interface BackupFile {
  app: 'cashew-flip'
  version: 1
  createdAt: number
  phrase: string
  providers: Record<string, Provider>
  pinnedProvider: string | null
  swaps: Swap[]
}

const PENDING_RESTORE = 'cashew-flip.pending-restore'

export function buildBackup(): BackupFile {
  const { providers, pinnedProvider, swaps } = useApp.getState()
  return { app: 'cashew-flip', version: 1, createdAt: Date.now(), phrase: getPhrase() ?? '', providers, pinnedProvider, swaps }
}

export function downloadBackup(): void {
  const backup = buildBackup()
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `cashu-swap-backup-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(a.href)
  useApp.getState().markFileBackup()
}

export function parseBackup(text: string): BackupFile {
  const data = JSON.parse(text)
  if (data?.app !== 'cashew-flip' || data.version !== 1 || !isValidPhrase(data.phrase ?? '')) {
    throw new Error("That file isn't a Cashu Swap backup.")
  }
  return data as BackupFile
}

/**
 * Load a backup or bare phrase into this browser. If the phrase differs from
 * the current one the local wallet is wiped first; either way the next start
 * rescans every provider for coins.
 */
export async function importBackup(input: BackupFile | string): Promise<void> {
  const phrase = normalizePhrase(typeof input === 'string' ? input : input.phrase)
  if (!isValidPhrase(phrase)) throw new Error("That recovery phrase isn't valid.")
  if (phrase !== getPhrase()) await replacePhrase(phrase)
  if (typeof input !== 'string') {
    const current = useApp.getState()
    const swaps = [...input.swaps, ...current.swaps.filter((s) => !input.swaps.some((b) => b.id === s.id))]
    current.replaceAll({
      providers: { ...current.providers, ...input.providers },
      pinnedProvider: input.pinnedProvider,
      swaps,
    })
  }
  useApp.getState().setOnboarded(true)
  localStorage.setItem(PENDING_RESTORE, '1')
}

export function takePendingRestore(): boolean {
  const pending = localStorage.getItem(PENDING_RESTORE) === '1'
  localStorage.removeItem(PENDING_RESTORE)
  return pending
}
