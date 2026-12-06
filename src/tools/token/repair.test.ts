import { describe, expect, test } from 'bun:test'
import { getDecodedToken } from '@cashu/cashu-ts'
import { bytesToBase64Url, decodeCbor, encodeCbor, encodeTokenV3, encodeTokenV4, hexToBytes, base64UrlToBytes, type CborValue, type TokenParts, type TokenProof } from '@/lib/token-codec'
import { V3, V3_PADDED, V3_UNPADDED, V4, V4_P2BK, V4_TWO_KEYSETS } from './fixtures'
import { displayText, peanutDecode, peanutEncode, readLock, repairToken, type RepairedToken } from './repair'

// ---- building blocks ----

/** The NUT-00 vector's two proofs: valid points, a real keyset id, 2 + 8 sat. */
const [P2, P8] = repairToken(V3).tokens[0]!.proofs as [TokenProof, TokenProof]
const MINT = 'https://8333.space:3338'
const ID = '009a1f293253e41e'

const token = (over: Partial<TokenParts> = {}): TokenParts => ({ mint: MINT, unit: 'sat', proofs: [P2, P8], ...over })

/** A V3 token from any JSON, as a wallet with its own ideas might write it. */
const v3 = (json: unknown) => `cashuA${bytesToBase64Url(new TextEncoder().encode(typeof json === 'string' ? json : JSON.stringify(json)))}`
/** A V4 token from any CBOR map. */
const v4 = (map: CborValue) => `cashuB${bytesToBase64Url(encodeCbor(map))}`
/** A V4 proof map. */
const v4Proof = (p: TokenProof, extra: Record<string, CborValue> = {}) => ({ a: p.amount, s: p.secret, c: hexToBytes(p.C), ...extra })
const v4Token = (proofs: CborValue[], top: Record<string, CborValue> = {}) => v4({ m: MINT, u: 'sat', t: [{ i: hexToBytes(ID), p: proofs }], ...top })

/** The one token a run should yield. */
function only(input: string): RepairedToken {
  const out = repairToken(input)
  expect(out.problems).toEqual([])
  expect(out.tokens).toHaveLength(1)
  return out.tokens[0]!
}
const codes = (t: RepairedToken) => t.repairs.map((r) => r.code)
const secrets = (t: RepairedToken) => t.proofs.map((p) => p.secret)
/** What an independent decoder (cashu-ts) makes of a token this tool wrote. */
const readBack = (encoded: string, ids: string[] = [ID]) => getDecodedToken(encoded, ids)

// ---- a clean token ----

describe('a token with nothing wrong', () => {
  test('comes back with no repairs and nothing removed', () => {
    const t = only(V3_UNPADDED)
    expect(t.repairs).toEqual([])
    expect(t.removed).toEqual([])
    expect(t.mint).toBe(MINT)
    expect(t.unit).toBe('sat')
    expect(t.amount).toBe(10n)
    expect(t.format).toBe('V3 · cashuA')
  })

  test('is offered as cashuB and cashuA, and cashu-ts reads both back the same', () => {
    const t = only(V3)
    expect(t.v4).toStartWith('cashuB')
    expect(t.v3).toStartWith('cashuA')
    for (const encoded of [t.v4!, t.v3!]) {
      const back = readBack(encoded)
      expect(back.mint).toBe(MINT)
      expect(back.proofs.map((p) => p.secret).sort()).toEqual([P2.secret, P8.secret].sort())
      expect(back.proofs.reduce((n, p) => n + p.amount.toBigInt(), 0n)).toBe(10n)
    }
  })

  test('the NUT-00 V4 vectors decode: one keyset and two', () => {
    expect(only(V4).amount).toBe(1n)
    const two = only(V4_TWO_KEYSETS)
    expect(two.amount).toBe(4n)
    expect(new Set(two.proofs.map((p) => p.id)).size).toBe(2)
  })

  test('the clean token carries no URI scheme and no padding', () => {
    const t = only(`cashu:${V3_PADDED}`)
    expect(t.v4).toMatch(/^cashuB[A-Za-z0-9_-]+$/)
    expect(t.v3).toMatch(/^cashuA[A-Za-z0-9_-]+$/)
  })
})

// ---- E: encoding and wrapper ----

describe('E1 · URI scheme prefixes', () => {
  test.each(['cashu:', 'cashu://', 'web+cashu://', 'CASHU:'])('%s is removed', (scheme) => {
    const t = only(scheme + V3)
    expect(codes(t)).toContain('E1')
    expect(t.amount).toBe(10n)
  })

  test('stacked prefixes are removed however many there are', () => {
    const t = only(`cashu:cashu://web+cashu://${V3}`)
    expect(t.repairs.find((r) => r.code === 'E1')!.text).toContain('3 stacked')
    expect(secrets(t)).toEqual([P2.secret, P8.secret])
  })
})

describe('E2 · tokens inside links and prose', () => {
  test('is lifted out of a sentence, leaving the punctuation behind', () => {
    const t = only(`here you go: ${V3}. thanks!`)
    expect(codes(t)).toContain('E2')
    expect(t.amount).toBe(10n)
  })

  test('is lifted out of quotes, backticks and brackets', () => {
    for (const wrapped of [`"${V3}"`, `\`${V3}\``, `<${V3}>`, `(${V3})`, `[${V3}]`]) expect(only(wrapped).amount).toBe(10n)
  })

  test('is found in a #token= link', () => {
    expect(only(`https://wallet.cashu.me/#token=${V3}`).amount).toBe(10n)
  })

  test('percent-encoding is undone, twice if need be', () => {
    const once = encodeURIComponent(V3_PADDED)
    expect(once).toContain('%3D')
    const t = only(`https://example.com/claim?token=${encodeURIComponent(once)}`)
    expect(codes(t)).toContain('E2')
    expect(t.amount).toBe(10n)
  })

  test('every token in a paste is read, not just the first', () => {
    const out = repairToken(`first ${V3}\nsecond ${V4}`)
    expect(out.tokens.map((t) => t.amount)).toEqual([10n, 1n])
  })

  test('the word "cashu" in prose is not mistaken for a token', () => {
    const out = repairToken('See https://github.com/cashubtc/nuts and ask Cashu Bob about cashuaddress.')
    expect(out.tokens).toEqual([])
    expect(out.problems).toEqual([])
  })

  test('a payment request is named as one, not as a broken token', () => {
    const out = repairToken('creqApWF0gaJhdGRwb3N0YWF4H2h0dHBzOi8vYXBpLmV4YW1wbGUuY29t')
    expect(out.tokens).toEqual([])
    expect(out.requests).toHaveLength(1)
  })
})

