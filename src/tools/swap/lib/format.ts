export function sats(n: number): string {
  return `${Math.round(n).toLocaleString()} sats`
}

/** Short form for limits and quick amounts. Rounds down, so a shown maximum is never overstated. */
export function compactSats(n: number): string {
  if (n >= 1_000_000) return `${Math.floor(n / 10_000) / 100}M`
  if (n >= 10_000 || (n >= 1_000 && n % 1_000 === 0)) return `${Math.floor(n / 1_000)}k`
  return n.toLocaleString()
}

export function blocksLabel(blocks: number): string {
  if (blocks <= 1) return '~10 min'
  if (blocks <= 3) return `~${blocks * 10} min`
  if (blocks < 36) return `~${Math.round(blocks / 6)} hr`
  return `~${Math.round(blocks / 144)} day`
}

export function speedName(blocks: number): string {
  if (blocks <= 2) return 'Fast'
  if (blocks <= 12) return 'Standard'
  return 'Economy'
}

export function host(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

export function timeLeft(ms: number): string {
  if (ms <= 0) return 'expired'
  const m = Math.floor(ms / 60_000)
  if (m >= 60) return `${Math.floor(m / 60)}h ${m % 60}m`
  return `${m}m ${Math.floor((ms % 60_000) / 1000)}s`
}
