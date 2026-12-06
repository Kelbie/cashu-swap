import { describe, expect, test } from 'bun:test'
import { mergeDiscoveredMints, normalizeMintUrl } from './mint-discovery'

describe('normalizeMintUrl', () => {
  test('lowercases origin, strips trailing slashes, preserves path case', () => {
    expect(normalizeMintUrl('HTTPS://Mint.Minibits.Cash/Bitcoin///')).toBe('https://mint.minibits.cash/Bitcoin')
    expect(normalizeMintUrl('mint.sovran.money/')).toBe('https://mint.sovran.money')
    expect(normalizeMintUrl('not a url')).toBeNull()
    expect(normalizeMintUrl('')).toBeNull()
  })
})

describe('mergeDiscoveredMints', () => {
  test('deduplicates across Nostr and HTTP auditors and keeps NIP-87 ratings', () => {
    const merged = mergeDiscoveredMints([
      {
        source: 'nip87',
        items: [
          { url: 'https://mint.minibits.cash/Bitcoin/', recommendations: 12, rating: 4.8 },
          { url: 'https://mint.sovran.money', recommendations: 5, rating: 4.9 },
        ],
      },
      {
        source: 'mintradar',
        items: [
          { url: 'https://MINT.MINIBITS.CASH/Bitcoin' },
          { url: 'https://forge.flashapp.me/' },
        ],
      },
      {
        source: 'imf-gg',
        items: [
          { url: 'https://forge.flashapp.me' },
          { url: 'https://mint.minibits.cash/Bitcoin' },
        ],
      },
    ])

    expect(merged).toHaveLength(3)
    expect(merged[0]).toEqual({
      url: 'https://mint.minibits.cash/Bitcoin',
      recommendations: 12,
      rating: 4.8,
      sources: ['nip87', 'mintradar', 'imf-gg'],
    })
    expect(merged[1]?.url).toBe('https://mint.sovran.money')
    expect(merged[2]).toEqual({
      url: 'https://forge.flashapp.me',
      recommendations: 0,
      rating: null,
      sources: ['mintradar', 'imf-gg'],
    })
  })
})
