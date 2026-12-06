import { describe, expect, test } from 'bun:test'
import { encodeTokenV3, encodeTokenV4, type TokenParts, type TokenProof } from '@/lib/token-codec'
import { V3 } from './fixtures'
import { checkWithMint, computeY, inputFee, resolveKeyset, type Keyset } from './mint'
import { repairToken, type RepairedToken } from './repair'

const [P2, P8] = repairToken(V3).tokens[0]!.proofs as [TokenProof, TokenProof]
const MINT = 'https://mint.example'
const ID = '009a1f293253e41e'

/** n distinct proofs: the vector's points under secrets of their own. */
const proofs = (n: number, over: Partial<TokenProof> = {}): TokenProof[] => Array.from({ length: n }, (_, i) => ({ ...(i % 2 ? P2 : P8), secret: `secret-${i}`, ...over }))
const repaired = (parts: Partial<TokenParts> = {}, encode = encodeTokenV4): RepairedToken => repairToken(encode({ mint: MINT, unit: 'sat', proofs: proofs(4), ...parts })).tokens[0]!

type State = 'UNSPENT' | 'SPENT' | 'PENDING'

/** A mint, as far as these three endpoints go. `calls` records what it was asked. */
function mint(options: {
  keysets?: Partial<Keyset>[] | 'down'
  /** A proof's state by its secret; unspent unless said. */
  states?: Record<string, State | 'OMIT' | 'WEIRD'>
  checkstate?: 'down' | 'shuffle'
  keys?: Record<string, Record<string, string>>
}) {
  const calls: { url: string; body?: { Ys: string[] } }[] = []
  const keysets = options.keysets ?? [{ id: ID, unit: 'sat', active: true, input_fee_ppk: 0 }]
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const body = init?.body ? (JSON.parse(String(init.body)) as { Ys: string[] }) : undefined
    calls.push({ url, body })
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
    if (url.endsWith('/v1/keysets')) {
      if (keysets === 'down') throw new TypeError('Failed to fetch')
      return json({ keysets })
    }
    if (url.includes('/v1/keys/')) {
      const id = url.split('/v1/keys/')[1]!
      const keys = options.keys?.[id]
      return keys ? json({ keysets: [{ id, unit: 'sat', keys }] }) : json({ detail: 'unknown keyset' }, 404)
    }
    if (url.endsWith('/v1/checkstate')) {
      if (options.checkstate === 'down') return json({ detail: 'nope' }, 500)
      const bySecretY = new Map(Object.entries(options.states ?? {}).map(([secret, state]) => [computeY(secret, ID), state]))
      let states = body!.Ys.flatMap((Y) => {
        const state = bySecretY.get(Y) ?? 'UNSPENT'
        if (state === 'OMIT') return []
        return [{ Y, state: state === 'WEIRD' ? 'RESERVED' : state, witness: state === 'SPENT' ? '{"signatures":["ab"]}' : null }]
      })
      if (options.checkstate === 'shuffle') states = states.reverse()
      return json({ states })
    }
    return json({}, 404)
  }) as typeof globalThis.fetch
  return { fetch, calls }
}

describe('Y, the point the mint knows a proof by', () => {
  // NUT-00's hash_to_curve vectors: 32 bytes of zero, and of zero then one.
  test('matches the NUT-00 vectors', () => {
    expect(computeY('\0'.repeat(32), ID)).toBe('024cce997d3b518f739663b757deaec95bcd9473c30a14ac2fd04023a739d1a725')
    expect(computeY(`${'\0'.repeat(31)}\x01`, ID)).toBe('022e7158e11c9506f1aa4248bf531298daa7febd6194f003edcd9b93ade6253acf')
  })

  test('hashes the secret as text, not as the bytes its hex spells', () => {
    const hexLooking = '00'.repeat(32)
    expect(computeY(hexLooking, ID)).not.toBe('024cce997d3b518f739663b757deaec95bcd9473c30a14ac2fd04023a739d1a725')
  })

  test('is on another curve for a BLS (02…) keyset', () => {
    expect(computeY('same secret', `02${'ab'.repeat(7)}`)).not.toBe(computeY('same secret', ID))
    expect(computeY('same secret', `02${'ab'.repeat(7)}`)).toHaveLength(96)
  })
})

