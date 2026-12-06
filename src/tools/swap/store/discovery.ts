import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Candidate } from '@/tools/swap/lib/nostr'
import { probeProvider, type ProviderInfo } from '@/tools/swap/lib/provider'

export type Discovered = ProviderInfo & Candidate

/** Results stay fresh for six hours; after that a background refresh runs on next use. */
const FRESH_MS = 6 * 60 * 60 * 1000

interface DiscoveryState {
  found: Discovered[]
  checkedAt: number | null
  phase: 'idle' | 'relays' | 'checking'
  checked: number
  total: number
  refresh: () => Promise<void>
  ensureFresh: () => void
}

let running: Promise<void> | null = null

export const useDiscovery = create<DiscoveryState>()(
  persist(
    (set, get) => ({
      found: [],
      checkedAt: null,
      phase: 'idle',
      checked: 0,
      total: 0,
      refresh: () => {
        running ??= (async () => {
          set({ phase: 'relays', checked: 0, total: 0 })
          try {
            // Query Nostr NIP-87 relays + public HTTP mint auditors (MintRadar, IMF.gg, Cashu Auditor), deduplicated.
            const [{ discoverMints }, { forEachLimited }] = await Promise.all([
              import('@/lib/mint-discovery'),
              import('@/tools/swap/lib/nostr'),
            ])
            const candidates = await discoverMints()
            set({ phase: 'checking', total: candidates.length })
            const found: Discovered[] = []
            await forEachLimited(candidates, 8, async (c) => {
              try {
                const info = await probeProvider(c.url, 6000)
                if (found.some((f) => f.url === info.url)) return
                const item = { ...c, ...info }
                found.push(item)
                // Keep showing the previous results while the refresh streams in.
                set((s) => ({ found: [...s.found.filter((f) => f.url !== item.url), item] }))
              } finally {
                set((s) => ({ checked: s.checked + 1 }))
              }
            })
            set({ found, checkedAt: Date.now() })
          } finally {
            set({ phase: 'idle' })
            running = null
          }
        })()
        return running
      },
      ensureFresh: () => {
        const { checkedAt, phase } = get()
        if (phase === 'idle' && (!checkedAt || Date.now() - checkedAt > FRESH_MS)) void get().refresh().catch(() => undefined)
      },
    }),
    {
      name: 'cashew-flip.discovery',
      partialize: ({ found, checkedAt }) => ({ found, checkedAt }),
    },
  ),
)
