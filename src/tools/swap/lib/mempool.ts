import { useEffect, useState } from 'react'

/**
 * Optional, opt-in live view of an onchain deposit via mempool.space. Asking
 * mempool.space about an address reveals that address (and the user's IP) to
 * a third party, so the app never calls it without explicit consent.
 */

export interface AddressPayment {
  txid: string
  /** Sats this transaction sends to the watched address. */
  amount: number
  confirmations: number
}

export function mempoolBase(address: string): string | null {
  if (/^(bc1|[13])/i.test(address)) return 'https://mempool.space'
  if (/^(tb1|[mn2])/i.test(address)) return 'https://mempool.space/testnet4'
  return null // regtest and anything unknown
}

interface RawTx {
  txid: string
  status: { confirmed: boolean; block_height?: number }
  vout: { scriptpubkey_address?: string; value: number }[]
}

async function getJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal, referrerPolicy: 'no-referrer', credentials: 'omit' })
  if (!res.ok) throw new Error(`mempool.space returned ${res.status}`)
  return (await res.json()) as T
}

export async function fetchAddressPayments(address: string, signal: AbortSignal): Promise<AddressPayment[]> {
  const base = mempoolBase(address)
  if (!base) return []
  const [txs, tip] = await Promise.all([
    getJson<RawTx[]>(`${base}/api/address/${address}/txs`, signal),
    getJson<number>(`${base}/api/blocks/tip/height`, signal),
  ])
  return txs
    .map((tx) => ({
      txid: tx.txid,
      amount: tx.vout.filter((o) => o.scriptpubkey_address === address).reduce((sum, o) => sum + o.value, 0),
      confirmations: tx.status.confirmed && tx.status.block_height ? tip - tx.status.block_height + 1 : 0,
    }))
    .filter((p) => p.amount > 0)
}

export function txUrl(address: string, txid: string): string {
  return `${mempoolBase(address) ?? 'https://mempool.space'}/tx/${txid}`
}

/** Poll an address every 15s while enabled and the tab is visible. */
export function useAddressPayments(address: string, enabled: boolean) {
  const [payments, setPayments] = useState<AddressPayment[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!enabled) return
    const ctrl = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      if (document.visibilityState === 'visible') {
        try {
          setPayments(await fetchAddressPayments(address, ctrl.signal))
          setError(null)
        } catch (err) {
          if (!ctrl.signal.aborted) setError(err instanceof Error ? err.message : String(err))
        }
      }
      if (!ctrl.signal.aborted) timer = setTimeout(tick, 15_000)
    }
    void tick()
    return () => {
      ctrl.abort()
      clearTimeout(timer)
    }
  }, [address, enabled])

  return { payments, error }
}