describe('E3 · peanut / emoji encoding', () => {
  test('the mapping matches cashu.me: 16 selectors in the BMP, the rest in plane 14', () => {
    const encoded = peanutEncode('\x00\x0f\x10\xff')
    expect([...encoded].map((c) => c.codePointAt(0)!.toString(16))).toEqual(['1f95c', 'fe00', 'fe0f', 'e0100', 'e01ef'])
  })

  test('a token hidden in a peanut is decoded', () => {
    const t = only(peanutEncode(V3))
    expect(codes(t)).toContain('E3')
    expect(secrets(t)).toEqual([P2.secret, P8.secret])
    expect(t.amount).toBe(10n)
  })

  test('with text around it, and a scheme inside it', () => {
    const t = only(`gm! ${peanutEncode(`cashu:${V4}`)} enjoy`)
    expect(codes(t)).toEqual(expect.arrayContaining(['E3', 'E1']))
    expect(t.amount).toBe(1n)
  })

  test('a peanut an app split in two still gives the whole token', () => {
    const hidden = peanutEncode(V3)
    const cut = Math.floor([...hidden].length / 2)
    const split = `${[...hidden].slice(0, cut).join('')} (continued) ${[...hidden].slice(cut).join('')}`
    expect(peanutDecode(split).hidden).toBe(V3)
    expect(only(split).amount).toBe(10n)
  })

  test("a keyboard's stray U+FE0F after the emoji does no harm", () => {
    const [nut, ...rest] = [...peanutEncode(V3)]
    expect(only(`${nut}\uFE0F${rest.join('')}`).amount).toBe(10n)
  })

  test('a peanut with its selectors stripped is reported, not guessed at', () => {
    const out = repairToken('🥜')
    expect(out.tokens).toEqual([])
    expect(out.problems[0]!.code).toBe('E3')
  })
})

describe('E4 · whitespace and invisible characters', () => {
  test('a token wrapped across lines is joined', () => {
    const wrapped = V3.replace(/(.{64})/g, '$1\n')
    const t = only(wrapped)
    expect(codes(t)).toContain('E4')
    expect(secrets(t)).toEqual([P2.secret, P8.secret])
  })

  test('spaces, tabs and Windows line endings inside it too', () => {
    const t = only(`  ${V4.slice(0, 20)} \t${V4.slice(20, 90)}\r\n${V4.slice(90)}  `)
    expect(t.amount).toBe(1n)
  })

  test('a wrapped token is not run on into the prose after it', () => {
    const t = only(`${V4.slice(0, 80)}\n${V4.slice(80)}\nthanks for the coffee`)
    expect(t.amount).toBe(1n)
  })

  test.each([
    ['zero-width space', '\u200B'],
    ['zero-width joiner', '\u200D'],
    ['word joiner', '\u2060'],
    ['byte-order mark', '\uFEFF'],
    ['soft hyphen', '\u00AD'],
    ['right-to-left override', '\u202E'],
    ['isolate', '\u2066'],
  ])('a %s inside the token is removed', (_, ch) => {
    const t = only(V3.slice(0, 40) + ch + V3.slice(40, 200) + ch + V3.slice(200))
    expect(codes(t)).toContain('E4')
    expect(secrets(t)).toEqual([P2.secret, P8.secret])
  })

  test('invisible characters outside the token are not called a repair', () => {
    expect(codes(only(`\uFEFF${V3_UNPADDED}\u200B`))).not.toContain('E4')
  })
})

describe('E5 · standard base64 instead of base64url', () => {
  // A memo of ">>>???" puts both + and / into the base64.
  const withBoth = encodeTokenV3(token({ memo: '>>>???>>>???' }))
  const standard = `cashuA${withBoth.slice(6).replace(/-/g, '+').replace(/_/g, '/')}`

  test('+ and / are converted, losslessly', () => {
    expect(standard).toMatch(/[+/]/)
    const t = only(standard)
    expect(codes(t)).toContain('E5')
    expect(t.memo).toBe('>>>???>>>???')
    expect(t.v3).toBe(withBoth)
  })

  test('a mix of the two alphabets is converted too', () => {
    const mixed = `cashuA${withBoth.slice(6).replace(/-/, '+')}`
    expect(only(mixed).v3).toBe(withBoth)
  })

  test('a base64url token is not reported as converted', () => {
    expect(codes(only(withBoth))).not.toContain('E5')
  })
})

describe('E6 · padding', () => {
  test('padded and unpadded decode to the same token (NUT-00 vector)', () => {
    const padded = only(V3_PADDED)
    expect(codes(padded)).toContain('E6')
    expect(padded.v4).toBe(only(V3_UNPADDED).v4)
  })

  test('three padding characters, which cashu-ts rejects, are fine', () => {
    expect(only(`${V3_UNPADDED}===`).amount).toBe(10n)
  })

  test('two tokens glued at the padding are read as two', () => {
    const out = repairToken(V3_PADDED + V4)
    expect(out.tokens.map((t) => t.amount)).toEqual([10n, 1n])
  })
})

