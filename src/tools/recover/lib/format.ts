/** A mint's address as people say it: host and path, no scheme. `mint.minibits.cash/Bitcoin`. */
export function mintLabel(url: string): string {
  try {
    const { host, pathname } = new URL(url)
    return host + pathname.replace(/\/+$/, '')
  } catch {
    return url
  }
}

export function formatAmount(amount: number, unit = 'sat'): string {
  return `${amount.toLocaleString('en')} ${unit}`
}

/** Seconds as a clock: 0:07, 1:24, 1:02:03. */
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds))
  const pad = (n: number) => String(n).padStart(2, '0')
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en')} ${n === 1 ? one : many}`
}