describe('matching a token’s keyset id to the mint’s', () => {
  const full = `01${'ab'.repeat(32)}`
  const keysets: Keyset[] = [
    { id: ID, unit: 'sat', active: true, input_fee_ppk: 0 },
    { id: full, unit: 'sat', active: true, input_fee_ppk: 100 },
    { id: `01${'ab'.repeat(7)}cd${'00'.repeat(24)}`, unit: 'usd', active: true, input_fee_ppk: 0 },
  ]

  test('an exact id matches, whatever its case', () => {
    expect(resolveKeyset(ID.toUpperCase(), keysets)).toEqual({ keyset: keysets[0]! })
    expect(resolveKeyset(full, keysets)).toEqual({ keyset: keysets[1]! })
  })

  test('a shortened id that fits two keysets is no match', () => {
    const short = `01${'ab'.repeat(7)}`
    expect(resolveKeyset(short, keysets)).toMatchObject({ error: expect.stringContaining('matches 2') })
  })

  test('a shortened id that fits one keyset is that keyset', () => {
    expect(resolveKeyset(`01${'ab'.repeat(7)}`, keysets.slice(0, 2))).toEqual({ keyset: keysets[1]! })
  })

  test('an id the mint doesn’t list is an error, never a guess', () => {
    expect(resolveKeyset('00ffffffffffffff', keysets)).toMatchObject({ error: expect.stringContaining('doesn’t list') })
    // A 00… id is whole already: it is never prefix-matched.
    expect(resolveKeyset('009a1f29', keysets)).toMatchObject({ error: expect.any(String) })
  })
})

describe('input fees', () => {
  const k = (input_fee_ppk: number) => ({ keyset: { id: ID, unit: 'sat', active: true, input_fee_ppk } })
  test('are the sum of each proof’s fee in parts per thousand, rounded up', () => {
    expect(inputFee([])).toBe(0n)
    expect(inputFee([k(0), k(0)])).toBe(0n)
    expect(inputFee([k(100)])).toBe(1n)
    expect(inputFee(Array.from({ length: 10 }, () => k(100)))).toBe(1n)
    expect(inputFee(Array.from({ length: 11 }, () => k(100)))).toBe(2n)
    expect(inputFee([k(1000), k(1000), k(1)])).toBe(3n)
  })
})

describe('the spent check', () => {
  test('sorts proofs into unspent, spent and pending, on the mint’s word', async () => {
    const token = repaired({ proofs: proofs(5) })
    const { fetch } = mint({ states: { 'secret-1': 'SPENT', 'secret-3': 'PENDING' } })
    const report = await checkWithMint(token, { fetch })
    expect(report.reached).toBe(true)
    expect(report.proofs.map((p) => p.state)).toEqual(['unspent', 'spent', 'unspent', 'pending', 'unspent'])
    expect(report.totals).toEqual({
      unspent: { count: 3, amount: 24n },
      spent: { count: 1, amount: 2n },
      pending: { count: 1, amount: 2n },
      unverified: { count: 0, amount: 0n },
    })
  })

  test('the clean token holds the unspent proofs only; pending ones get a token of their own; spent ones none', async () => {
    const token = repaired({ proofs: proofs(5) })
    const report = await checkWithMint(token, mint({ states: { 'secret-1': 'SPENT', 'secret-3': 'PENDING' } }))
    expect(report.outputs.map((o) => [o.kind, o.proofs.map((p) => p.secret)])).toEqual([
      ['unspent', ['secret-0', 'secret-2', 'secret-4']],
      ['pending', ['secret-3']],
    ])
    const clean = repairToken(report.outputs[0]!.v4!).tokens[0]!
    expect(clean.proofs.map((p) => p.secret)).toEqual(['secret-0', 'secret-2', 'secret-4'])
    expect(clean.amount).toBe(24n)
  })

  test('every proof that went in is counted in exactly one state', async () => {
    const token = repaired({ proofs: proofs(9) })
    const report = await checkWithMint(token, mint({ states: { 'secret-1': 'SPENT', 'secret-2': 'PENDING', 'secret-5': 'OMIT', 'secret-7': 'WEIRD' } }))
    const { unspent, spent, pending, unverified } = report.totals
    expect(unspent.count + spent.count + pending.count + unverified.count).toBe(9)
    expect(unspent.amount + spent.amount + pending.amount + unverified.amount).toBe(token.amount)
  })

  test('answers are matched by Y, not by the order the mint returns them in', async () => {
    const token = repaired({ proofs: proofs(6) })
    const report = await checkWithMint(token, mint({ states: { 'secret-0': 'SPENT', 'secret-5': 'PENDING' }, checkstate: 'shuffle' }))
    expect(report.proofs.map((p) => p.state)).toEqual(['spent', 'unspent', 'unspent', 'unspent', 'unspent', 'pending'])
  })

  test('a proof the mint’s reply leaves out is unverified, never assumed unspent', async () => {
    const report = await checkWithMint(repaired(), mint({ states: { 'secret-2': 'OMIT' } }))
    expect(report.proofs.map((p) => p.state)).toEqual(['unspent', 'unspent', 'unverified', 'unspent'])
    expect(report.proofs[2]!.reason).toContain('left this proof out')
  })

  test('a state this page doesn’t know is unverified', async () => {
    const report = await checkWithMint(repaired(), mint({ states: { 'secret-0': 'WEIRD' } }))
    expect(report.proofs[0]!.state).toBe('unverified')
    expect(report.proofs[0]!.reason).toContain('RESERVED')
  })

  test('a spent proof’s witness, which the mint reveals, is kept', async () => {
    const report = await checkWithMint(repaired(), mint({ states: { 'secret-0': 'SPENT' } }))
    expect(report.proofs[0]!.witness).toBe('{"signatures":["ab"]}')
  })

  test('the mint is sent Y for each proof and never a secret', async () => {
    const token = repaired()
    const m = mint({})
    await checkWithMint(token, m)
    const sent = JSON.stringify(m.calls)
    for (const p of token.proofs) expect(sent).not.toContain(p.secret)
    expect(m.calls.find((c) => c.url.endsWith('/v1/checkstate'))!.body!.Ys).toEqual(token.proofs.map((p) => computeY(p.secret, ID)))
    for (const c of m.calls) expect(c.url.startsWith(`${MINT}/v1/`)).toBe(true)
  })

  test('more than 500 proofs are asked about in batches', async () => {
    const token = repaired({ proofs: proofs(1201) })
    const m = mint({ states: { 'secret-1200': 'SPENT' } })
    const report = await checkWithMint(token, m)
    expect(m.calls.filter((c) => c.url.endsWith('/v1/checkstate')).map((c) => c.body!.Ys.length)).toEqual([500, 500, 201])
    expect(report.totals.unspent.count).toBe(1200)
    expect(report.totals.spent.count).toBe(1)
  })
})