describe('E7 · prefix case and missing prefix', () => {
  test.each([
    ['CASHUA', V3],
    ['Cashua', V3],
    ['cashua', V3],
    ['CASHUB', V4],
    ['CashuB', V4],
    ['cashub', V4],
  ])('%s is corrected', (prefix, good) => {
    const t = only(prefix + good.slice(6))
    expect(codes(t)).toContain('E7')
    expect(t.v4).toBe(only(good).v4)
  })

  test('a V3 token with no prefix gets cashuA', () => {
    const t = only(V3.slice(6))
    expect(t.repairs.find((r) => r.code === 'E7')!.text).toContain('cashuA')
    expect(t.amount).toBe(10n)
  })

  test('a V4 token with no prefix gets cashuB', () => {
    const t = only(V4.slice(6))
    expect(t.repairs.find((r) => r.code === 'E7')!.text).toContain('cashuB')
    expect(t.amount).toBe(1n)
  })

  test('a token uppercased whole (QR alphanumeric mode) is dead, and said to be', () => {
    const out = repairToken(V4.toUpperCase())
    expect(out.tokens).toEqual([])
    expect(out.problems[0]!.title).toContain('uppercased')
  })

  test('a misspelt prefix (casshuA, the NUT-00 vector) is not guessed at', () => {
    expect(repairToken(`casshuA${V3.slice(6, 40)}`).tokens).toEqual([])
  })
})

describe('E8 · truncation and trailing data', () => {
  test('a token cut short is reported as cut, never half-decoded', () => {
    for (const cut of [V3.slice(0, 200), V4.slice(0, 120), V4.slice(0, -9)]) {
      const out = repairToken(cut)
      expect(out.tokens).toEqual([])
      expect(out.problems[0]!.code).toBe('E8')
    }
  })

  test('bytes after a complete V4 token are ignored, with a warning', () => {
    const bytes = base64UrlToBytes(V4.slice(6))
    const longer = new Uint8Array(bytes.length + 3)
    longer.set(bytes)
    longer.set([1, 2, 3], bytes.length)
    const t = only(`cashuB${bytesToBase64Url(longer)}`)
    expect(t.notes.some((n) => n.code === 'E8')).toBe(true)
    expect(t.amount).toBe(1n)
  })
})

describe('E9 · CBOR that only some wallets read', () => {
  // {_ "m": …, "u": "sat", "t": [_ {_ "i": h'…', "p": [_ {…} ] } ] } with indefinite lengths.
  const text = (s: string) => [...encodeCbor(s)]
  const proof = [...encodeCbor(v4Proof(P8))]
  const indefinite = Uint8Array.from([
    0xbf,
    ...text('m'),
    ...text(MINT),
    ...text('u'),
    ...text('sat'),
    ...text('t'),
    0x9f,
    0xbf,
    ...text('i'),
    ...encodeCbor(hexToBytes(ID)),
    ...text('p'),
    0x9f,
    ...proof,
    0xff,
    0xff,
    0xff,
    0xff,
  ])

  test('indefinite-length maps and arrays are read and re-encoded definite', () => {
    const t = only(`cashuB${bytesToBase64Url(indefinite)}`)
    expect(codes(t)).toContain('E9')
    expect(t.proofs).toEqual([P8])
    expect(decodeCbor(base64UrlToBytes(t.v4!.slice(6))).quirks.size).toBe(0)
  })

  test('a tagged item is unwrapped', () => {
    // Tag 55799 ("self-described CBOR") in front of the whole token.
    const tagged = Uint8Array.from([0xd9, 0xd9, 0xf7, ...base64UrlToBytes(v4Token([v4Proof(P8)]).slice(6))])
    const t = only(`cashuB${bytesToBase64Url(tagged)}`)
    expect(codes(t)).toContain('E9')
    expect(t.amount).toBe(8n)
  })

  test('a whole-number float amount is read as the integer it is', () => {
    // a: 8.0 as a double.
    const bytes = [...encodeCbor(v4Proof(P8))]
    const at = bytes.findIndex((b, i) => b === 0x61 && bytes[i + 1] === 0x61 && bytes[i + 2] === 0x08)
    const float = [...bytes.slice(0, at + 2), 0xfb, 0x40, 0x20, 0, 0, 0, 0, 0, 0, ...bytes.slice(at + 3)]
    const whole = Uint8Array.from([...encodeCbor({ m: MINT, u: 'sat' }).slice(0, 1).map(() => 0xa3), ...encodeCbor({ m: MINT, u: 'sat' }).slice(1), ...text('t'), 0x81, 0xa2, ...text('i'), ...encodeCbor(hexToBytes(ID)), ...text('p'), 0x81, ...float])
    const t = only(`cashuB${bytesToBase64Url(whole)}`)
    expect(t.proofs[0]!.amount).toBe(8n)
    expect(codes(t)).toContain('E9')
  })

  test('a map with a key twice is refused: two mints in one token is how phishing looks', () => {
    const twice = Uint8Array.from([0xa4, ...text('m'), ...text(MINT), ...text('m'), ...text('https://evil.example'), ...text('u'), ...text('sat'), ...text('t'), 0x80])
    const out = repairToken(`cashuB${bytesToBase64Url(twice)}`)
    expect(out.tokens).toEqual([])
    expect(out.problems[0]!.title).toContain('ambiguous')
  })

  test('a key named __proto__ is only ever data', () => {
    const t = only(v4Token([v4Proof(P8, { __proto__: 'x' } as Record<string, CborValue>)], { constructor: 'y' }))
    expect(t.amount).toBe(8n)
    expect(({} as Record<string, unknown>).x).toBeUndefined()
  })
})

describe('E10 · raw binary tokens', () => {
  const raw = Uint8Array.from([...new TextEncoder().encode('crawB'), ...base64UrlToBytes(V4.slice(6))])

  test('crawB as hex is converted to cashuB', () => {
    const hex = [...raw].map((b) => b.toString(16).padStart(2, '0')).join('')
    const t = only(hex)
    expect(codes(t)).toContain('E10')
    expect(t.v4).toBe(only(V4).v4)
  })

  test('crawB as base64 too', () => {
    expect(only(bytesToBase64Url(raw)).v4).toBe(only(V4).v4)
  })
})

