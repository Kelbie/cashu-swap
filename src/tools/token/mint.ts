// The token repairer's other half: what only the mint can say. Three read-only requests, to the
// token's own mint and nowhere else:
//
//   GET  /v1/keysets        which keysets the mint has, their units and input fees (NUT-02)
//   GET  /v1/keys/{id}      a keyset's public keys, to check amounts and DLEQ proofs (NUT-01, NUT-12)
//   POST /v1/checkstate     whether each proof is unspent, pending or spent (NUT-07)
//
// The mint sees each proof's Y = hash_to_curve(secret), never the secret, and nothing is spent.
//
// The rules from the catalog that shape this file:
//
//   - A proof is only ever called Unspent, Pending or Spent on the mint's word for that exact Y.
//     Anything else (the mint unreachable, a keyset it doesn't list, an answer missing from its
//     reply) is Unverified, and unverified proofs are never discarded: they're kept in a token of
//     their own.
//   - "Unspent" means the mint has no record of the proof being spent. It doesn't mean the proof
//     is real: the mint says the same of a Y it has never seen. Only a DLEQ proof that verifies
//     against the mint's keys, or an actual swap, shows that.

import { Amount, hasValidDleq, hashToCurve, hashToCurveBls, isBlsKeyset } from '@cashu/cashu-ts'
import { isDict, isHex, type TokenParts } from '@/lib/token-codec'
import { encodeClean, type CleanProof, type Note, type Repair, type RepairedToken } from './repair'

export type ProofState = 'unspent' | 'spent' | 'pending' | 'unverified'

export type Keyset = { id: string; unit: string; active: boolean; input_fee_ppk: number; final_expiry?: number }

export type CheckedProof = {
  proof: CleanProof
  state: ProofState
  /** Why it's unverified, in a sentence. */
  reason?: string
  /** The mint's keyset for it, once its id has been matched. */
  keyset?: Keyset
  /** NUT-12: `valid` shows the mint signed it; `invalid` is a proof that fails its own check. */
  dleq: 'valid' | 'invalid' | 'none' | 'unchecked'
  /** What the mint holds for a spent proof: a P2PK signature or an HTLC preimage. */
  witness?: string
}

/** One exportable token: a state's proofs in one unit. */
export type Output = {
  kind: 'unspent' | 'pending' | 'unverified'
  unit: string
  proofs: CleanProof[]
  amount: bigint
  /** What the mint will keep when these are swapped: ceil(Σ input_fee_ppk / 1000). */
  fee: bigint
  /** amount − fee, never below zero. */
  net: bigint
  v4: string | null
  v4Blocked?: string
  v3: string | null
  v3Blocked?: string
}

export type Total = { count: number; amount: bigint }

export type MintReport = {
  /** Whether the mint answered at all. */
  reached: boolean
  /** Why not, when it didn't. */
  error?: string
  proofs: CheckedProof[]
  totals: Record<ProofState, Total>
  /** Unspent first, then pending, then unverified; each split by unit when units differ. */
  outputs: Output[]
  repairs: Repair[]
  notes: Note[]
}

export type CheckOptions = {
  /** For tests, and for anyone who wants requests to go another way. */
  fetch?: typeof fetch
  signal?: AbortSignal
  timeoutMs?: number
}

const BATCH = 500
const plural = (n: number, word = 'proof') => `${n} ${word}${n === 1 ? '' : 's'}`

/** S1. Y as the mint computes it: on BLS12-381 for a `02…` keyset, on secp256k1 otherwise. A
 *  wrong Y gets "unspent" back for a point the mint has never seen, which reads as a clean bill. */
export function computeY(secret: string, keysetId: string): string {
  const bytes = new TextEncoder().encode(secret)
  return isHex(keysetId) && isBlsKeyset(keysetId) ? hashToCurveBls(bytes).toHex(true) : hashToCurve(bytes).toHex(true)
}

/** T8. The mint's keyset for an id from a token. A token may carry a shortened id; it's matched
 *  by prefix among this mint's keysets only, and more than one match is no match. */
export function resolveKeyset(id: string, keysets: Keyset[]): { keyset: Keyset } | { error: string } {
  const exact = keysets.find((k) => k.id === id || k.id.toLowerCase() === id.toLowerCase())
  if (exact) return { keyset: exact }
  if (isHex(id) && id.length === 16 && !id.startsWith('00')) {
    const matches = keysets.filter((k) => k.id.toLowerCase().startsWith(id.toLowerCase()))
    if (matches.length === 1) return { keyset: matches[0]! }
    if (matches.length > 1) return { error: `Its shortened keyset id (${id}) matches ${matches.length} of this mint’s keysets, so it can’t be told which one signed it.` }
  }
  return { error: `This mint doesn’t list its keyset (${id.slice(0, 16)}${id.length > 16 ? '…' : ''}). Either the token names the wrong mint, or the mint has retired that keyset.` }
}

