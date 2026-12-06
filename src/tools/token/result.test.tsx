import { describe, expect, mock, test } from 'bun:test'
import { encodeTokenV4 } from '@/lib/token-codec'
import { V3 } from './fixtures'
import { checkWithMint, computeY } from './mint'
import { repairToken } from './repair'

// bc-ur's CommonJS build doesn't load under Bun. Only the animated code for very long tokens
// uses it, and none is drawn here.
mock.module('@gandlaf21/bc-ur', () => ({ UR: class {}, UREncoder: class {} }))
const { renderToStaticMarkup } = await import('react-dom/server')
const { TooltipProvider } = await import('@/components/ui/tooltip')
const { Result } = await import('./result')
const { examples } = await import('./examples')

const noop = () => {}
const draw = (props: Omit<Parameters<typeof Result>[0], 'onCheck' | 'auto' | 'onAuto'>) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <Result {...props} onCheck={noop} auto={false} onAuto={noop} />
    </TooltipProvider>,
  )
/** The page as a reader meets it: its words, without the markup. */
const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ')

describe('the result page', () => {
  test('every example on the start screen yields a token', () => {
    for (const e of examples) {
      const out = repairToken(e.value)
      expect(out.problems).toEqual([])
      expect(out.tokens.length).toBeGreaterThan(0)
    }
  })

  test('before a mint check: every repair is listed, nothing is called unspent, and the clean token is there to copy', () => {
    const token = repairToken(examples[0]!.value).tokens[0]!
    const html = draw({ token, check: undefined })
    const text = words(html)
    expect(text).toContain('Repairs applied')
    for (const r of token.repairs) expect(html).toContain(`>${r.code}<`)
    expect(text).toContain('Proof breakdown')
    for (const state of ['Unspent', 'Spent', 'Pending', 'Unverified']) expect(text).toContain(state)
    expect(text).toContain('Not checked with the mint yet')
    expect(text).toContain('Check with the mint')
    expect(html).toContain(token.v4!)
    expect(text).toContain('Removed from the token')
    expect(text).toContain('face value')
  })

  test('after a mint check: the four states carry their amounts, and the clean token is the unspent proofs only', async () => {
    const [two, eight] = repairToken(V3).tokens[0]!.proofs
    const proofs = [8n, 16n, 32n, 64n].map((amount, i) => ({ ...(i % 2 ? two! : eight!), secret: `s${i}`, amount }))
    const token = repairToken(encodeTokenV4({ mint: 'https://mint.example.com', unit: 'sat', proofs })).tokens[0]!
    const id = proofs[0]!.id
    const state: Record<string, string> = { [computeY('s1', id)]: 'SPENT', [computeY('s2', id)]: 'PENDING' }
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/v1/keysets')) return Response.json({ keysets: [{ id, unit: 'sat', active: true, input_fee_ppk: 0 }] })
      if (url.endsWith('/v1/checkstate')) {
        const { Ys } = JSON.parse(String(init!.body)) as { Ys: string[] }
        return Response.json({ states: Ys.filter((Y) => Y !== computeY('s3', id)).map((Y) => ({ Y, state: state[Y] ?? 'UNSPENT', witness: null })) })
      }
      return new Response('{}', { status: 404 })
    }) as typeof globalThis.fetch
    const report = await checkWithMint(token, { fetch })
    const html = draw({ token, check: { status: 'done', report, at: 0 } })
    const text = words(html)

    expect(text).toContain('Checked with the mint: 1 proof unspent, 1 spent, 1 pending, 1 unverified')
    for (const [state, amount] of [
      ['unspent', '8'],
      ['spent', '16'],
      ['pending', '32'],
      ['unverified', '64'],
    ]) {
      const tile = new RegExp(`data-state="${state}"[^>]*>(.*?)</div>`).exec(html)![1]!
      expect(words(tile)).toContain(` ${amount} `)
    }
    // The export card opens on the unspent proofs: that token, and not the one that went in.
    const unspent = report.outputs.find((o) => o.kind === 'unspent')!
    expect(html).toContain(unspent.v4!)
    expect(html).not.toContain(token.v4!)
    expect(repairToken(unspent.v4!).tokens[0]!.proofs.map((p) => p.secret)).toEqual(['s0'])
    expect(text).toContain('Check again')
  })

  test('a mint that can’t be reached: said plainly, and every proof kept', async () => {
    const token = repairToken(examples[2]!.value).tokens[0]!
    const fetch = (async () => {
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof globalThis.fetch
    const report = await checkWithMint(token, { fetch })
    const html = draw({ token, check: { status: 'done', report, at: 0 } })
    expect(words(html)).toContain('The mint couldn’t be asked.')
    expect(words(html)).toContain('Every proof is kept, unverified.')
    expect(html).toContain(token.v4!)
  })
})