describe('E11 · text that can’t be carried', () => {
  test('JSON that isn’t valid UTF-8 is refused', () => {
    const bad = Uint8Array.from([...new TextEncoder().encode('{"token":[{"mint":"'), 0xff, 0xfe])
    const out = repairToken(`cashuA${bytesToBase64Url(bad)}`)
    expect(out.tokens).toEqual([])
    expect(out.problems).toHaveLength(1)
  })

  test('a leading byte-order mark in the JSON is fine', () => {
    const json = `\uFEFF${JSON.stringify({ token: [{ mint: MINT, proofs: [{ ...P8, amount: 8 }] }], unit: 'sat' })}`
    expect(only(v3(json)).amount).toBe(8n)
  })

  test('a secret with a lone surrogate is removed and reported: encoding it would change it', () => {
    const json = `{"token":[{"mint":"${MINT}","proofs":[{"id":"${ID}","amount":8,"secret":"broken \\ud800 here","C":"${P8.C}"},{"id":"${ID}","amount":2,"secret":"${P2.secret}","C":"${P2.C}"}]}]}`
    const t = only(v3(json))
    expect(t.proofs).toEqual([P2])
    expect(t.removed).toHaveLength(1)
    expect(t.removed[0]!.code).toBe('E11')
    expect(t.removed[0]!.amount).toBe(8n)
  })
})

// ---- T: structure and URLs ----

describe('T1, T2 · the mint URL', () => {
  test('a trailing slash is removed', () => {
    const t = only(encodeTokenV4(token({ mint: `${MINT}/` })))
    expect(t.mint).toBe(MINT)
    expect(codes(t)).toContain('T1')
    expect(readBack(t.v4!).mint).toBe(MINT)
  })

  test('several trailing slashes too', () => {
    expect(only(encodeTokenV3(token({ mint: 'https://mint.example.com/Bitcoin///' }))).mint).toBe('https://mint.example.com/Bitcoin')
  })

  test('host case and a default port are normalised; the path keeps its case', () => {
    const t = only(encodeTokenV4(token({ mint: 'HTTPS://Mint.Minibits.Cash:443/Bitcoin' })))
    expect(t.mint).toBe('https://mint.minibits.cash/Bitcoin')
    expect(codes(t)).toContain('T2')
  })

  test('an explicit non-default port stays', () => {
    const t = only(V3)
    expect(t.mint).toBe('https://8333.space:3338')
    expect(codes(t)).not.toContain('T2')
  })

  test('a URL with no scheme gets https, flagged as a guess', () => {
    const t = only(encodeTokenV4(token({ mint: 'mint.example.com' })))
    expect(t.mint).toBe('https://mint.example.com')
    expect(t.notes.some((n) => n.code === 'T2' && n.level === 'warn')).toBe(true)
  })

  test.each(['https://user:pw@mint.example.com', 'https://mint.example.com/?x=1', 'https://mint.example.com/#frag', 'ftp://mint.example.com'])(
    '%s is kept as written and marked unusable',
    (mint) => {
      const t = only(encodeTokenV4(token({ mint })))
      expect(t.mintValid).toBe(false)
      expect(t.mint).toBe(mint)
      expect(t.notes.some((n) => n.level === 'fail' && n.code === 'T2')).toBe(true)
      expect(t.proofs).toHaveLength(2)
    },
  )
})

describe('T3, T4 · V3 tokens for more than one mint', () => {
  test('a multi-mint token is split into one clean token per mint', () => {
    const multi = v3({
      token: [
        { mint: MINT, proofs: [{ ...P2, amount: 2 }] },
        { mint: 'https://other.example/', proofs: [{ ...P8, amount: 8 }] },
      ],
      unit: 'sat',
    })
    const out = repairToken(multi)
    expect(out.problems).toEqual([])
    expect(out.tokens.map((t) => [t.mint, t.amount])).toEqual([
      [MINT, 2n],
      ['https://other.example', 8n],
    ])
    for (const t of out.tokens) expect(codes(t)).toContain('T3')
    expect(readBack(out.tokens[1]!.v4!).mint).toBe('https://other.example')
  })

  test('entries for the same mint, spelt differently, are merged', () => {
    const t = only(
      v3({
        token: [
          { mint: MINT, proofs: [{ ...P2, amount: 2 }] },
          { mint: `${MINT}/`, proofs: [{ ...P8, amount: 8 }] },
        ],
      }),
    )
    expect(codes(t)).toContain('T4')
    expect(t.amount).toBe(10n)
  })
})

describe('T5, T6, T7 · unit and memo', () => {
  test('a missing unit is assumed to be sat, and flagged as assumed', () => {
    const t = only(v3({ token: [{ mint: MINT, proofs: [{ ...P8, amount: 8 }] }] }))
    expect(t.unit).toBe('sat')
    expect(t.unitAssumed).toBe(true)
  })

  test('an uppercase unit is lowercased', () => {
    const t = only(encodeTokenV4(token({ unit: 'SAT' })))
    expect(t.unit).toBe('sat')
    expect(codes(t)).toContain('T6')
  })

  test('a null memo (CDK, nutshell) is dropped', () => {
    const t = only(v3({ token: [{ mint: MINT, proofs: [{ ...P8, amount: 8 }] }], unit: 'sat', memo: null }))
    expect(t.memo).toBeUndefined()
    expect(codes(t)).toContain('T7')
  })

  test('a memo is kept exactly; only its display is cleaned of control and direction characters', () => {
    const memo = 'pay\u202Eevil\u001b[31m now'
    const t = only(encodeTokenV4(token({ memo })))
    expect(t.memo).toBe(memo)
    expect(displayText(memo)).toBe('payevil now')
  })
})