describe('when the mint can’t answer', () => {
  test('unreachable: every proof is unverified, and every proof is kept', async () => {
    const token = repaired()
    const report = await checkWithMint(token, mint({ keysets: 'down' }))
    expect(report.reached).toBe(false)
    expect(report.error).toContain('couldn’t be reached')
    expect(report.totals.unverified).toEqual({ count: 4, amount: token.amount })
    expect(report.outputs).toHaveLength(1)
    expect(report.outputs[0]!.kind).toBe('unverified')
    expect(report.outputs[0]!.proofs.map((p) => p.secret)).toEqual(token.proofs.map((p) => p.secret))
    expect(report.outputs[0]!.v4).toBe(token.v4)
  })

  test('the spent check failing leaves the proofs unverified and kept', async () => {
    const token = repaired()
    const report = await checkWithMint(token, mint({ checkstate: 'down' }))
    expect(report.reached).toBe(true)
    expect(report.totals.unverified.count).toBe(4)
    expect(report.outputs.map((o) => o.kind)).toEqual(['unverified'])
    expect(report.outputs[0]!.amount).toBe(token.amount)
    expect(report.notes.some((n) => n.code === 'S3')).toBe(true)
  })

  test('a mint URL that can’t be one is never requested', async () => {
    const token = repaired({ mint: 'https://mint.example/?x=1' })
    const m = mint({})
    const report = await checkWithMint(token, m)
    expect(m.calls).toEqual([])
    expect(report.reached).toBe(false)
    expect(report.totals.unverified.count).toBe(4)
  })

  test('a keyset the mint doesn’t list: those proofs stay unverified even though the mint would call them unspent', async () => {
    const token = repaired({ proofs: [...proofs(2), ...proofs(2, { id: '00ffffffffffffff' }).map((p, i) => ({ ...p, secret: `other-${i}` }))] })
    const report = await checkWithMint(token, mint({}))
    expect(report.proofs.map((p) => p.state)).toEqual(['unspent', 'unspent', 'unverified', 'unverified'])
    expect(report.notes.some((n) => n.code === 'S4' && n.level === 'fail')).toBe(true)
    expect(report.outputs.map((o) => [o.kind, o.proofs.length])).toEqual([
      ['unspent', 2],
      ['unverified', 2],
    ])
  })
})

