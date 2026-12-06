/**
 * BIP-321 `bitcoin:` payment URIs (the successor to BIP-21).
 *
 * The amount is a request, not a constraint: BIP-321 defines no `req-` key
 * that forces an amount, and wallets may let the user edit it. Callers must
 * still warn about the provider's per-transaction limits.
 */

/** Decimal BTC with no exponent and no trailing zeros, as BIP-321 requires. */
export function satsToBtcString(sats: number): string {
  if (!Number.isSafeInteger(sats) || sats < 0) throw new RangeError('sats must be a non-negative integer')
  const whole = Math.floor(sats / 1e8)
  const frac = String(sats % 1e8).padStart(8, '0').replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : String(whole)
}

export function bip321Uri(address: string, opts: { sats?: number; label?: string; message?: string } = {}): string {
  const params: string[] = []
  // Non-mainnet segwit addresses go in a query key named after their HRP, never in the body.
  const hrp = /^(tb|bcrt)1/i.exec(address)?.[1]?.toLowerCase()
  if (hrp) params.push(`${hrp}=${address}`)
  if (opts.sats !== undefined) params.push(`amount=${satsToBtcString(opts.sats)}`)
  if (opts.label) params.push(`label=${encodeURIComponent(opts.label)}`)
  if (opts.message) params.push(`message=${encodeURIComponent(opts.message)}`)
  return `bitcoin:${hrp ? '' : address}${params.length ? `?${params.join('&')}` : ''}`
}