describe('T8 · keyset ids', () => {
  test('an uppercase id is lowercased', () => {
    const t = only(v3({ token: [{ mint: MINT, proofs: [{ ...P8, amount: 8, id: ID.toUpperCase() }] }] }))
    expect(t.proofs[0]!.id).toBe(ID)
    expect(codes(t)).toContain('T8')
  })

  test('a full 33-byte id is shortened in V4, and kept whole in V3', () => {
    const full = `01${'ab'.repeat(32)}`
    const t = only(v3({ token: [{ mint: MINT, proofs: [{ ...P8, amount: 8, id: full }] }], unit: 'sat' }))
    expect(t.proofs[0]!.id).toBe(full)
    const group = (decodeCbor(base64UrlToBytes(t.v4!.slice(6))).value as { t: { i: Uint8Array }[] }).t[0]!
    expect(group.i).toHaveLength(8)
    expect(readBack(t.v3!, [full]).proofs[0]!.id).toBe(full)
  })

  test('a shortened id can’t be written to V3, which needs the full one', () => {
    const t = only(v4({ m: MINT, u: 'sat', t: [{ i: hexToBytes(`01${'ab'.repeat(7)}`), p: [v4Proof(P8)] }] }))
    expect(t.v4).not.toBeNull()
    expect(t.v3).toBeNull()
    expect(t.v3Blocked).toContain('shortened')
  })

  test('an id of an impossible length makes the proof dead, and reported', () => {
    const t = only(v3({ token: [{ mint: MINT, proofs: [{ ...P8, amount: 8, id: '009a1f29' }, { ...P2, amount: 2 }] }] }))
    expect(t.proofs).toEqual([P2])
    expect(t.removed[0]!).toMatchObject({ code: 'T8', amount: 8n })
  })

  test('a legacy base64 id can only go out as V3', () => {
    const t = only(v3({ token: [{ mint: MINT, proofs: [{ ...P8, amount: 8, id: 'I2yN+iRYfkzT' }] }], unit: 'sat' }))
    expect(t.v4).toBeNull()
    expect(t.v4Blocked).toContain('legacy')
    expect(t.v3).toStartWith('cashuA')
    expect(t.proofs[0]!.id).toBe('I2yN+iRYfkzT')
  })
})

describe('T9 · proofs that arrive as JSON', () => {
  const proofs = [
    { ...P2, amount: 2 },
    { ...P8, amount: 8 },
  ]

  test('a {mint, proofs, unit} object (a NUT-18 payload) becomes a token', () => {
    const t = only(JSON.stringify({ id: null, memo: null, mint: MINT, unit: 'sat', proofs }, null, 2))
    expect(t.format).toBe('JSON')
    expect(t.amount).toBe(10n)
    expect(t.v4).toStartWith('cashuB')
  })

  test('a {token: [...]} object does too', () => {
    expect(only(JSON.stringify({ token: [{ mint: MINT, proofs }] })).amount).toBe(10n)
  })

  test('bare proofs with no mint are refused with the reason', () => {
    for (const input of [JSON.stringify(proofs), JSON.stringify({ proofs })]) {
      const out = repairToken(input)
      expect(out.tokens).toEqual([])
      expect(out.problems[0]!.title).toContain('which mint')
    }
  })

  test('a token with no proofs is reported', () => {
    expect(repairToken(v3({ token: [{ mint: MINT, proofs: [] }] })).problems[0]!.title).toContain('no proofs')
  })

  test('JSON with a key twice is refused', () => {
    const out = repairToken(v3(`{"token":[{"mint":"${MINT}","mint":"https://evil.example","proofs":[]}]}`))
    expect(out.tokens).toEqual([])
    expect(out.problems[0]!.code).toBe('T11')
  })
})

describe('T10 · V4 fields other wallets wrote differently', () => {
  const witness = '{"signatures":["ab"]}'

  test('a witness under "witness" (old CDK) is moved to "w", not lost', () => {
    const t = only(v4Token([v4Proof(P8, { witness })]))
    expect(t.proofs[0]!.witness).toBe(witness)
    expect(codes(t)).toContain('T10')
    expect((decodeCbor(base64UrlToBytes(t.v4!.slice(6))).value as { t: { p: { w: string }[] }[] }).t[0]!.p[0]!.w).toBe(witness)
  })

  test('pe as hex text (old CDK) becomes bytes', () => {
    const e = P2.C
    const t = only(v4Token([v4Proof(P8, { pe: e })]))
    expect(t.proofs[0]!.p2pk_e).toBe(e)
    expect(codes(t)).toContain('T10')
    const pe = (decodeCbor(base64UrlToBytes(t.v4!.slice(6))).value as { t: { p: { pe: Uint8Array }[] }[] }).t[0]!.p[0]!.pe
    expect(pe).toBeInstanceOf(Uint8Array)
    expect(pe).toHaveLength(33)
  })

  test('d: null on a proof (CDK) is removed', () => {
    const bytes = [...encodeCbor(v4Proof(P8))]
    // One more pair in the proof map: "d": null.
    const withNull = Uint8Array.from([0xa4, ...bytes.slice(1), 0x61, 0x64, 0xf6])
    const whole = Uint8Array.from([0xa3, ...encodeCbor({ m: MINT, u: 'sat' }).slice(1), 0x61, 0x74, 0x81, 0xa2, 0x61, 0x69, ...encodeCbor(hexToBytes(ID)), 0x61, 0x70, 0x81, ...withNull])
    const t = only(`cashuB${bytesToBase64Url(whole)}`)
    expect(codes(t)).toContain('T10')
    expect(t.proofs).toEqual([P8])
  })

  test('one keyset split across several groups is regrouped', () => {
    const t = only(v4({ m: MINT, u: 'sat', t: [{ i: hexToBytes(ID), p: [v4Proof(P2)] }, { i: hexToBytes(ID), p: [v4Proof(P8)] }] }))
    expect((decodeCbor(base64UrlToBytes(t.v4!.slice(6))).value as { t: unknown[] }).t).toHaveLength(1)
    expect(t.amount).toBe(10n)
  })

  test('unknown keys are ignored', () => {
    expect(only(v4Token([v4Proof(P8, { zz: 'future' })], { x: 1 })).proofs).toEqual([P8])
  })
})

// ---- P: proofs ----