/** S9. What swapping these proofs costs: each proof pays its keyset's fee in parts per thousand,
 *  and the sum is rounded up. */
export function inputFee(proofs: { keyset?: Keyset }[]): bigint {
  const ppk = proofs.reduce((n, p) => n + BigInt(p.keyset?.input_fee_ppk ?? 0), 0n)
  return (ppk + 999n) / 1000n
}

function readKeysets(body: unknown): Keyset[] {
  if (!isDict(body) && (typeof body !== 'object' || body === null)) throw new Error('its keyset list isn’t in the shape NUT-02 gives')
  const list = (body as { keysets?: unknown }).keysets
  if (!Array.isArray(list)) throw new Error('its keyset list isn’t in the shape NUT-02 gives')
  const out: Keyset[] = []
  for (const k of list as Record<string, unknown>[]) {
    if (typeof k?.id !== 'string' || typeof k.unit !== 'string') continue
    out.push({
      id: k.id,
      unit: k.unit.toLowerCase(),
      active: k.active !== false,
      // A keyset with no stated fee charges none (CDK's own checker drops such keysets; we don't).
      input_fee_ppk: typeof k.input_fee_ppk === 'number' && k.input_fee_ppk > 0 ? Math.floor(k.input_fee_ppk) : 0,
      final_expiry: typeof k.final_expiry === 'number' ? k.final_expiry : undefined,
    })
  }
  return out
}

/** Why a request failed, in words a person can act on. */
function why(e: unknown): string {
  if (e instanceof DOMException && (e.name === 'TimeoutError' || e.name === 'AbortError')) return 'it took too long to answer'
  const message = e instanceof Error ? e.message : String(e)
  // Browsers say only "Failed to fetch" for a refused connection, a DNS failure and a CORS block alike.
  if (/failed to fetch|networkerror|load failed|fetch failed|unable to connect/i.test(message)) return 'it may be down, or not allow requests from a browser'
  return message
}

function totalsOf(proofs: CheckedProof[]): Record<ProofState, Total> {
  const totals: Record<ProofState, Total> = {
    unspent: { count: 0, amount: 0n },
    spent: { count: 0, amount: 0n },
    pending: { count: 0, amount: 0n },
    unverified: { count: 0, amount: 0n },
  }
  for (const p of proofs) {
    totals[p.state].count++
    totals[p.state].amount += p.proof.amount
  }
  return totals
}

/** The exportable tokens: each state's proofs, per unit, with full keyset ids where known (so a
 *  V3 copy can be written) and what a swap would cost. Spent proofs go nowhere. */
function outputsOf(token: RepairedToken, proofs: CheckedProof[]): Output[] {
  const outputs: Output[] = []
  for (const kind of ['unspent', 'pending', 'unverified'] as const) {
    const byUnit = new Map<string, CheckedProof[]>()
    for (const p of proofs.filter((p) => p.state === kind)) {
      const unit = p.keyset?.unit ?? token.unit
      const list = byUnit.get(unit)
      if (list) list.push(p)
      else byUnit.set(unit, [p])
    }
    for (const [unit, list] of byUnit) {
      const clean = list.map((p) => (p.keyset && isHex(p.keyset.id) ? { ...p.proof, id: p.keyset.id.toLowerCase() } : p.proof))
      const parts: TokenParts = { mint: token.mint, unit, memo: token.memo, proofs: clean }
      const amount = clean.reduce((n, p) => n + p.amount, 0n)
      const fee = inputFee(list)
      outputs.push({ kind, unit, proofs: clean, amount, fee, net: amount > fee ? amount - fee : 0n, ...encodeClean(parts) })
    }
  }
  return outputs
}

/** Asks the token's mint about its proofs. Never throws for something the mint did or didn't do:
 *  whatever couldn't be learned leaves its proofs Unverified, with the reason. */
