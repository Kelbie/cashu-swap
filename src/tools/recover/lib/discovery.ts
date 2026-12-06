import { discoverMints, normalizeMintUrl } from '@/lib/mint-discovery'

export { normalizeMintUrl }

const SOVRAN_MINT = 'https://mint.sovran.money'

const RECOMMENDED_MINTS: string[] = [
  'https://mint.minibits.cash/Bitcoin',
]

/** Fetch merged mint list from Nostr NIP-87 relays and public HTTP mint auditors
 *  (MintRadar, IMF.gg, Cashu Auditor), with primaryMint first and deduplicated. */
export async function fetchMints(primaryMint?: string): Promise<string[]> {
  let discoveredUrls: string[] = []
  try {
    const discovered = await discoverMints()
    discoveredUrls = discovered.map((m) => m.url)
  } catch {
    // Auditors/relays unreachable — continue with fallback mints
  }

  const priority: string[] = []
  const normalizedPrimary = primaryMint ? normalizeMintUrl(primaryMint) : null
  if (normalizedPrimary) priority.push(normalizedPrimary)
  if (SOVRAN_MINT !== normalizedPrimary) priority.push(SOVRAN_MINT)

  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of [...priority, ...discoveredUrls, ...RECOMMENDED_MINTS]) {
    const url = normalizeMintUrl(raw)
    if (url && !seen.has(url)) {
      seen.add(url)
      result.push(url)
    }
  }
  return result
}