describe('P1 · duplicate secrets', () => {
  test('exact copies are reduced to one, and the removal is reported with its amount', () => {
    const t = only(encodeTokenV4(token({ proofs: [P2, P8, P8, P2, P8] })))
    expect(t.proofs).toEqual([P2, P8])
    expect(t.amount).toBe(10n)
    expect(codes(t)).toContain('P1')
    expect(t.removed.map((r) => [r.code, r.amount])).toEqual([
      ['P1', 8n],
      ['P1', 2n],
      ['P1', 8n],
    ])
    for (const r of t.removed) expect(r.reason).toContain('exact copy')
  })

  test('a copy with the id shortened is still the same proof', () => {
    const full = `01${'ab'.repeat(32)}`
    const t = only(v3({ token: [{ mint: MINT, proofs: [{ ...P8, amount: 8, id: full }, { ...P8, amount: 8, id: full.slice(0, 16) }] }] }))
    expect(t.proofs).toHaveLength(1)
  })

  test('copies that disagree are all set aside: at most one is real', () => {
    const t = only(encodeTokenV4(token({ proofs: [P2, P8, { ...P8, amount: 64n }] })))
    expect(t.proofs).toEqual([P2])
    expect(t.removed.map((r) => r.amount)).toEqual([8n, 64n])
    for (const r of t.removed) expect(r.reason).toContain('At most one')
  })

  test('every proof that went in is either kept or listed as removed', () => {
    const input = [P2, P8, P8, { ...P8, amount: 64n }, P2]
    const t = only(encodeTokenV4(token({ proofs: input })))
    expect(t.proofs.length + t.removed.length).toBe(input.length)
  })
})

describe('P2 · amounts', () => {
  const withAmount = (amount: string) => v3(`{"token":[{"mint":"${MINT}","proofs":[{"id":"${ID}","amount":${amount},"secret":"${P8.secret}","C":"${P8.C}"},{"id":"${ID}","amount":2,"secret":"${P2.secret}","C":"${P2.C}"}]}]}`)

  test('a quoted amount ("8") is rewritten as a number', () => {
    const t = only(withAmount('"8"'))
    expect(t.amount).toBe(10n)
    expect(codes(t)).toContain('P2')
  })

  test('an amount beyond 2^53 keeps every digit', () => {
    const t = only(withAmount('9007199254740993'))
    expect(t.proofs[0]!.amount).toBe(9007199254740993n)
    expect(readBack(t.v4!).proofs.find((p) => p.secret === P8.secret)!.amount.toBigInt()).toBe(9007199254740993n)
  })

  test.each(['0', '-8', '8.5', '"02"', '"1e3"', '"8 "', 'null', 'true'])('amount %s makes the proof dead, and reported', (amount) => {
    const t = only(withAmount(amount))
    expect(t.proofs).toEqual([P2])
    expect(t.removed).toHaveLength(1)
    expect(t.removed[0]!.code).toBe('P2')
  })
})

describe('P3 · incomplete DLEQ', () => {
  const e = 'ab'.repeat(32)
  const s = 'cd'.repeat(32)
  const r = 'ef'.repeat(32)

  test('a DLEQ with no r is removed, and said to be', () => {
    const t = only(v3({ token: [{ mint: MINT, proofs: [{ ...P8, amount: 8, dleq: { e, s } }, { ...P2, amount: 2 }] }] }))
    expect(t.proofs[0]!.dleq).toBeUndefined()
    const repair = t.repairs.find((x) => x.code === 'P3')!
    expect(repair.text).toContain('1 proof')
    expect(repair.detail).toContain('can no longer be verified offline')
    // The proof itself is kept: it's the DLEQ that's incomplete, not the money.
    expect(t.proofs).toHaveLength(2)
    expect(t.amount).toBe(10n)
  })

  test('in V4 too, where the fields are bytes', () => {
    const t = only(v4Token([v4Proof(P8, { d: { e: hexToBytes(e), s: hexToBytes(s) } })]))
    expect(t.proofs[0]!.dleq).toBeUndefined()
    expect(codes(t)).toContain('P3')
    expect(t.v4).not.toBeNull()
  })

  test.each([
    ['fields that aren’t text', { e: 1, s: 2, r: 3 }],
    ['fields that aren’t hex', { e: 'zz', s, r }],
    ['an empty r', { e, s, r: '' }],
    ['not a map', 'dleq'],
  ])('a DLEQ with %s is removed', (_, dleq) => {
    const t = only(v3({ token: [{ mint: MINT, proofs: [{ ...P8, amount: 8, dleq }] }] }))
    expect(t.proofs[0]!.dleq).toBeUndefined()
    expect(codes(t)).toContain('P3')
  })

  test('a complete DLEQ is kept, in both encodings', () => {
    const t = only(v3({ token: [{ mint: MINT, proofs: [{ ...P8, amount: 8, dleq: { e, s, r } }] }] }))
    expect(t.proofs[0]!.dleq).toEqual({ e, s, r })
    expect(codes(t)).not.toContain('P3')
    expect(readBack(t.v4!).proofs[0]!.dleq).toEqual({ e, s, r })
    expect(readBack(t.v3!).proofs[0]!.dleq).toEqual({ e, s, r })
  })
})

describe('P5 · the signature point C', () => {
  test('uppercase hex is lowercased', () => {
    const t = only(v3({ token: [{ mint: MINT, proofs: [{ ...P8, amount: 8, C: P8.C.toUpperCase() }] }] }))
    expect(t.proofs[0]!.C).toBe(P8.C)
    expect(codes(t)).toContain('P5')
  })

  test('an uncompressed point is compressed to the same point', async () => {
    const { secp256k1 } = await import('@noble/curves/secp256k1.js')
    const uncompressed = secp256k1.Point.fromHex(P8.C).toHex(false)
    expect(uncompressed).toHaveLength(130)
    const t = only(v3({ token: [{ mint: MINT, proofs: [{ ...P8, amount: 8, C: uncompressed }] }] }))
    expect(t.proofs[0]!.C).toBe(P8.C)
  })

  test.each([
    ['not on the curve', `02${'00'.repeat(32)}`],
    ['the wrong length', P8.C.slice(0, 64)],
    ['a bad prefix', `05${P8.C.slice(2)}`],
    ['not hex', 'nothex'],
  ])('a C that is %s makes the proof dead, and reported', (_, C) => {
    const t = only(v3({ token: [{ mint: MINT, proofs: [{ ...P8, amount: 8, C }, { ...P2, amount: 2 }] }] }))
    expect(t.proofs).toEqual([P2])
    expect(t.removed[0]!).toMatchObject({ code: 'P5', amount: 8n, secret: P8.secret })
  })
})