describe('what the keysets say', () => {
  test('the unit comes from the keysets, whatever the token says', async () => {
    const report = await checkWithMint(repaired({ unit: 'sat' }), mint({ keysets: [{ id: ID, unit: 'usd', active: true }] }))
    expect(report.outputs[0]!.unit).toBe('usd')
    expect(report.repairs.some((r) => r.code === 'S7' && r.text.includes('usd'))).toBe(true)
    expect(repairToken(report.outputs[0]!.v4!).tokens[0]!.unit).toBe('usd')
  })

  test('a token that named no unit has it confirmed', async () => {
    const noUnit = repairToken(`cashuA${Buffer.from(JSON.stringify({ token: [{ mint: MINT, proofs: proofs(2).map((p) => ({ ...p, amount: Number(p.amount) })) }] })).toString('base64url')}`).tokens[0]!
    expect(noUnit.unitAssumed).toBe(true)
    const report = await checkWithMint(noUnit, mint({}))
    expect(report.repairs.some((r) => r.code === 'T5')).toBe(true)
  })

  test('proofs of two units are split into a token each', async () => {
    const other = '00ffffffffffffff'
    const token = repaired({ proofs: [...proofs(2), ...proofs(2, { id: other }).map((p, i) => ({ ...p, secret: `usd-${i}` }))] })
    const report = await checkWithMint(
      token,
      mint({
        keysets: [
          { id: ID, unit: 'sat', active: true },
          { id: other, unit: 'usd', active: true },
        ],
      }),
    )
    expect(report.outputs.map((o) => [o.kind, o.unit, o.proofs.length])).toEqual([
      ['unspent', 'sat', 2],
      ['unspent', 'usd', 2],
    ])
    expect(report.repairs.some((r) => r.code === 'S7')).toBe(true)
  })

  test('input fees come off the value', async () => {
    const report = await checkWithMint(repaired({ proofs: proofs(4) }), mint({ keysets: [{ id: ID, unit: 'sat', active: true, input_fee_ppk: 300 }] }))
    const out = report.outputs[0]!
    expect(out.amount).toBe(20n)
    expect(out.fee).toBe(2n)
    expect(out.net).toBe(18n)
    expect(report.notes.some((n) => n.code === 'S9')).toBe(true)
  })

  test('a token worth no more than its fees is said to be worthless', async () => {
    const report = await checkWithMint(repaired({ proofs: proofs(1, { amount: 1n }) }), mint({ keysets: [{ id: ID, unit: 'sat', active: true, input_fee_ppk: 1000 }] }))
    expect(report.outputs[0]!.net).toBe(0n)
    expect(report.notes.some((n) => n.code === 'S9' && n.level === 'fail')).toBe(true)
  })

  test('a shortened keyset id is resolved, and the full id makes a V3 copy possible', async () => {
    const full = `01${'ab'.repeat(32)}`
    const token = repaired({ proofs: proofs(2, { id: full }) })
    expect(token.proofs[0]!.id).toHaveLength(16)
    expect(token.v3).toBeNull()
    const report = await checkWithMint(token, mint({ keysets: [{ id: full, unit: 'sat', active: true }] }))
    expect(report.proofs.every((p) => p.state === 'unspent')).toBe(true)
    expect(report.outputs[0]!.proofs[0]!.id).toBe(full)
    expect(report.outputs[0]!.v3).toStartWith('cashuA')
  })

  test('inactive and expired keysets are pointed out', async () => {
    const report = await checkWithMint(repaired(), mint({ keysets: [{ id: ID, unit: 'sat', active: false, final_expiry: 1_000_000 }] }))
    expect(report.notes.some((n) => n.code === 'S6')).toBe(true)
    const inactive = await checkWithMint(repaired(), mint({ keysets: [{ id: ID, unit: 'sat', active: false }] }))
    expect(inactive.notes.some((n) => n.code === 'S5')).toBe(true)
  })

  test('an amount the keyset has no key for is unverified: the mint would refuse it', async () => {
    const report = await checkWithMint(repaired({ proofs: proofs(2) }), mint({ keys: { [ID]: { '8': P8.C } } }))
    expect(report.proofs.map((p) => p.state)).toEqual(['unspent', 'unverified'])
    expect(report.proofs[1]!.reason).toContain('isn’t one this keyset signs')
  })

  test('a DLEQ proof that fails against the mint’s keys is flagged and left in place', async () => {
    const dleq = { e: 'ab'.repeat(32), s: 'cd'.repeat(32), r: 'ef'.repeat(32) }
    const token = repaired({ proofs: proofs(1, { dleq }) }, encodeTokenV3)
    const report = await checkWithMint(token, mint({ keys: { [ID]: { '8': P2.C } } }))
    expect(report.proofs[0]!.dleq).toBe('invalid')
    expect(report.notes.some((n) => n.code === 'P4' && n.level === 'fail')).toBe(true)
    expect(report.outputs[0]!.proofs[0]!.dleq).toEqual(dleq)
  })
})
