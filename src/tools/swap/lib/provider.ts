/**
 * Swap providers are Cashu mints. A mint qualifies only when it can both mint
 * and melt over bolt11 and onchain in sats, and supports NUT-20 (onchain mint
 * quotes require a locking pubkey). Everything here reads the public
 * /v1/info and /v1/keysets endpoints directly so un-added mints can be vetted.
 */

export type Direction = 'ln-to-chain' | 'chain-to-ln'

export interface MethodLimit {
  min: number
  max: number
}

export interface ProviderCaps {
  mintBolt11: MethodLimit
  mintOnchain: MethodLimit
  meltBolt11: MethodLimit
  meltOnchain: MethodLimit
  confirmations: number
  /** Highest input fee across active sat keysets, in parts per thousand per proof. */
  inputFeePpk: number
}

export interface ProviderInfo {
  url: string
  name: string
  description?: string
  iconUrl?: string
  caps: ProviderCaps
  checkedAt: number
}

const NO_MAX = Number.MAX_SAFE_INTEGER

interface RawMethod {
  method: string
  unit: string
  min_amount?: number | null
  max_amount?: number | null
  options?: { confirmations?: number } | null
}

interface RawInfo {
  name?: string
  description?: string
  icon_url?: string
  nuts?: Record<string, { methods?: RawMethod[]; disabled?: boolean; supported?: boolean }>
}

export function normalizeUrl(input: string): string {
  let url = input.trim()
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`
  return url.replace(/\/+$/, '')
}

async function fetchJson<T>(url: string, timeoutMs: number): Promise<T> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: ctrl.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.json()) as T
  } finally {
    clearTimeout(timer)
  }
}

function findLimit(methods: RawMethod[] | undefined, method: string): MethodLimit | null {
  const m = methods?.find((x) => x.method === method && x.unit === 'sat')
  if (!m) return null
  return { min: Math.max(1, m.min_amount ?? 1), max: m.max_amount ?? NO_MAX }
}

/** Returns null when the mint does not qualify as a two-way Lightning/onchain swap provider. */
export function capsFromInfo(info: RawInfo): Omit<ProviderCaps, 'inputFeePpk'> | null {
  const nut4 = info.nuts?.['4']
  const nut5 = info.nuts?.['5']
  if (!nut4 || !nut5 || nut4.disabled || nut5.disabled) return null
  if (!info.nuts?.['20']?.supported) return null
  const mintBolt11 = findLimit(nut4.methods, 'bolt11')
  const mintOnchain = findLimit(nut4.methods, 'onchain')
  const meltBolt11 = findLimit(nut5.methods, 'bolt11')
  const meltOnchain = findLimit(nut5.methods, 'onchain')
  if (!mintBolt11 || !mintOnchain || !meltBolt11 || !meltOnchain) return null
  const onchain = nut4.methods?.find((x) => x.method === 'onchain' && x.unit === 'sat')
  return {
    mintBolt11,
    mintOnchain,
    meltBolt11,
    meltOnchain,
    confirmations: onchain?.options?.confirmations ?? 1,
  }
}

export async function probeProvider(rawUrl: string, timeoutMs = 8000): Promise<ProviderInfo> {
  const url = normalizeUrl(rawUrl)
  const info = await fetchJson<RawInfo>(`${url}/v1/info`, timeoutMs)
  const caps = capsFromInfo(info)
  if (!caps) throw new Error('This provider does not offer both Lightning and on-chain swaps.')
  const keysets = await fetchJson<{ keysets: { unit: string; active: boolean; input_fee_ppk?: number }[] }>(
    `${url}/v1/keysets`,
    timeoutMs,
  )
  const inputFeePpk = Math.max(
    0,
    ...keysets.keysets.filter((k) => k.unit === 'sat' && k.active).map((k) => k.input_fee_ppk ?? 0),
  )
  return {
    url,
    name: info.name?.trim() || new URL(url).host,
    description: info.description,
    iconUrl: info.icon_url,
    caps: { ...caps, inputFeePpk },
    checkedAt: Date.now(),
  }
}
