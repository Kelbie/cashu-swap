import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Destination } from '@/tools/swap/lib/destination'
import type { Direction, ProviderInfo } from '@/tools/swap/lib/provider'

export type SwapStatus =
  | 'awaiting_deposit' // deposit address/invoice shown, nothing (or not enough) received yet
  | 'paying' // payout submitted to the provider
  | 'complete'
  | 'needs_attention' // funds are held for this swap but the payout could not go out; user can retry
  | 'cancelled'

export type AttentionKind =
  | 'retry' // transient failure, retry as-is
  | 'new_invoice' // the invoice expired or failed; ask for a fresh one
  | 'top_up' // deposit fell short of what the payout needs

export interface SwapEvent {
  at: number
  text: string
}

export interface Deposit {
  method: 'bolt11' | 'onchain'
  quoteId: string
  request: string
  /** Amount the user is asked to send. */
  amount: number
  expiresAt: number | null
}

export interface Swap {
  id: string
  createdAt: number
  updatedAt: number
  direction: Direction
  providerUrl: string
  /** Sats that should land at the destination. */
  payout: number
  destination: Destination
  /** Onchain payouts: preferred confirmation target in blocks. */
  targetBlocks?: number
  /** Fee reserve quoted when the swap was created; the deposit is sized from it. */
  quotedReserve: number
  /** Deposits made for this swap; top-ups append another. Empty for spare-balance sends. */
  deposits: Deposit[]
  /** Sats credited to the wallet for this swap (deposits, or spare balance assigned to it). */
  funded: number
  /** Spare balance assigned to this swap (sends from spare). */
  assigned?: number
  /** Sats this swap needs in total before it can pay out. */
  needed: number
  status: SwapStatus
  attention?: { kind: AttentionKind; message: string }
  /** When the user acknowledged the onchain deposit rules for the current address. */
  depositAckAt?: number
  meltOperationId?: string
  result?: { outpoint?: string; preimage?: string; feePaid?: number }
  log: SwapEvent[]
}

export interface Provider extends ProviderInfo {
  enabled: boolean
}

interface AppState {
  onboarded: boolean
  /** When the user confirmed the phrase is written down, or saved a backup file. */
  backedUpAt: number | null
  /** When a backup file was last downloaded. */
  fileBackupAt: number | null
  /** Consent to query mempool.space for onchain deposits; null until the user is asked. */
  mempoolUpdates: boolean | null
  providers: Record<string, Provider>
  /** Pinned provider, or null to pick automatically per swap. */
  pinnedProvider: string | null
  swaps: Swap[]
  /** Live wallet total across providers, from coco. Not persisted. */
  walletTotal: number
  setOnboarded: (v: boolean) => void
  markBackedUp: () => void
  markFileBackup: () => void
  setMempoolUpdates: (v: boolean) => void
  upsertProvider: (p: ProviderInfo, enabled?: boolean) => void
  setProviderEnabled: (url: string, enabled: boolean) => void
  removeProvider: (url: string) => void
  pinProvider: (url: string | null) => void
  addSwap: (s: Swap) => void
  updateSwap: (id: string, patch: Partial<Swap>, logText?: string) => void
  setWalletTotal: (n: number) => void
  replaceAll: (data: Pick<AppState, 'providers' | 'swaps' | 'pinnedProvider'>) => void
}

export const OPEN_STATUSES: SwapStatus[] = ['awaiting_deposit', 'paying', 'needs_attention']

export const useApp = create<AppState>()(
  persist(
    (set) => ({
      onboarded: false,
      backedUpAt: null,
      fileBackupAt: null,
      mempoolUpdates: null,
      providers: {},
      pinnedProvider: null,
      swaps: [],
      walletTotal: 0,
      setOnboarded: (onboarded) => set({ onboarded }),
      markBackedUp: () => set({ backedUpAt: Date.now() }),
      markFileBackup: () => set({ backedUpAt: Date.now(), fileBackupAt: Date.now() }),
      setMempoolUpdates: (mempoolUpdates) => set({ mempoolUpdates }),
      upsertProvider: (p, enabled) =>
        set((s) => ({
          providers: {
            ...s.providers,
            [p.url]: { ...p, enabled: enabled ?? s.providers[p.url]?.enabled ?? true },
          },
        })),
      setProviderEnabled: (url, enabled) =>
        set((s) => (s.providers[url] ? { providers: { ...s.providers, [url]: { ...s.providers[url], enabled } } } : s)),
      removeProvider: (url) =>
        set((s) => {
          const providers = { ...s.providers }
          delete providers[url]
          return { providers, pinnedProvider: s.pinnedProvider === url ? null : s.pinnedProvider }
        }),
      pinProvider: (pinnedProvider) => set({ pinnedProvider }),
      addSwap: (swap) => set((s) => ({ swaps: [swap, ...s.swaps] })),
      updateSwap: (id, patch, logText) =>
        set((s) => ({
          swaps: s.swaps.map((w) =>
            w.id === id
              ? {
                  ...w,
                  ...patch,
                  updatedAt: Date.now(),
                  log: logText ? [...w.log, { at: Date.now(), text: logText }] : w.log,
                }
              : w,
          ),
        })),
      setWalletTotal: (walletTotal) => set({ walletTotal }),
      replaceAll: (data) => set(data),
    }),
    {
      name: 'cashew-flip.state',
      version: 1,
      partialize: ({ walletTotal: _, ...rest }) => rest,
    },
  ),
)

/** Sats held for open swaps; they belong to a destination, not to the user's spare balance. */
export function heldForSwaps(swaps: Swap[]): number {
  return swaps.filter((s) => OPEN_STATUSES.includes(s.status)).reduce((sum, s) => sum + s.funded, 0)
}
