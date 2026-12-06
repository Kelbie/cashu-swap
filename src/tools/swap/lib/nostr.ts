import { SimplePool } from 'nostr-tools/pool'
import { normalizeUrl } from './provider'

/**
 * NIP-87 discovery: providers announce themselves with kind 38172 events and
 * users recommend them with kind 38000 events. Nostr is the only discovery
 * source; there is no directory server.
 */
export const RELAYS = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.nostr.band',
  'wss://relay.8333.space',
]

export interface Candidate {
  url: string
  recommendations: number
  rating: number | null
}

function parseRating(content: string): number | null {
  const m = content.match(/^\s*\[(\d)\s*\/\s*5\]/)
  const r = m ? Number(m[1]) : NaN
  return r >= 1 && r <= 5 ? r : null
}

function urlTags(tags: string[][]): string[] {
  return tags.filter((t) => t[0] === 'u' && /^https?:\/\//.test(t[1] ?? '')).map((t) => normalizeUrl(t[1]))
}

export async function discoverCandidates(maxWait = 6000): Promise<Candidate[]> {
  const pool = new SimplePool()
  try {
    const [announcements, recommendations] = await Promise.all([
      pool.querySync(RELAYS, { kinds: [38172], limit: 1000 }, { maxWait }),
      pool.querySync(RELAYS, { kinds: [38000], '#k': ['38172'], limit: 3000 }, { maxWait }),
    ])
    const byUrl = new Map<string, { authors: Set<string>; ratings: number[] }>()
    const entry = (url: string) => {
      let e = byUrl.get(url)
      if (!e) byUrl.set(url, (e = { authors: new Set(), ratings: [] }))
      return e
    }
    for (const ev of announcements) for (const url of urlTags(ev.tags)) entry(url)
    for (const ev of recommendations) {
      const rating = parseRating(ev.content)
      for (const url of urlTags(ev.tags)) {
        const e = entry(url)
        if (e.authors.has(ev.pubkey)) continue
        e.authors.add(ev.pubkey)
        if (rating) e.ratings.push(rating)
      }
    }
    return [...byUrl.entries()]
      .map(([url, e]) => ({
        url,
        recommendations: e.authors.size,
        rating: e.ratings.length ? e.ratings.reduce((a, b) => a + b, 0) / e.ratings.length : null,
      }))
      .sort((a, b) => b.recommendations - a.recommendations)
  } finally {
    pool.close(RELAYS)
  }
}

/** Run `fn` over `items` with bounded concurrency, reporting each settled result as it lands. */
export async function forEachLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]
      await fn(item).catch(() => undefined)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}
