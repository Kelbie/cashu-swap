// Tokens to try the repairer on. Their proofs are the NUTs' test vectors: real shapes, no value.
// The mints are placeholders, so a mint check on them shows what "unreachable" looks like.

import { bytesToBase64Url } from '@/lib/token-codec'
import { V3, V4 } from './fixtures'
import { peanutEncode, repairToken } from './repair'

const [two, eight] = repairToken(V3).tokens[0]!.proofs
const proof = (p: typeof two, over: Record<string, unknown> = {}) => ({ id: p!.id, amount: Number(p!.amount), secret: p!.secret, C: p!.C, ...over })
const standard = (json: unknown) => {
  const b64 = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(json))).replace(/-/g, '+').replace(/_/g, '/')
  return b64 + '='.repeat((4 - (b64.length % 4)) % 4)
}

/** Most of what goes wrong with a token on its way through chats and wallets, at once. */
const messy = `Here's the 10 sats I owe you: cashu:CASHUA${standard({
  token: [
    {
      mint: 'https://Mint.Example.com:443/Bitcoin/',
      proofs: [
        proof(two, { C: two!.C.toUpperCase(), dleq: { e: 'ab'.repeat(32), s: 'cd'.repeat(32) } }),
        proof(eight, { amount: '8', witness: { signatures: [] } }),
        proof(eight, { amount: '8', witness: { signatures: [] } }),
      ],
    },
  ],
  unit: 'SAT',
  memo: null,
})} — thanks!`

const twoMints = `cashuA${bytesToBase64Url(
  new TextEncoder().encode(
    JSON.stringify({
      token: [
        { mint: 'https://mint-one.example.com', proofs: [proof(two)] },
        { mint: 'https://mint-two.example.com/', proofs: [proof(eight)] },
      ],
      unit: 'sat',
    }),
  ),
)}`

export const examples: { label: string; value: string }[] = [
  { label: 'A messy token', value: messy },
  { label: 'A 🥜 peanut', value: peanutEncode(V4) },
  { label: 'Two mints in one', value: twoMints },
]