describe('P6 · witnesses', () => {
  const witness = { signatures: ['ab'.repeat(64)] }
  const asString = JSON.stringify(witness)

  test('an object is written as the JSON string it should be', () => {
    const t = only(v3({ token: [{ mint: MINT, proofs: [{ ...P8, amount: 8, witness }] }] }))
    expect(t.proofs[0]!.witness).toBe(asString)
    expect(codes(t)).toContain('P6')
  })

  test('a witness JSON-encoded twice (or three times) is unwrapped', () => {
    for (const nested of [JSON.stringify(asString), JSON.stringify(JSON.stringify(asString))]) {
      const t = only(v4Token([v4Proof(P8, { w: nested })]))
      expect(t.proofs[0]!.witness).toBe(asString)
      expect(codes(t)).toContain('P6')
    }
  })

  test('a correct witness is left exactly as it is', () => {
    const t = only(v4Token([v4Proof(P8, { w: asString })]))
    expect(t.proofs[0]!.witness).toBe(asString)
    expect(codes(t)).not.toContain('P6')
    expect(readBack(t.v4!).proofs[0]!.witness).toBe(asString)
  })

  test('an empty witness is removed', () => {
    const t = only(v3({ token: [{ mint: MINT, proofs: [{ ...P8, amount: 8, witness: '' }] }] }))
    expect(t.proofs[0]!.witness).toBeUndefined()
  })
})

describe('P7, P8 · spending conditions', () => {
  const key = P8.C
  const p2pk = (tags?: string[][]) => JSON.stringify(['P2PK', { nonce: '00', data: key, ...(tags ? { tags } : {}) }])
  const now = 1_800_000_000

  test('a plain secret has no lock', () => {
    expect(readLock(P8.secret)).toBeUndefined()
    expect(readLock('[not json')).toBeUndefined()
  })

  test('P2PK with no locktime is permanent', () => {
    expect(readLock(p2pk(), now)!.state).toBe('permanent')
  })

  test('a locktime in the future is active; in the past, anyone can spend', () => {
    expect(readLock(p2pk([['locktime', String(now + 60)]]), now)!.state).toBe('active')
    expect(readLock(p2pk([['locktime', String(now - 60)]]), now)!.state).toBe('expired-anyone')
  })

  test('expired with a refund key: the sender can take it back', () => {
    expect(
      readLock(
        p2pk([
          ['locktime', String(now - 60)],
          ['refund', P2.C],
        ]),
        now,
      )!.state,
    ).toBe('expired-refund')
  })

  test.each([
    ['a key-only tag', [['locktime']]],
    ['a tag twice', [['locktime', '1'], ['locktime', '2']]],
    ['an unknown sigflag', [['sigflag', 'SIG_SOME']]],
    ['n_sigs above the number of keys', [['n_sigs', '3']]],
    ['n_sigs of zero', [['n_sigs', '0']]],
    ['a key listed twice', [['pubkeys', P2.C, P2.C]]],
  ])('%s is malformed', (_, tags) => {
    expect(readLock(p2pk(tags as string[][]), now)!.state).toBe('malformed')
  })

  test('an HTLC needs a 32-byte hash', () => {
    expect(readLock(JSON.stringify(['HTLC', { nonce: '00', data: 'ab'.repeat(32) }]), now)!.state).toBe('permanent')
    expect(readLock(JSON.stringify(['HTLC', { nonce: '00', data: 'abcd' }]), now)!.state).toBe('malformed')
  })

  test('a locked proof is kept and flagged, never dropped and never "fixed"', () => {
    const secret = p2pk([['locktime']])
    const t = only(encodeTokenV4(token({ proofs: [{ ...P8, secret }] })))
    expect(t.proofs[0]!.secret).toBe(secret)
    expect(t.proofs[0]!.lock!.state).toBe('malformed')
    expect(t.notes.some((n) => n.code === 'P7' && n.level === 'fail')).toBe(true)
    expect(t.removed).toEqual([])
  })
})

describe('P9 · the NUT-28 ephemeral key', () => {
  test('p2pk_e is kept, and V3, which would lose it, is not offered (NUT-28 vector)', () => {
    const t = only(V4_P2BK)
    expect(t.proofs.every((p) => p.p2pk_e?.length === 66)).toBe(true)
    expect(t.v4).toBe(V4_P2BK)
    expect(t.v3).toBeNull()
    expect(t.v3Blocked).toContain('p2pk_e')
  })
})

// ---- Rule 0 ----

