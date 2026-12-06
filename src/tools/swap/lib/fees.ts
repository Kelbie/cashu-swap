import type { Direction, MethodLimit, ProviderCaps } from './provider'

/** Proofs minted for an amount follow its binary split, so a mint of `n` sats yields popcount(n) proofs. */
function bitLength(n: number): number {
  return n <= 0 ? 0 : Math.floor(Math.log2(n)) + 1
}

export function inputFee(ppk: number, proofCount: number): number {
  return Math.ceil((proofCount * ppk) / 1000)
}

/**
 * Smallest deposit that is guaranteed to cover the payout after the provider's
 * routing/mining reserve and per-proof input fees. We budget fees for the
 * worst-case proof count twice: once for the melt itself and once for a
 * possible pre-melt swap when leftover change gets mixed into the selection.
 */
export function depositNeeded(payout: number, reserve: number, ppk: number): number {
  const base = payout + reserve
  if (ppk === 0) return base
  return base + 2 * inputFee(ppk, bitLength(base) + 2)
}

/** Inverse of depositNeeded: the largest payout a given balance can cover. */
export function maxPayoutFor(balance: number, reserve: number, ppk: number): number {
  let lo = 0
  let hi = Math.max(0, balance - reserve)
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (depositNeeded(mid, reserve, ppk) <= balance) lo = mid
    else hi = mid - 1
  }
  return lo
}

export interface Legs {
  deposit: MethodLimit
  payout: MethodLimit
}

export function legsFor(caps: ProviderCaps, direction: Direction): Legs {
  return direction === 'ln-to-chain'
    ? { deposit: caps.mintBolt11, payout: caps.meltOnchain }
    : { deposit: caps.mintOnchain, payout: caps.meltBolt11 }
}

/**
 * Payout range a provider can serve before any quote exists. The upper bound
 * leaves 1% headroom under the deposit cap so the reserve quoted later does
 * not push the deposit over the provider's limit.
 */
export function payoutRange(caps: ProviderCaps, direction: Direction): MethodLimit {
  const { deposit, payout } = legsFor(caps, direction)
  const depositHeadroom = deposit.max === Number.MAX_SAFE_INTEGER ? deposit.max : Math.floor(deposit.max * 0.99)
  return { min: Math.max(payout.min, deposit.min), max: Math.min(payout.max, depositHeadroom) }
}

export type LimitProblem = { kind: 'below'; limit: number } | { kind: 'above'; limit: number } | null

export function checkLimit(amount: number, limit: MethodLimit): LimitProblem {
  if (amount < limit.min) return { kind: 'below', limit: limit.min }
  if (amount > limit.max) return { kind: 'above', limit: limit.max }
  return null
}
