/**
 * Shared multi-source Cashu mint discovery used by both Swap and Recover.
 * Mirrors Sovran's direct discovery architecture (no nagg / central directory):
 * queries Nostr NIP-87 relays plus public HTTP mint auditors in parallel and
 * deduplicates by canonical URL (lowercased scheme+host, path case preserved,
 * trailing slashes stripped).
 */

export type MintDiscoverySource = 'nip87' | 'mintradar' | 'imf-gg' | 'cashu-audit'

export interface DiscoveredMintCandidate {
  url: string
  recommendations: number
  rating: number | null
  sources: MintDiscoverySource[]
}

const AUDITOR_TIMEOUT_MS = 8_000
const MAX_IMF_PAGES = 20

export const MINTRADAR_URL = 'https://mintradar.org/api/v1/wallets/mints'
export const IMF_URL = 'https://imf.gg/api/mints'
export const CASHU_AUDIT_URL = 'https://api.audit.8333.space/mints/'

/** Canonical mint URL: https/http only, lowercase origin, path case preserved, no trailing slash. */
export function normalizeMintUrl(input: string): string | null {
  let text = input.trim()
  if (!text) return null
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (!url.hostname.includes('.') && url.hostname !== 'localhost') return null
  const pathname = url.pathname.replace(/\/+$/, '')
  return `${url.origin.toLowerCase()}${pathname}`
}

function validHttpsMintUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!/^https:\/\//i.test(trimmed)) return null
  return normalizeMintUrl(trimmed)
}

async function fetchJson(url: string, timeoutMs = AUDITOR_TIMEOUT_MS, signal?: AbortSignal): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

async function fetchMintRadar(signal?: AbortSignal): Promise<string[]> {
  const raw = await fetchJson(MINTRADAR_URL, AUDITOR_TIMEOUT_MS, signal)
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { mints?: unknown }).mints)
      ? (raw as { mints: unknown[] }).mints
      : []
  const urls: string[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const row = item as { url?: unknown; status?: unknown }
    if (row.status === 'offline' || row.status === 'archived') continue
    const url = validHttpsMintUrl(row.url)
    if (url) urls.push(url)
  }
  return urls
}

async function fetchImf(signal?: AbortSignal): Promise<string[]> {
  const urls: string[] = []
  const seen = new Set<string>()
  for (let page = 1; page <= MAX_IMF_PAGES; page++) {
    if (signal?.aborted) break
    let raw: unknown
    try {
      raw = await fetchJson(`${IMF_URL}?page=${page}`, AUDITOR_TIMEOUT_MS, signal)
    } catch {
      if (page === 1) throw new Error('imf-gg failed')
      break
    }
    const envelope = raw && typeof raw === 'object' ? (raw as { mints?: unknown; total?: unknown }) : {}
    const list = Array.isArray(envelope.mints) ? envelope.mints : []
    let added = 0
    for (const item of list) {
      const url = item && typeof item === 'object' ? validHttpsMintUrl((item as { url?: unknown }).url) : null
      if (!url || seen.has(url)) continue
      seen.add(url)
      urls.push(url)
      added += 1
    }
    const total = typeof envelope.total === 'number' ? envelope.total : undefined
    if (added === 0 || (total !== undefined && seen.size >= total)) break
  }
  return urls
}

async function fetchCashuAudit(signal?: AbortSignal): Promise<string[]> {
  const raw = await fetchJson(CASHU_AUDIT_URL, AUDITOR_TIMEOUT_MS, signal)
  if (!Array.isArray(raw)) return []
  const urls: string[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const row = item as { url?: unknown; state?: unknown }
    if (row.state === 'ERROR') continue
    const url = validHttpsMintUrl(row.url)
    if (url) urls.push(url)
  }
  return urls
}

export interface RawSourceBatch {
  source: MintDiscoverySource
  items: Array<{ url: string; recommendations?: number; rating?: number | null }>
}

/** Merge & deduplicate mint candidates from multiple sources, preserving NIP-87 ratings/counts
 *  and ranking mints backed by more sources & recommendations first. */
export function mergeDiscoveredMints(batches: readonly RawSourceBatch[]): DiscoveredMintCandidate[] {
  const byUrl = new Map<string, DiscoveredMintCandidate>()

  for (const batch of batches) {
    for (const item of batch.items) {
      const url = normalizeMintUrl(item.url)
      if (!url) continue
      const existing = byUrl.get(url)
      if (!existing) {
        byUrl.set(url, {
          url,
          recommendations: item.recommendations ?? 0,
          rating: item.rating ?? null,
          sources: [batch.source],
        })
        continue
      }
      if (!existing.sources.includes(batch.source)) existing.sources.push(batch.source)
      if ((item.recommendations ?? 0) > existing.recommendations) {
        existing.recommendations = item.recommendations ?? 0
      }
      if (existing.rating === null && item.rating !== undefined && item.rating !== null) {
        existing.rating = item.rating
      }
    }
  }

  return [...byUrl.values()].sort((a, b) => {
    if (b.recommendations !== a.recommendations) return b.recommendations - a.recommendations
    if (b.sources.length !== a.sources.length) return b.sources.length - a.sources.length
    return a.url.localeCompare(b.url)
  })
}

/** Query Nostr NIP-87 relays + public HTTP mint auditors in parallel and return deduplicated mints. */
export async function discoverMints(options: { signal?: AbortSignal; maxNostrWaitMs?: number } = {}): Promise<DiscoveredMintCandidate[]> {
  const { signal, maxNostrWaitMs = 6_000 } = options

  const nostrTask = (async (): Promise<RawSourceBatch> => {
    const { discoverCandidates } = await import('@/tools/swap/lib/nostr')
    const list = await discoverCandidates(maxNostrWaitMs)
    return { source: 'nip87', items: list }
  })()

  const mintRadarTask = (async (): Promise<RawSourceBatch> => ({
    source: 'mintradar',
    items: (await fetchMintRadar(signal)).map((url) => ({ url })),
  }))()

  const imfTask = (async (): Promise<RawSourceBatch> => ({
    source: 'imf-gg',
    items: (await fetchImf(signal)).map((url) => ({ url })),
  }))()

  const cashuAuditTask = (async (): Promise<RawSourceBatch> => ({
    source: 'cashu-audit',
    items: (await fetchCashuAudit(signal)).map((url) => ({ url })),
  }))()

  const settled = await Promise.allSettled([nostrTask, mintRadarTask, imfTask, cashuAuditTask])
  const batches: RawSourceBatch[] = []
  for (const res of settled) {
    if (res.status === 'fulfilled') batches.push(res.value)
  }
  return mergeDiscoveredMints(batches)
}