describe('a proof’s secret is never changed', () => {
  const nasty = [
    '  leading and trailing spaces  ',
    '\ttab and\nnewline\r\n',
    'e\u0301 decomposed (NFD)',
    'é composed (NFC)',
    'byte-order mark \uFEFF in the middle',
    'zero\u200Bwidth\u200Djoiner\u2060',
    'soft\u00ADhyphen and \u202Eoverride\u202C',
    'UPPERCASE0123ABCDEF and lowercase0123abcdef',
    'nul \u0000 inside',
    'emoji 🥜\uFE0F with a variation selector',
    '%41%20percent%2Bencoded',
    'cashu:cashuBlooks-like-a-token',
    '+/=_- every base64 character',
    '"quoted" and \\backslashed\\',
    '["P2PK",  {"nonce":"00",   "data":"02bc9097997d81afb2cc7346b5e4345a9346bd2a506eb7958598a72f0cf85163ea"}]',
    '０１２ full-width digits and ß ǅ ﬁ ligatures',
  ]
  const proofs = nasty.map((secret, i) => ({ ...(i % 2 ? P2 : P8), secret }))
  const bytes = (s: string) => [...new TextEncoder().encode(s)]

  const dirt: [string, (t: string) => string][] = [
    ['as it is', (t) => t],
    ['behind cashu:', (t) => `cashu:${t}`],
    ['in a sentence', (t) => `take this ${t} — cheers`],
    ['wrapped across lines', (t) => t.replace(/(.{60})/g, '$1\n')],
    ['with invisible characters in it', (t) => t.replace(/(.{97})/g, '$1\u200B')],
    ['percent-encoded', (t) => `https://x.example/?t=${encodeURIComponent(t)}`],
    ['in a peanut', (t) => peanutEncode(t)],
    ['with an uppercased prefix', (t) => t.replace(/^cashu([AB])/, 'CASHU$1')],
    ['padded, in standard base64', (t) => `${t.slice(0, 6)}${t.slice(6).replace(/-/g, '+').replace(/_/g, '/')}==`.replace(/=+$/, (m) => m.slice(0, (4 - ((t.length - 6) % 4)) % 4))],
  ]

  describe.each([
    ['V4', encodeTokenV4(token({ proofs }))],
    ['V3', encodeTokenV3(token({ proofs }))],
  ])('from a %s token', (_, clean) => {
    test.each(dirt)('%s', (_, soil) => {
      const t = only(soil(clean))
      // Every secret, in order, identical code unit for code unit.
      expect(secrets(t)).toEqual(nasty)
      expect(t.removed).toEqual([])
      // And still identical, byte for byte, after cashu-ts decodes what this tool wrote.
      for (const encoded of [t.v4!, t.v3!]) {
        const back = readBack(encoded).proofs.map((p) => bytes(p.secret))
        expect(back.sort()).toEqual(nasty.map(bytes).sort())
      }
    })
  })

  test('from bare JSON, where the secrets sit in the pasted text itself', () => {
    const json = JSON.stringify({ mint: MINT, unit: 'sat', proofs: proofs.map((p) => ({ ...p, amount: Number(p.amount) })) }, null, 2)
    const t = only(json)
    expect(secrets(t)).toEqual(nasty)
  })

  test('a secret that begins with a byte-order mark keeps it, and is only offered in an encoding cashu-ts reads back unchanged', () => {
    // cashu-ts 5.0.0-rc.4 decodes V4 text with a decoder that drops a leading U+FEFF, which
    // would change this secret. The read-back check catches that: cashuB is withheld, with the
    // reason, and cashuA (where the mark sits inside a JSON string) is offered.
    const secret = '\uFEFFbyte-order mark first'
    for (const encoded of [encodeTokenV4(token({ proofs: [{ ...P8, secret }] })), encodeTokenV3(token({ proofs: [{ ...P8, secret }] }))]) {
      const t = only(encoded)
      expect(t.proofs[0]!.secret).toBe(secret)
      expect(t.removed).toEqual([])
      expect(t.v4).toBeNull()
      expect(t.v4Blocked).toContain('different secret')
      expect(readBack(t.v3!).proofs[0]!.secret).toBe(secret)
    }
  })

  test('secrets that differ only by Unicode normalisation stay two proofs', () => {
    const t = only(encodeTokenV4(token({ proofs: [{ ...P8, secret: 'e\u0301' }, { ...P8, secret: 'é' }] })))
    expect(t.proofs).toHaveLength(2)
    expect(t.removed).toEqual([])
  })

  test('a repair to C, id, amount, DLEQ and witness leaves the secret beside them alone', () => {
    const secret = ' Mixed CASE \u200B secret '
    const t = only(
      `CASHU:${v3({
        token: [{ mint: `${MINT}//`, proofs: [{ id: ID.toUpperCase(), amount: '8', secret, C: P8.C.toUpperCase(), dleq: { e: 'ab', s: 'cd' }, witness: { signatures: [] } }] }],
        unit: 'SAT',
        memo: null,
      })}==`,
    )
    expect(codes(t)).toEqual(expect.arrayContaining(['E1', 'T1', 'T6', 'T7', 'T8', 'P2', 'P3', 'P5', 'P6']))
    expect(t.proofs[0]!.secret).toBe(secret)
    expect(readBack(t.v4!).proofs[0]!.secret).toBe(secret)
  })
})

describe('nothing is dropped quietly', () => {
  test('every proof in a messy token is either in the clean token or in the removed list, with an amount where it had one', () => {
    const t = only(
      v3({
        token: [
          {
            mint: MINT,
            proofs: [
              { ...P2, amount: 2 },
              { ...P2, amount: 2 },
              { ...P8, amount: 8, C: 'nothex' },
              { ...P8, amount: 0, secret: 'zero' },
              { ...P8, amount: 4, secret: 'bad id', id: 'abcd' },
              { ...P8, amount: 16 },
            ],
          },
        ],
      }),
    )
    expect(t.proofs.map((p) => p.amount)).toEqual([2n, 16n])
    expect(t.removed.map((r) => [r.code, r.amount])).toEqual([
      ['P5', 8n],
      ['P2', null],
      ['T8', 4n],
      ['P1', 2n],
    ])
    expect(t.proofs.length + t.removed.length).toBe(6)
    for (const r of t.removed) expect(r.reason.length).toBeGreaterThan(10)
  })

  test('a token whose proofs are all dead still reports each one', () => {
    const t = only(v3({ token: [{ mint: MINT, proofs: [{ ...P8, amount: 8, C: 'nothex' }] }] }))
    expect(t.proofs).toEqual([])
    expect(t.removed).toHaveLength(1)
    expect(t.v4).toBeNull()
    expect(t.v4Blocked).toContain('no proofs left')
  })
})

describe('input that isn’t a token', () => {
  test.each(['', '   ', 'hello', 'lnbc1pvjluezsp5zyg3zyg3zyg3', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', '{"hello":"world"}', '[1,2,3]'])('%j gives nothing, and no error', (input) => {
    const out = repairToken(input)
    expect(out.tokens).toEqual([])
  })

  test('never throws, whatever is thrown at it', () => {
    const base = V4
    for (let i = 6; i < base.length; i += 7) {
      for (const mutate of [(s: string) => s.slice(0, i), (s: string) => `${s.slice(0, i)}A${s.slice(i + 1)}`, (s: string) => s.slice(0, i) + s.slice(i + 3)]) {
        expect(() => repairToken(mutate(base))).not.toThrow()
      }
    }
  })
})
