import { decode } from 'light-bolt11-decoder'

export type Destination =
  | { kind: 'invoice'; invoice: string; amount: number | null; expiresAt: number }
  | { kind: 'lightning-address'; address: string }
  | { kind: 'bitcoin-address'; address: string }

const BTC_ADDRESS = /^(bc1|tb1|bcrt1)[a-z0-9]{8,87}$|^[13mn2][a-km-zA-HJ-NP-Z1-9]{25,34}$/
const LN_ADDRESS = /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i

function stripScheme(input: string): string {
  return input.trim().replace(/^(lightning|bitcoin):/i, '')
}

export function decodeInvoice(invoice: string): { amount: number | null; expiresAt: number } {
  const decoded = decode(invoice)
  let amount: number | null = null
  let timestamp = 0
  let expiry = 3600
  for (const s of decoded.sections) {
    if (s.name === 'amount') amount = Math.floor(Number(s.value) / 1000)
    if (s.name === 'timestamp') timestamp = s.value
    if (s.name === 'expiry') expiry = s.value
  }
  return { amount, expiresAt: (timestamp + expiry) * 1000 }
}

export function parseLightning(raw: string): Destination | null {
  const value = stripScheme(raw)
  if (LN_ADDRESS.test(value)) return { kind: 'lightning-address', address: value.toLowerCase() }
  if (/^ln(bc|tb|bcrt)/i.test(value)) {
    try {
      const invoice = value.toLowerCase()
      return { kind: 'invoice', invoice, ...decodeInvoice(invoice) }
    } catch {
      return null
    }
  }
  return null
}

export function parseBitcoin(raw: string): Destination | null {
  const value = stripScheme(raw).split('?')[0]
  const candidate = /^(bc1|tb1|bcrt1)/i.test(value) ? value.toLowerCase() : value
  return BTC_ADDRESS.test(candidate) ? { kind: 'bitcoin-address', address: candidate } : null
}

export function describeDestination(d: Destination): string {
  if (d.kind === 'invoice') return `${d.invoice.slice(0, 14)}…${d.invoice.slice(-6)}`
  return d.address.length > 24 ? `${d.address.slice(0, 12)}…${d.address.slice(-8)}` : d.address
}

/** LNURL-pay (LUD-16): fetch a fresh invoice for `sats` from a lightning address. */
export async function invoiceFromLightningAddress(address: string, sats: number): Promise<string> {
  const [user, domain] = address.split('@')
  const meta = await fetch(`https://${domain}/.well-known/lnurlp/${encodeURIComponent(user)}`).then((r) => {
    if (!r.ok) throw new Error(`Lightning address lookup failed (${r.status})`)
    return r.json()
  })
  if (meta.status === 'ERROR') throw new Error(meta.reason || 'Lightning address rejected the request')
  const msat = sats * 1000
  if (msat < meta.minSendable || msat > meta.maxSendable) {
    throw new Error(
      `This lightning address accepts ${Math.ceil(meta.minSendable / 1000)}–${Math.floor(meta.maxSendable / 1000)} sats`,
    )
  }
  const sep = String(meta.callback).includes('?') ? '&' : '?'
  const res = await fetch(`${meta.callback}${sep}amount=${msat}`).then((r) => r.json())
  if (res.status === 'ERROR' || !res.pr) throw new Error(res.reason || 'Lightning address did not return an invoice')
  const { amount } = decodeInvoice(res.pr)
  if (amount !== sats) throw new Error('Lightning address returned an invoice for the wrong amount')
  return String(res.pr).toLowerCase()
}
