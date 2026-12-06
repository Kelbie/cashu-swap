import { payoutRange } from './fees'
import type { Direction } from './provider'
import type { Provider } from '@/tools/swap/store/app'

/**
 * Choose the provider for a swap: the pinned one if it can serve the amount,
 * otherwise the enabled provider with the lowest input fee and widest range.
 */
export function pickProvider(
  providers: Provider[],
  pinned: string | null,
  direction: Direction,
  amount: number | null,
): Provider | null {
  const enabled = providers.filter((p) => p.enabled)
  const fits = (p: Provider) => {
    if (amount === null) return true
    const r = payoutRange(p.caps, direction)
    return amount >= r.min && amount <= r.max
  }
  const pin = enabled.find((p) => p.url === pinned)
  if (pin && fits(pin)) return pin
  const candidates = enabled.filter(fits)
  candidates.sort(
    (a, b) =>
      a.caps.inputFeePpk - b.caps.inputFeePpk ||
      payoutRange(b.caps, direction).max - payoutRange(a.caps, direction).max,
  )
  return candidates[0] ?? null
}