export async function checkWithMint(token: RepairedToken, options: CheckOptions = {}): Promise<MintReport> {
  const request = options.fetch ?? fetch
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 20_000)
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  const repairs: Repair[] = []
  const notes: Note[] = []
  const checked: CheckedProof[] = token.proofs.map((proof) => ({ proof, state: 'unverified', dleq: proof.dleq ? 'unchecked' : 'none' }))
  const finish = (reached: boolean, error?: string): MintReport => ({ reached, error, proofs: checked, totals: totalsOf(checked), outputs: outputsOf(token, checked), repairs, notes })

  const get = async (path: string): Promise<unknown> => {
    const res = await request(`${token.mint}${path}`, { signal, headers: { Accept: 'application/json' } })
    if (!res.ok) throw new Error(`it answered ${res.status}`)
    return res.json()
  }
  const unreached = (error: string) => {
    // S8. Nothing was learned, so nothing is discarded.
    for (const p of checked) p.reason = 'The mint couldn’t be asked, so nothing is known about this proof.'
    return finish(false, error)
  }

  if (!token.mintValid) return unreached('The token’s mint address isn’t one a mint can have, so there’s nowhere to ask.')

  // 1. Keysets: which the mint has, in what unit, at what fee.
  let keysets: Keyset[]
  try {
    keysets = readKeysets(await get('/v1/keysets'))
  } catch (e) {
    if (options.signal?.aborted) throw e
    return unreached(`${token.mint} couldn’t be reached: ${why(e)}.`)
  }

  for (const p of checked) {
    const found = resolveKeyset(p.proof.id, keysets)
    if ('keyset' in found) p.keyset = found.keyset
    else p.reason = found.error
  }
  const known = checked.filter((p) => p.keyset)
  const unknown = checked.length - known.length
  if (unknown)
    notes.push({
      level: 'fail',
      code: 'S4',
      text: `${plural(unknown)} ${unknown === 1 ? 'names a keyset' : 'name keysets'} this mint doesn’t list. Either the token names the wrong mint or the mint retired the keyset; the mint’s word on ${unknown === 1 ? 'it' : 'them'} would mean nothing, so ${unknown === 1 ? 'it stays' : 'they stay'} unverified.`,
    })

  // T5, S7. The keysets' unit is the token's unit, whatever its header says.
  const units = [...new Set(known.map((p) => p.keyset!.unit))]
  if (units.length === 1 && units[0] !== token.unit)
    repairs.push({
      code: token.unitAssumed ? 'T5' : 'S7',
      text: `Set the unit to ${units[0]}, from the mint’s keysets.`,
      detail: token.unitAssumed ? 'The token named no unit, and sat had been assumed.' : `The token said ${token.unit}, but its proofs are from ${units[0]} keysets. Wallets refuse a token whose unit doesn’t match its proofs.`,
    })
  else if (units.length === 1 && token.unitAssumed) repairs.push({ code: 'T5', text: `Confirmed the unit as ${units[0]}, from the mint’s keysets.`, detail: 'The token named no unit.' })
  if (units.length > 1)
    repairs.push({
      code: 'S7',
      text: `Split the proofs into ${units.length} tokens, one per unit (${units.join(', ')}).`,
      detail: 'The token mixed proofs from keysets of different units, which no wallet accepts as one token.',
    })

  // S5, S6.
  const used = [...new Set(known.map((p) => p.keyset!))]
  const now = Date.now() / 1000
  const expired = used.filter((k) => k.final_expiry !== undefined && k.final_expiry < now)
  const inactive = used.filter((k) => !k.active && !expired.includes(k))
  if (expired.length) notes.push({ level: 'warn', code: 'S6', text: `${plural(expired.length, 'keyset')} here ${expired.length === 1 ? 'is' : 'are'} past ${expired.length === 1 ? 'its' : 'their'} final expiry. The mint no longer has to honour ${expired.length === 1 ? 'its' : 'their'} proofs, and its record of which were spent may be gone.` })
  if (inactive.length) notes.push({ level: 'info', code: 'S5', text: `${plural(inactive.length, 'keyset')} here ${inactive.length === 1 ? 'is' : 'are'} inactive. The mint still accepts ${inactive.length === 1 ? 'its' : 'their'} proofs, but swap them for current ones soon.` })

  // 2. Keys: is each amount one the keyset signs, and does each DLEQ proof hold?
  const keys = new Map<string, Record<string, string>>()
  await Promise.all(
    used
      .filter((k) => isHex(k.id))
      .map(async (k) => {
        try {
          const body = (await get(`/v1/keys/${k.id}`)) as { keysets?: { id?: string; keys?: Record<string, string> }[] }
          const entry = body?.keysets?.find((x) => x?.id === k.id) ?? body?.keysets?.[0]
          if (entry?.keys && typeof entry.keys === 'object') keys.set(k.id, entry.keys)
        } catch (e) {
          if (options.signal?.aborted) throw e
          // Without keys the DLEQ and amount checks are skipped; the spent check still runs.
        }
      }),
  )
  let badDleq = 0
  let goodDleq = 0
  for (const p of known) {
    const k = keys.get(p.keyset!.id)
    if (!k) continue
    // P2. The rule is "this amount is a key in this keyset", not "a power of two".
    if (!(p.proof.amount.toString() in k)) {
      p.keyset = undefined
      p.reason = `Its amount (${p.proof.amount}) isn’t one this keyset signs, so the mint will refuse it.`
      continue
    }
    if (!p.proof.dleq && !isBlsKeyset(p.keyset!.id)) continue
    try {
      const ok = hasValidDleq({ id: p.keyset!.id, amount: Amount.from(p.proof.amount), secret: p.proof.secret, C: p.proof.C, dleq: p.proof.dleq }, { id: p.keyset!.id, keys: k })
      p.dleq = ok ? 'valid' : 'invalid'
      if (ok) goodDleq++
      else badDleq++
    } catch {
      p.dleq = 'unchecked'
    }
  }
  if (badDleq)
    notes.push({
      level: 'fail',
      code: 'P4',
      text: `${plural(badDleq)} ${badDleq === 1 ? 'carries a DLEQ proof that fails' : 'carry DLEQ proofs that fail'} against the mint’s keys. That’s what a forged or altered proof looks like. NUT-12 says a wallet must not accept ${badDleq === 1 ? 'it' : 'them'}; the DLEQ is left in place so the next wallet sees it too.`,
    })
  if (goodDleq) notes.push({ level: 'info', code: 'P4', text: `${plural(goodDleq)} ${goodDleq === 1 ? 'carries a DLEQ proof that verifies' : 'carry DLEQ proofs that verify'}: the mint’s key really signed ${goodDleq === 1 ? 'it' : 'them'}.` })

  // 3. NUT-07, in batches, matched by Y rather than by position (S3).
  const asked = checked.filter((p) => p.keyset)
  const ys = new Map<CheckedProof, string>()
  for (const p of asked) ys.set(p, computeY(p.proof.secret, p.keyset!.id))
  const unique = [...new Set(ys.values())]
  const states = new Map<string, { state: string; witness?: string }>()
  let failed: string | undefined
  for (let i = 0; i < unique.length; i += BATCH) {
    try {
      const res = await request(`${token.mint}/v1/checkstate`, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ Ys: unique.slice(i, i + BATCH) }),
      })
      if (!res.ok) throw new Error(`it answered ${res.status}`)
      const body = (await res.json()) as { states?: { Y?: unknown; state?: unknown; witness?: unknown }[] }
      for (const s of Array.isArray(body?.states) ? body.states : [])
        if (typeof s?.Y === 'string' && typeof s.state === 'string') states.set(s.Y.toLowerCase(), { state: s.state, witness: typeof s.witness === 'string' ? s.witness : undefined })
    } catch (e) {
      if (options.signal?.aborted) throw e
      failed = why(e)
    }
  }
  for (const p of asked) {
    const answer = states.get(ys.get(p)!.toLowerCase())
    if (answer?.state === 'UNSPENT') p.state = 'unspent'
    else if (answer?.state === 'SPENT') {
      p.state = 'spent'
      if (answer.witness) p.witness = answer.witness
    } else if (answer?.state === 'PENDING') p.state = 'pending'
    else p.reason = failed ? `The mint didn’t answer the spent check (${failed}).` : answer ? `The mint gave a state this page doesn’t know (${answer.state}).` : 'The mint’s reply left this proof out.'
  }
  if (failed) notes.push({ level: 'warn', code: 'S3', text: `The spent check didn’t complete (${failed}). Proofs the mint didn’t answer for are kept, unverified.` })

  const totals = totalsOf(checked)
  if (totals.pending.count)
    notes.push({ level: 'warn', code: 'S2', text: `${plural(totals.pending.count)} ${totals.pending.count === 1 ? 'is' : 'are'} pending: part of a payment in flight. If it fails ${totals.pending.count === 1 ? 'it becomes' : 'they become'} spendable again, so ${totals.pending.count === 1 ? 'it’s' : 'they’re'} kept apart to check again later.` })

  const report = finish(true)
  for (const o of report.outputs.filter((o) => o.kind === 'unspent' && o.fee > 0n))
    notes.push(
      o.net === 0n
        ? { level: 'fail', code: 'S9', text: `Swapping the ${o.unit} proofs costs ${o.fee} ${o.unit} in input fees, which is all they’re worth. The token has no value left to claim.` }
        : { level: 'info', code: 'S9', text: `Swapping the ${o.unit} proofs costs ${o.fee} ${o.unit} in input fees, so they’re worth ${o.net} ${o.unit} once claimed.` },
    )
  return report
}
