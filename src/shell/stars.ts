import { useEffect, useState } from 'react'

const KEY = 'cashu-suite:stars'
const HOUR = 3600_000

type Cached = { n: number | null; at: number }

function cached(): Cached | null {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    return value && typeof value.at === 'number' && Date.now() - value.at < HOUR ? value : null
  } catch {
    return null
  }
}

/** The repository's star count: the last hour's answer if there is one, otherwise asked for.
 *  Null while unknown and when there's no count to show (a private repo, no network), which is
 *  remembered for the hour too so the API isn't asked again on every visit. */
export function useGitHubStars(repo: string): number | null {
  const [stars, setStars] = useState<number | null>(() => cached()?.n ?? null)

  useEffect(() => {
    if (cached()) return
    let live = true
    fetch(`https://api.github.com/repos/${repo}`, { headers: { Accept: 'application/vnd.github+json' } })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        const n = typeof body?.stargazers_count === 'number' ? (body.stargazers_count as number) : null
        try {
          localStorage.setItem(KEY, JSON.stringify({ n, at: Date.now() } satisfies Cached))
        } catch {
          // No storage: ask again next time.
        }
        if (live) setStars(n)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [repo])

  return stars
}

/** 12, 1.2k, 12k. */
export function compactCount(n: number): string {
  return n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 10000 ? 1 : 0).replace(/\.0$/, '')}k`
}
