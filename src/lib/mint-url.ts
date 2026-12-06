// A mint's address in its one canonical spelling, as NUT-00 asks of the URL inside a token:
// lowercase scheme and host, no default port, no trailing slash. The path keeps its case
// (https://mint.minibits.cash/Bitcoin is not /bitcoin). cashu-ts 5 keeps its own version of this
// internal, so the suite carries one.

/** Throws, with the reason, for an address that can't be a mint's: not http(s), or carrying
 *  credentials, a query, a fragment or percent-encoding. */
export function normalizeMintUrl(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url.trim())
  } catch {
    throw new Error(`Invalid mint URL: ${url}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error(`Invalid mint URL scheme: ${parsed.protocol}`)
  if (parsed.username || parsed.password) throw new Error('Mint URL must not contain credentials')
  if (parsed.search || parsed.href.includes('?')) throw new Error('Mint URL must not contain query parameters')
  if (parsed.hash || parsed.href.includes('#')) throw new Error('Mint URL must not contain a fragment')
  if (/%[0-9a-f]{2}/i.test(parsed.pathname)) throw new Error('Mint URL path must not contain percent-encoded characters')
  return parsed.href.replace(/\/+$/, '')
}
