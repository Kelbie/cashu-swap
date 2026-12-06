// The token repairer's offline half: text in, clean tokens and a full account out. Every step
// here is one of the bugs catalogued in docs/token-repair-catalog.md (the E, T and P codes), and
// needs nothing from a mint. mint.ts does the half that does.
//
// Two rules hold everywhere (the catalog's "Rule 0"):
//
//   1. A proof's `secret` is never changed. Not trimmed, not normalised, not re-escaped: the mint
//      knows a proof by hash_to_curve(secret), so a changed secret is a destroyed proof. Repairs
//      touch only how `C`, `id`, `amount` and the wrapper around them are written.
//   2. No proof disappears quietly. Whatever is removed from a token (an exact duplicate, a proof
//      that can never be spent) is listed with its amount and the reason, and whatever is changed
//      is listed as a repair.
//
// A repaired token is only offered once cashu-ts decodes it back to the same proofs.

import { getDecodedToken, isBlsKeyset, pointFromHexAuto } from '@cashu/cashu-ts'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { normalizeMintUrl } from '@/lib/mint-url'
import {
  base64UrlToBytes,
  bytesToHex,
  canEncodeV4,
  CodecError,
  decodeCbor,
  encodeTokenV3,
  encodeTokenV4,
  isDict,
  isHex,
  parseJsonStrict,
  shortKeysetId,
  type CborQuirk,
  type Dict,
  type TokenParts,
  type TokenProof,
} from '@/lib/token-codec'

// ---- what a repair run reports ----

/** One thing that was fixed, by its code in the catalog (E1, T10, P3, …). */
export type Repair = {
  code: string
  /** What was done, as a sentence: "Removed the cashu: prefix." */
  text: string
  /** Why it mattered, or what was lost by it. */
  detail?: string
}

/** Something about the token worth knowing that isn't a fix. */
export type Note = { level: 'info' | 'warn' | 'fail'; code: string; text: string }

/** A proof that isn't in the cleaned token, and why. */
export type Removed = {
  code: string
  /** The proof's amount, when it had a readable one. */
  amount: bigint | null
  /** Its secret, when it had one, so it can be told apart. Never altered. */
  secret?: string
  reason: string
}

export type LockState = 'permanent' | 'active' | 'expired-anyone' | 'expired-refund' | 'malformed'

/** A NUT-10 spending condition read from a proof's secret (never written back). */
export type Lock = {
  kind: string
  state: LockState
  /** Unix seconds, when the lock has a numeric locktime. */
  locktime?: number
  text: string
}

export type CleanProof = TokenProof & { lock?: Lock }

export type RepairedToken = {
  /** How it arrived. "V3" and "V4" are token versions (cashuA, cashuB), not keyset versions. */
  format: 'V3 · cashuA' | 'V4 · cashuB' | 'Raw · crawB' | 'JSON'
  /** The mint's address, normalised. */
  mint: string
  /** False when the address couldn't be normalised: it's kept as written and can't be asked. */
  mintValid: boolean
  unit: string
  /** True when the token named no unit and `sat` was assumed. The mint check settles it. */
  unitAssumed: boolean
  memo?: string
  proofs: CleanProof[]
  amount: bigint
  removed: Removed[]
  repairs: Repair[]
  notes: Note[]
  /** The clean token as cashuB, or null with the reason it can't be written that way. */
  v4: string | null
  v4Blocked?: string
  /** The clean token as cashuA, or null with the reason. */
  v3: string | null
  v3Blocked?: string
}

/** Input that looked like a token but couldn't be made into one. */
export type Problem = { code: string; title: string; detail: string }

export type RepairOutcome = {
  tokens: RepairedToken[]
  problems: Problem[]
  /** Payment requests found in the input: not tokens, and not this tool's to read. */
  requests: string[]
}

// ---- text: finding the token in what was pasted (E1–E8, E10) ----

const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF\u00AD\u202A-\u202E\u2066-\u2069]/g
const ALPHABET_RUN = /^[A-Za-z0-9+/=_-]+/
const SCHEMES = /^(?:web\+cashu:\/\/|cashu:\/\/|cashu:)/i

/** E3. cashu.me can hide a token in the variation selectors after a 🥜: each selector is one
 *  byte. Every run of selectors is collected, not just the first, so a message an app split in
 *  two still yields the whole token. Returns the hidden text and the visible rest. */
export function peanutDecode(text: string): { hidden: string; rest: string; selectors: number } {
  let hidden = ''
  let rest = ''
  let selectors = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0)!
    const byte = cp >= 0xfe00 && cp <= 0xfe0f ? cp - 0xfe00 : cp >= 0xe0100 && cp <= 0xe01ef ? cp - 0xe0100 + 16 : -1
    if (byte < 0) {
      rest += ch
      continue
    }
    selectors++
    // A stray selector (a keyboard's U+FE0F after an emoji) decodes to a control byte that no
    // token contains; those are let go.
    if (byte >= 0x20) hidden += String.fromCharCode(byte)
  }
  return { hidden, rest, selectors }
}

/** The inverse, as cashu.me writes it. Here for tests and for anyone checking the mapping. */
export function peanutEncode(token: string): string {
  let out = '🥜'
  for (const ch of token) {
    const b = ch.charCodeAt(0)
    if (b > 255) continue
    out += String.fromCodePoint(b < 16 ? 0xfe00 + b : 0xe0100 + b - 16)
  }
  return out
}

/** E2. Undoes percent-encoding, repeatedly while any remains (a link pasted from a link). */
function urlDecode(text: string): string {
  let out = text
  for (let i = 0; i < 3 && /%[0-9A-Fa-f]{2}/.test(out); i++) {
    let next: string
    try {
      next = decodeURIComponent(out)
    } catch {
      // Something else in the text isn't valid percent-encoding: decode the plain ASCII escapes.
      next = out.replace(/%([0-7][0-9A-Fa-f])/g, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)))
    }
    if (next === out) break
    out = next
  }
  return out
}

type Found = {
  version: 'A' | 'B'
  /** The token as it stood in the text, prefix and all. */
  raw: string
  /** The decoded structure: a JSON value for A, a CBOR value for B. */
  value: unknown
  format: RepairedToken['format']
  repairs: Repair[]
  notes: Note[]
}

type Attempt = { ok: true; value: unknown; trailing: number; quirks: Set<CborQuirk>; standard: boolean; padded: boolean } | { ok: false; error: CodecError }

/** Decodes one payload (the part after cashuA / cashuB) to its structure. */
function decodePayload(version: 'A' | 'B', payload: string): Attempt {
  try {
    const bytes = base64UrlToBytes(payload)
    const standard = /[+/]/.test(payload)
    const padded = /=+$/.test(payload)
    if (version === 'A') {
      let text: string
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch {
        throw new CodecError('malformed', 'The token’s JSON is not valid UTF-8')
      }
      return { ok: true, value: parseJsonStrict(text), trailing: 0, quirks: new Set(), standard, padded }
    }
    const { value, trailing, quirks } = decodeCbor(bytes)
    return { ok: true, value, trailing, quirks, standard, padded }
  } catch (e) {
    return { ok: false, error: e instanceof CodecError ? e : new CodecError('malformed', e instanceof Error ? e.message : String(e)) }
  }
}

const quirkWords: Record<CborQuirk, string> = {
  'indefinite-length': 'indefinite-length containers',
  tag: 'tags',
  float: 'floating-point numbers',
  'non-text-key': 'non-text map keys',
}

/** The repairs and notes that go with a payload that decoded. */
function payloadRepairs(a: Extract<Attempt, { ok: true }>, repairs: Repair[], notes: Note[]) {
  if (a.standard)
    repairs.push({
      code: 'E5',
      text: 'Converted standard base64 (+ and /) to base64url (- and _).',
      detail: 'NUT-00 specifies base64url. cashu-ts and CDK reject a token written with + or /; nutshell accepts it, which is how such tokens get passed on.',
    })
  if (a.padded) repairs.push({ code: 'E6', text: 'Removed the base64 padding (=).', detail: 'Padding is optional; the canonical form has none.' })
  if (a.quirks.size)
    repairs.push({
      code: 'E9',
      text: `Re-encoded the CBOR without ${[...a.quirks].map((q) => quirkWords[q]).join(', ')}.`,
      detail: 'CDK and nutshell read these; cashu-ts refuses them, so the token only worked in some wallets.',
    })
  if (a.trailing > 0)
    notes.push({ level: 'warn', code: 'E8', text: `${a.trailing} extra ${a.trailing === 1 ? 'byte' : 'bytes'} after the token’s data were ignored. If the token was glued to something else, that part is not here.` })
}

function describe(error: CodecError, version: 'A' | 'B'): Problem {
  if (error.kind === 'truncated')
    return {
      code: 'E8',
      title: 'This token was cut short',
      detail: 'Its data ends partway through, as happens when a chat preview or a character limit trims it. Nothing can be recovered from the part that’s here: ask for the whole token again.',
    }
  if (error.kind === 'duplicate-key')
    return {
      code: version === 'A' ? 'T11' : 'E9',
      title: 'This token is ambiguous',
      detail: `${error.message}. Wallets would disagree about which value counts, and two mints in one token can be a phishing attempt, so it isn’t repaired.`,
    }
  return { code: version === 'A' ? 'E11' : 'E9', title: 'This token can’t be decoded', detail: `${error.message}. Check it was copied whole, with nothing changed.` }
}

/** Finds every token in the text. Each is tried as it stands first; only if that fails are the
 *  wider readings tried (cut at padding, joined across line breaks). */
function findTokens(text: string, base: Repair[]): { found: Found[]; problems: Problem[] } {
  const found: Found[] = []
  const problems: Problem[] = []
  const prefix = /((?:(?:web\+cashu:\/\/|cashu:\/\/|cashu:))*)(cashu)([ABab])/gi
  let consumed = 0

  for (let m = prefix.exec(text); m; m = prefix.exec(text)) {
    if (m.index < consumed) continue
    const [whole, schemes, word, letter] = m as unknown as [string, string, string, string]
    const version = letter.toUpperCase() as 'A' | 'B'
    const start = m.index + whole.length
    const run = ALPHABET_RUN.exec(text.slice(start))?.[0] ?? ''
    const exactCase = word === 'cashu' && letter === version
    // "cashubtc", "Cashu Bob": the word in prose, not a token.
    if (!run || (!exactCase && !(run.length >= 16 && /^(eyJ|[opv])/i.test(run)))) continue

    const repairs: Repair[] = [...base]
    const notes: Note[] = []
    let schemeCount = 0
    for (let rest = schemes; SCHEMES.test(rest); rest = rest.replace(SCHEMES, '')) schemeCount++
    if (schemeCount)
      repairs.push({
        code: 'E1',
        text: schemeCount === 1 ? `Removed the ${schemes.toLowerCase()} prefix.` : `Removed ${schemeCount} stacked URI prefixes (${schemes.toLowerCase()}).`,
        detail: 'CDK and nutshell can’t read a token with a URI scheme in front, so the clean token has none.',
      })
    if (!exactCase)
      repairs.push({ code: 'E7', text: `Corrected the prefix from ${word}${letter} to cashu${version}.`, detail: 'Wallets only accept the exact prefix.' })

    // A payload with no lowercase letters was uppercased on its way here (QR alphanumeric mode
    // does it). Base64 is case-sensitive, so the data is gone.
    if (run.length >= 16 && !/[a-z]/.test(run) && /[A-Z]/.test(run)) {
      problems.push({
        code: 'E7',
        title: 'This token was uppercased',
        detail: 'Every letter in it is a capital, which base64 can’t survive: each letter’s case is part of the data. It can’t be repaired; ask for the token again as text.',
      })
      consumed = start + run.length
      continue
    }

    const attempts: { payload: string; length: number; repair?: Repair; note?: Note }[] = [{ payload: run, length: run.length }]
    // E6: padding in the middle usually means something was glued on after the token.
    const glued = /^([^=]+=+)[^=]/.exec(run)
    if (glued)
      attempts.push({
        payload: glued[1]!,
        length: glued[1]!.length,
        note: { level: 'warn', code: 'E6', text: 'The text carried on after the token’s padding. What followed was read separately, not as part of this token.' },
      })
    // E4: a token broken across lines or by spaces. Each further piece is tried in turn.
    let joined = run
    let reach = run.length
    for (let i = 0; i < 64; i++) {
      const next = /^\s+([A-Za-z0-9+/=_-]+)/.exec(text.slice(start + reach))
      if (!next) break
      joined += next[1]!
      reach += next[0].length
      attempts.push({
        payload: joined,
        length: reach,
        repair: { code: 'E4', text: 'Joined the token back together across line breaks or spaces.', detail: 'NUT-00 tokens contain no whitespace.' },
      })
    }

    let first: CodecError | undefined
    let done = false
    for (const attempt of attempts) {
      const result = decodePayload(version, attempt.payload)
      if (!result.ok) {
        first ??= result.error
        continue
      }
      if (attempt.repair) repairs.push(attempt.repair)
      if (attempt.note) notes.push(attempt.note)
      payloadRepairs(result, repairs, notes)
      found.push({ version, raw: text.slice(m.index, start + attempt.length), value: result.value, format: version === 'A' ? 'V3 · cashuA' : 'V4 · cashuB', repairs, notes })
      consumed = start + attempt.length
      done = true
      break
    }
    if (!done) {
      problems.push(describe(first!, version))
      consumed = start + run.length
    }
  }
  return { found, problems }
}

/** A V4 token's top-level map: it names a mint and carries proof groups. */
const looksLikeV4 = (v: unknown): v is Dict => isDict(v) && 'm' in v && 't' in v

/** E7, E10: input with no cashuA / cashuB in it. It may be a token that lost its prefix, or a
 *  raw (crawB) token as hex or base64. */
function findHeaderless(text: string, base: Repair[]): { found: Found[]; problems: Problem[] } {
  const trimmed = text.trim()
  const compact = trimmed.replace(/\s+/g, '').replace(/^["'`<([]+|["'`>)\].,;!?]+$/g, '')
  const one = (f: Omit<Found, 'repairs' | 'notes' | 'raw'>, repair: Repair, a?: Extract<Attempt, { ok: true }>) => {
    const repairs = [...base, repair]
    const notes: Note[] = []
    if (a) payloadRepairs(a, repairs, notes)
    return { found: [{ ...f, raw: trimmed, repairs, notes }], problems: [] }
  }
  const none = { found: [], problems: [] }

  // crawB as hex ("6372617742…") or as base64 ("Y3Jhd0I…").
  let raw: Uint8Array | undefined
  if (/^6372617742(?:[0-9a-f]{2})+$/i.test(compact)) raw = Uint8Array.from(compact.match(/../g)!.map((h) => Number.parseInt(h, 16)))
  else if (/^Y3Jhd0[I-L][A-Za-z0-9+/=_-]+$/.test(compact)) {
    try {
      raw = base64UrlToBytes(compact)
    } catch {
      raw = undefined
    }
  }
  if (raw && new TextDecoder().decode(raw.subarray(0, 5)) === 'crawB') {
    try {
      const { value, trailing, quirks } = decodeCbor(raw.subarray(5))
      if (looksLikeV4(value))
        return one(
          { version: 'B', value, format: 'Raw · crawB' },
          { code: 'E10', text: 'Converted a raw binary token (crawB) to text.', detail: 'The raw form is for NFC; nutshell can’t read it at all.' },
          { ok: true, value, trailing, quirks, standard: false, padded: false },
        )
    } catch (e) {
      if (e instanceof CodecError) return { found: [], problems: [describe(e, 'B')] }
    }
  }

  if (compact.length >= 24 && /^[A-Za-z0-9+/=_-]+$/.test(compact)) {
    const missing = (version: 'A' | 'B'): Repair => ({
      code: 'E7',
      text: `Added the missing cashu${version} prefix.`,
      detail: `The data is a ${version === 'A' ? 'V3' : 'V4'} token’s, but it had no prefix, and wallets refuse a token without one.`,
    })
    // {"token": in base64.
    if (compact.startsWith('eyJ')) {
      const a = decodePayload('A', compact)
      if (a.ok && isDict(a.value) && ('token' in a.value || 'proofs' in a.value)) return one({ version: 'A', value: a.value, format: 'V3 · cashuA' }, missing('A'), a)
    }
    const b = decodePayload('B', compact)
    if (b.ok && looksLikeV4(b.value)) return one({ version: 'B', value: b.value, format: 'V4 · cashuB' }, missing('B'), b)
  }
  return none
}

// ---- proofs: reading each one without changing what it is (P1–P10, T8, T10) ----

type Tally = Map<string, { repair: Repair; count: number }>

/** Counts a repair made to one proof, so the report says "in 3 proofs" once. */
function tally(tallies: Tally, code: string, text: string, detail?: string) {
  const key = `${code}:${text}`
  const entry = tallies.get(key)
  if (entry) entry.count++
  else tallies.set(key, { repair: { code, text, detail }, count: 1 })
}

const plural = (n: number, word = 'proof') => `${n} ${word}${n === 1 ? '' : 's'}`

/** Hex from a value that should be bytes (V4) or hex text (V3). */
function readHex(v: unknown): { hex: string; text: boolean; upper: boolean } | null {
  if (v instanceof Uint8Array) return { hex: bytesToHex(v), text: false, upper: false }
  if (typeof v === 'string' && v.length > 0 && isHex(v)) return { hex: v.toLowerCase(), text: true, upper: v !== v.toLowerCase() }
  return null
}

/** A string with no lone surrogates: one that UTF-8 can carry unchanged. */
function wellFormed(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false
      i++
    } else if (c >= 0xdc00 && c <= 0xdfff) return false
  }
  return true
}

const MAX_AMOUNT = 0xffff_ffff_ffff_ffffn

/** P2. An amount as an exact positive integer, or the reason it isn't one. */
function readAmount(v: unknown, tallies: Tally): bigint | string {
  if (typeof v === 'bigint') return v > 0n && v <= MAX_AMOUNT ? v : `its amount (${v}) is out of range`
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || !Number.isInteger(v)) return `its amount (${v}) is not a whole number`
    if (v <= 0) return v === 0 ? 'its amount is zero' : `its amount (${v}) is negative`
    return BigInt(v)
  }
  if (typeof v === 'string') {
    if (!/^[1-9]\d*$/.test(v)) return `its amount ("${v.slice(0, 24)}") is not a plain whole number`
    const n = BigInt(v)
    if (n > MAX_AMOUNT) return `its amount (${v.slice(0, 24)}) is out of range`
    tally(tallies, 'P2', 'Rewrote an amount written as text ("8") as a number', 'Strict decoders reject a quoted amount.')
    return n
  }
  return v === undefined || v === null ? 'it has no amount' : 'its amount is not a number'
}

/** P5. `C` as lowercase compressed hex, or the reason it can't be a signature. Only how the
 *  point is written changes: an uncompressed point is the same point, compressed. */
function readC(v: unknown, bls: boolean, tallies: Tally): { C: string } | { dead: string } {
  const read = readHex(v)
  if (!read) return { dead: 'its signature (C) is missing or not hex' }
  let hex = read.hex
  if (read.upper) tally(tallies, 'P5', 'Lowercased the hex of a signature (C)')
  if (!bls && hex.length === 130 && hex.startsWith('04')) {
    try {
      hex = secp256k1.Point.fromHex(hex).toHex(true)
      tally(tallies, 'P5', 'Compressed an uncompressed signature point (C)', 'The same point, in the 33-byte form tokens use.')
    } catch {
      return { dead: 'its signature (C) is not a point on the curve' }
    }
  }
  const expected = bls ? 96 : 66
  if (hex.length !== expected) return { dead: `its signature (C) is ${hex.length / 2} bytes, not ${expected / 2}` }
  try {
    pointFromHexAuto(hex)
  } catch {
    return { dead: 'its signature (C) is not a point on the curve' }
  }
  return { C: hex }
}

/** T8. A keyset id as lowercase hex (or a legacy base64 id as it is), or the reason it's dead. */
function readId(v: unknown, tallies: Tally): { id: string; legacy: boolean } | { dead: string } {
  if (v instanceof Uint8Array) v = bytesToHex(v)
  if (typeof v !== 'string' || !v) return { dead: 'it has no keyset id' }
  if (isHex(v)) {
    const id = v.toLowerCase()
    if (id !== v) tally(tallies, 'T8', 'Lowercased a keyset id')
    if (id.length !== 16 && id.length !== 66) return { dead: `its keyset id (${id.slice(0, 20)}${id.length > 20 ? '…' : ''}) is ${id.length / 2} bytes, which is no keyset id length` }
    return { id, legacy: false }
  }
  // Mints from before NUT-02's hex ids used 12 characters of base64.
  if (/^[A-Za-z0-9+/_-]{12}$/.test(v)) return { id: v, legacy: true }
  return { dead: `its keyset id ("${v.slice(0, 20)}") is neither hex nor a legacy id` }
}

/** P3. A DLEQ proof if it's whole; an incomplete one can't be carried, and is reported. */
function readDleq(v: unknown): { dleq?: TokenProof['dleq']; stripped?: string } {
  if (v === undefined || v === null) return {}
  if (!isDict(v)) return { stripped: 'it was not a map' }
  const part = (k: string) => readHex(v[k])?.hex
  const e = part('e')
  const s = part('s')
  const r = part('r')
  if (e && s && r) return { dleq: { e, s, r } }
  const missing = (['e', 's', 'r'] as const).filter((k) => !part(k))
  return { stripped: `it had no usable ${missing.join(' or ')}` }
}

/** P6. A witness as the JSON string NUT-00 says it is. */
function readWitness(v: unknown, tallies: Tally): string | undefined {
  if (v === undefined || v === null) return undefined
  let w: string
  if (typeof v === 'string') w = v
  else if (typeof v === 'object' && !(v instanceof Uint8Array)) {
    w = JSON.stringify(v, (_, x: unknown) => (typeof x === 'bigint' ? x.toString() : x))
    tally(tallies, 'P6', 'Rewrote a witness that was a JSON object as the JSON string it should be')
  } else return undefined
  // A witness encoded twice ("{\"signatures\"…" inside another string): the mint refuses it.
  for (let i = 0; i < 4; i++) {
    let inner: unknown
    try {
      inner = JSON.parse(w)
    } catch {
      break
    }
    if (typeof inner !== 'string') break
    w = inner
    tally(tallies, 'P6', 'Unwrapped a witness that had been JSON-encoded twice', 'An older cashu-ts nested the witness each time a token was decoded and re-encoded, and the mint then refused the spend.')
  }
  if (!w) {
    tally(tallies, 'P6', 'Removed an empty witness')
    return undefined
  }
  return w
}

/** P7, P8. What a NUT-10 secret says about who can spend the proof. Reads only. */
export function readLock(secret: string, now = Date.now() / 1000): Lock | undefined {
  if (!secret.startsWith('[')) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(secret)
  } catch {
    return undefined
  }
  if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== 'string' || typeof parsed[1] !== 'object' || parsed[1] === null) return undefined
  const kind = parsed[0]
  if (kind !== 'P2PK' && kind !== 'HTLC') return undefined
  const body = parsed[1] as { data?: unknown; tags?: unknown }
  const bad = (why: string): Lock => ({
    kind,
    state: 'malformed',
    text: `${kind} condition is malformed (${why}). A mint that enforces ${kind === 'P2PK' ? 'NUT-11' : 'NUT-14'} will refuse it, and the secret can’t be corrected without destroying the proof.`,
  })

  const pubkey = (s: unknown) => typeof s === 'string' && /^0[23][0-9a-fA-F]{64}$/.test(s)
  if (kind === 'P2PK' && !pubkey(body.data)) return bad('data is not a compressed public key')
  if (kind === 'HTLC' && !(typeof body.data === 'string' && /^[0-9a-fA-F]{64}$/.test(body.data))) return bad('data is not a 32-byte hash')

  const tags = new Map<string, string[]>()
  if (body.tags !== undefined) {
    if (!Array.isArray(body.tags)) return bad('tags is not a list')
    for (const tag of body.tags as unknown[]) {
      if (!Array.isArray(tag) || tag.length === 0 || !tag.every((x) => typeof x === 'string' && x !== '')) return bad('a tag is not a list of non-empty strings')
      const [key, ...values] = tag as string[]
      if (tags.has(key!)) return bad(`the ${key} tag appears twice`)
      if (values.length === 0) return bad(`the ${key} tag has no value`)
      tags.set(key!, values)
    }
  }
  const sigflag = tags.get('sigflag')?.[0]
  if (sigflag !== undefined && sigflag !== 'SIG_INPUTS' && sigflag !== 'SIG_ALL') return bad(`sigflag is ${sigflag}`)
  const keys = [...(kind === 'P2PK' ? [body.data as string] : []), ...(tags.get('pubkeys') ?? [])]
  const refund = tags.get('refund') ?? []
  for (const [name, list] of [
    ['pubkeys', keys],
    ['refund', refund],
  ] as const) {
    if (!list.every(pubkey)) return bad(`a ${name} key is not a compressed public key`)
    if (new Set(list.map((k) => k.toLowerCase())).size !== list.length) return bad(`a ${name} key is listed twice`)
  }
  for (const [name, list] of [
    ['n_sigs', keys],
    ['n_sigs_refund', refund],
  ] as const) {
    const n = tags.get(name)?.[0]
    if (n === undefined) continue
    if (!/^[1-9]\d*$/.test(n)) return bad(`${name} is not a positive whole number`)
    if (Number(n) > list.length) return bad(`${name} asks for ${n} signatures from ${list.length} ${list.length === 1 ? 'key' : 'keys'}`)
  }

  const what = kind === 'P2PK' ? 'Locked to a public key (P2PK)' : 'Locked to a hash and a key (HTLC)'
  const raw = tags.get('locktime')?.[0]
  const locktime = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : undefined
  if (locktime === undefined) return { kind, state: 'permanent', text: `${what} with no expiry: only the holder of the key${kind === 'HTLC' ? ' and the preimage' : ''} can spend it.` }
  const when = new Date(locktime * 1000).toISOString().replace('T', ' ').replace(/:\d\d\.\d+Z$/, ' UTC')
  if (now <= locktime) return { kind, state: 'active', locktime, text: `${what} until ${when}. Until then only the key’s holder can spend it.` }
  if (refund.length === 0) return { kind, state: 'expired-anyone', locktime, text: `${what} until ${when}, which has passed with no refund key set: anyone holding the token can spend it now.` }
  return { kind, state: 'expired-refund', locktime, text: `${what} until ${when}, which has passed: the sender’s refund key can take it back. Swap it soon if it’s yours to spend.` }
}

/** A proof as the wire had it: its fields under whichever names the format uses. */
type RawProof = { fields: Dict; id: unknown; v4: boolean }

function readProof(raw: RawProof, tallies: Tally): { proof: CleanProof; legacy: boolean } | { removed: Removed } {
  const f = raw.fields
  const secret = raw.v4 ? f.s : f.secret
  const amountOrWhy = readAmount(raw.v4 ? f.a : f.amount, tallies)
  const amount = typeof amountOrWhy === 'bigint' ? amountOrWhy : null
  const dead = (code: string, why: string): { removed: Removed } => ({
    removed: { code, amount, secret: typeof secret === 'string' ? secret : undefined, reason: `Can never be spent: ${why}.` },
  })

  if (typeof secret !== 'string' || secret === '') return dead('P7', 'it has no secret')
  // E11. A secret UTF-8 can't carry would be altered by encoding it, so it isn't encoded.
  if (!wellFormed(secret)) return dead('E11', 'its secret contains a broken character (a lone surrogate) that no token can carry unchanged')
  if (typeof amountOrWhy === 'string') return dead('P2', amountOrWhy)

  const id = readId(raw.id, tallies)
  if ('dead' in id) return dead('T8', id.dead)
  const c = readC(raw.v4 ? f.c : f.C, !id.legacy && isBlsKeyset(id.id), tallies)
  if ('dead' in c) return dead('P5', c.dead)

  const proof: CleanProof = { id: id.id, amount: amountOrWhy, secret, C: c.C }

  const rawDleq = raw.v4 ? f.d : f.dleq
  if (raw.v4 && rawDleq === null) tally(tallies, 'T10', 'Removed an empty DLEQ field (d: null)', 'CDK writes an absent DLEQ as null, which other decoders refuse.')
  const dleq = readDleq(rawDleq)
  if (dleq.dleq) proof.dleq = dleq.dleq
  else if (dleq.stripped)
    tally(
      tallies,
      'P3',
      'Removed an incomplete DLEQ proof',
      'NUT-12 requires e, s and r; without all three the proof of the mint’s signature can’t be checked, and cashu-ts refuses to encode it. These proofs can no longer be verified offline: only the mint can say they’re real.',
    )

  // T10. CDK wrote the witness under "witness" in V4 until late 2026; other wallets looked for
  // "w", didn't find it, and dropped it.
  let rawWitness = raw.v4 ? f.w : f.witness
  if (raw.v4 && rawWitness === undefined && f.witness !== undefined) {
    rawWitness = f.witness
    tally(tallies, 'T10', 'Moved a witness from the "witness" key to "w"', 'An older CDK wrote the long name in V4 tokens; other wallets ignored it and lost the witness.')
  }
  const witness = readWitness(rawWitness, tallies)
  if (witness) proof.witness = witness

  // P9, T10. The NUT-28 ephemeral key: 33 bytes in V4, which an older CDK wrote as hex text.
  const rawE = raw.v4 ? f.pe : f.p2pk_e
  if (rawE !== undefined && rawE !== null && rawE !== '') {
    const e = readHex(rawE)
    if (e && /^0[23][0-9a-f]{64}$/.test(e.hex)) {
      proof.p2pk_e = e.hex
      if (raw.v4 && e.text) tally(tallies, 'T10', 'Rewrote a p2pk_e key from hex text to bytes', 'An older CDK wrote it as text; cashu-ts rejects the whole token for it.')
    } else tally(tallies, 'P9', 'Removed a malformed p2pk_e key', 'It was not a 33-byte compressed key. If the proof is blinded to a key (NUT-28), it can’t be unblinded without the real one.')
  }

  const lock = readLock(secret)
  if (lock) proof.lock = lock
  return { proof, legacy: id.legacy }
}

/** P1. One copy of each proof. Exact copies are removed and counted; copies that share a secret
 *  but differ in anything else can't both be real, and which is can't be told offline, so all
 *  of them are set aside. */
function dedupe(proofs: CleanProof[], removed: Removed[]): CleanProof[] {
  const bySecret = new Map<string, CleanProof[]>()
  for (const p of proofs) {
    const list = bySecret.get(p.secret)
    if (list) list.push(p)
    else bySecret.set(p.secret, [p])
  }
  const same = (a: CleanProof, b: CleanProof) => shortKeysetId(a.id) === shortKeysetId(b.id) && a.amount === b.amount && a.C === b.C
  const kept: CleanProof[] = []
  const seen = new Set<string>()
  for (const p of proofs) {
    const copies = bySecret.get(p.secret)!
    if (copies.length === 1) {
      kept.push(p)
      continue
    }
    if (copies.every((c) => same(c, copies[0]!))) {
      if (seen.has(p.secret)) removed.push({ code: 'P1', amount: p.amount, secret: p.secret, reason: 'An exact copy of another proof in the token. One copy is kept; a mint refuses a token that spends the same proof twice.' })
      else kept.push(p)
      seen.add(p.secret)
      continue
    }
    removed.push({
      code: 'P1',
      amount: p.amount,
      secret: p.secret,
      reason: 'Shares its secret with another proof that has a different amount, keyset or signature. At most one of them is real, and only the mint’s keys can say which, so neither is in the clean token.',
    })
  }
  return kept
}

// ---- tokens: mint, unit, memo and the proofs together (T1–T11) ----

/** T7. Text that's safe to show: no control, bidi or zero-width characters. */
export function displayText(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').replace(/[\u0000-\u001f\u007f-\u009f\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
}

type Entry = { mint: unknown; proofs: RawProof[] }

function sum(proofs: { amount: bigint | null }[]): bigint {
  return proofs.reduce((n, p) => n + (p.amount ?? 0n), 0n)
}

/** Encodes and checks a token: cashu-ts must read it back to exactly these proofs. */
function gate(encoded: string, token: TokenParts): string | null {
  try {
    // A short keyset id is resolved against a mint's list; here it only has to survive the trip.
    const back = getDecodedToken(encoded, [...new Set(token.proofs.map((p) => p.id))])
    if (back.proofs.length !== token.proofs.length) return 'cashu-ts read back a different number of proofs'
    // V4 groups proofs by keyset, so they're matched by secret rather than by position.
    const bySecret = new Map(back.proofs.map((p) => [p.secret, p]))
    for (const p of token.proofs) {
      const b = bySecret.get(p.secret)
      if (!b) return 'cashu-ts read back a proof with a different secret'
      const id = isHex(b.id) ? b.id.toLowerCase() : b.id
      if (b.C.toLowerCase() !== p.C || b.amount.toBigInt() !== p.amount || shortKeysetId(id) !== shortKeysetId(p.id)) return 'cashu-ts read back a proof that differs'
    }
    return null
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

/** The two encodings of a set of proofs, each offered only if it can be written and read back. */
export function encodeClean(token: TokenParts): Pick<RepairedToken, 'v4' | 'v4Blocked' | 'v3' | 'v3Blocked'> {
  if (token.proofs.length === 0) return { v4: null, v4Blocked: 'There are no proofs left to encode.', v3: null, v3Blocked: 'There are no proofs left to encode.' }
  const out: Pick<RepairedToken, 'v4' | 'v4Blocked' | 'v3' | 'v3Blocked'> = { v4: null, v3: null }

  if (!canEncodeV4(token.proofs))
    out.v4Blocked = 'These proofs are from a legacy keyset whose id isn’t hex, which a V4 token can’t carry. Swap them at the mint to get current ones.'
  else {
    const encoded = encodeTokenV4(token)
    const failed = gate(encoded, token)
    if (failed) out.v4Blocked = `cashu-ts couldn’t read the repaired token back (${failed}), so it isn’t offered.`
    else out.v4 = encoded
  }

  if (token.proofs.some((p) => p.p2pk_e)) out.v3Blocked = 'A V3 token has no place for the p2pk_e key these proofs need (NUT-28); writing one would make them unspendable.'
  else if (token.proofs.some((p) => p.id.length === 16 && isHex(p.id) && !p.id.startsWith('00')))
    out.v3Blocked = 'These proofs carry a shortened keyset id. A V3 token needs the full one, which only the mint’s keyset list gives: check with the mint first.'
  else {
    const encoded = encodeTokenV3(token)
    const failed = gate(encoded, token)
    if (failed) out.v3Blocked = `cashu-ts couldn’t read the V3 token back (${failed}), so it isn’t offered.`
    else out.v3 = encoded
  }
  return out
}

function buildToken(entry: Entry, unitRaw: unknown, memoRaw: unknown, f: Found): RepairedToken | Problem {
  const repairs = [...f.repairs]
  const notes = [...f.notes]
  const tallies: Tally = new Map()

  // T1, T2. The mint's address in its canonical spelling. The path's case is part of it.
  if (typeof entry.mint !== 'string' || !entry.mint.trim())
    return { code: 'T9', title: 'These proofs don’t say which mint they’re from', detail: 'A token names its mint, and nothing in the proofs gives it away. Add the mint’s URL to the JSON as "mint" and paste it again.' }
  const written = entry.mint
  let mint = written
  let mintValid = true
  try {
    let candidate = written.trim()
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
      candidate = `https://${candidate}`
      notes.push({ level: 'warn', code: 'T2', text: `The mint’s address had no scheme, so https:// was assumed (${displayText(candidate)}). If the mint check can’t reach it, that guess was wrong.` })
    }
    mint = normalizeMintUrl(candidate)
    if (mint !== written) {
      const slash = written.replace(/\/+$/, '') === mint
      repairs.push(
        slash
          ? { code: 'T1', text: 'Removed the trailing slash from the mint URL.', detail: 'NUT-00 requires it stripped; wallets that compare mint URLs as text treat the two spellings as different mints.' }
          : { code: 'T2', text: `Normalised the mint URL to ${mint}.`, detail: `It was written ${displayText(written)}. Host case, default ports and trailing slashes don’t change which mint it is; the path was left exactly as written.` },
      )
    }
  } catch (e) {
    mintValid = false
    notes.push({ level: 'fail', code: 'T2', text: `The mint’s address can’t be normalised (${e instanceof Error ? e.message : String(e)}). It’s kept as written, and the mint can’t be asked about these proofs.` })
  }

  // T5, T6. Units are lowercase; a token with none is assumed to be in sats until a mint says.
  let unit = 'sat'
  let unitAssumed = false
  if (typeof unitRaw === 'string' && unitRaw.trim()) {
    unit = unitRaw.trim().toLowerCase()
    if (unit !== unitRaw) repairs.push({ code: 'T6', text: `Lowercased the unit to ${unit}.`, detail: 'Units are lowercase; keyset ids are derived from the lowercase form.' })
    if (!/^[a-z0-9_-]+$/.test(unit)) notes.push({ level: 'fail', code: 'T6', text: `The unit (${displayText(unit)}) has characters no unit may have. Wallets will refuse the token.` })
  } else {
    unitAssumed = true
    notes.push({ level: 'info', code: 'T5', text: 'The token names no unit, so sat is assumed, as cashu-ts does. The mint check reads the real unit from the keysets.' })
  }

  // T7. A memo is text, or absent.
  let memo: string | undefined
  if (typeof memoRaw === 'string') memo = memoRaw || undefined
  else if (typeof memoRaw === 'number' || typeof memoRaw === 'bigint' || typeof memoRaw === 'boolean') {
    memo = String(memoRaw)
    repairs.push({ code: 'T7', text: 'Rewrote a memo that wasn’t text as text.' })
  } else if (memoRaw === null) repairs.push({ code: 'T7', text: 'Removed an empty memo (null).', detail: 'CDK and nutshell write an absent memo as null; strict decoders refuse it.' })
  else if (memoRaw !== undefined) repairs.push({ code: 'T7', text: 'Removed a memo that wasn’t text.', detail: 'It was a list or a map, which a memo can’t be.' })

  const removed: Removed[] = []
  const read: CleanProof[] = []
  let legacy = 0
  for (const raw of entry.proofs) {
    const result = readProof(raw, tallies)
    if ('removed' in result) removed.push(result.removed)
    else {
      read.push(result.proof)
      if (result.legacy) legacy++
    }
  }
  for (const { repair, count } of tallies.values()) repairs.push({ ...repair, text: `${repair.text} (${plural(count)}).` })

  const proofs = dedupe(read, removed)
  const copies = removed.filter((r) => r.code === 'P1' && r.reason.startsWith('An exact copy')).length
  if (copies) repairs.push({ code: 'P1', text: `Removed ${plural(copies, 'duplicate proof')}.`, detail: 'The same proof appeared more than once. Wallets refuse such a token outright, and its face value counted the copies.' })

  // What the proofs' own secrets say about spending them.
  const locks = proofs.filter((p) => p.lock)
  const count = (state: LockState) => locks.filter((p) => p.lock!.state === state).length
  if (count('malformed')) notes.push({ level: 'fail', code: 'P7', text: `${plural(count('malformed'))} carry a malformed spending condition. A mint that enforces it will refuse them, and the secret can’t be corrected: changing it would destroy the proof.` })
  const held = count('permanent') + count('active')
  if (held) notes.push({ level: 'warn', code: 'P8', text: `${plural(held)} ${held === 1 ? 'is' : 'are'} locked to a key: worth the face amount to whoever holds that key, and nothing to anyone else.` })
  if (count('expired-refund')) notes.push({ level: 'warn', code: 'P8', text: `${plural(count('expired-refund'))} ${count('expired-refund') === 1 ? 'has' : 'have'} a lock that expired with a refund key set: the sender can take ${count('expired-refund') === 1 ? 'it' : 'them'} back. Swap soon.` })
  if (count('expired-anyone')) notes.push({ level: 'info', code: 'P8', text: `${plural(count('expired-anyone'))} ${count('expired-anyone') === 1 ? 'has' : 'have'} a lock that expired with no refund key: anyone holding the token can spend ${count('expired-anyone') === 1 ? 'it' : 'them'}.` })
  if (proofs.some((p) => p.p2pk_e)) notes.push({ level: 'info', code: 'P9', text: 'Some proofs are blinded to a key (NUT-28) and carry the p2pk_e needed to unlock them. It’s kept, and the token is only offered as V4, which has a place for it.' })
  if (legacy) notes.push({ level: 'warn', code: 'T8', text: `${plural(legacy)} ${legacy === 1 ? 'is' : 'are'} from a legacy keyset (a base64 id). They can only travel in a V3 token, and are worth nothing if the mint has retired that keyset.` })
  if (proofs.some((p) => isHex(p.id) && isBlsKeyset(p.id))) notes.push({ level: 'info', code: 'T8', text: 'Some proofs are from a BLS keyset (id 02…). cashu-ts 5 reads those; coco and older wallets don’t.' })

  const parts: TokenParts = { mint, unit, memo, proofs }
  return { format: f.format, mint, mintValid, unit, unitAssumed, memo, proofs, amount: sum(proofs), removed, repairs, notes, ...encodeClean(parts) }
}

/** Turns a decoded structure into tokens: one per mint. */
function toTokens(f: Found): { tokens: RepairedToken[]; problems: Problem[] } {
  const tokens: RepairedToken[] = []
  const problems: Problem[] = []
  const add = (entry: Entry, unit: unknown, memo: unknown, found: Found = f) => {
    if (entry.proofs.length === 0) {
      problems.push({ code: 'T9', title: 'This token has no proofs', detail: 'It decodes, but there is nothing in it to spend.' })
      return
    }
    const built = buildToken(entry, unit, memo, found)
    if ('title' in built) problems.push(built)
    else tokens.push(built)
  }
  const shape: Problem = { code: 'T9', title: 'This isn’t shaped like a token', detail: 'It decodes, but it has no mint and proofs where a token keeps them.' }

  if (f.version === 'B') {
    const v = f.value
    if (!looksLikeV4(v) || !Array.isArray(v.t)) return { tokens, problems: [shape] }
    const proofs: RawProof[] = []
    for (const group of v.t as unknown[]) {
      if (!isDict(group) || !Array.isArray(group.p)) return { tokens, problems: [shape] }
      for (const p of group.p as unknown[]) if (isDict(p)) proofs.push({ fields: p, id: group.i, v4: true })
    }
    add({ mint: v.m, proofs }, v.u, v.d)
    return { tokens, problems }
  }

  // V3 and bare JSON (T9): {token:[{mint,proofs}]}, {mint,proofs}, {proofs}, [proofs].
  const v = f.value
  const proofsOf = (list: unknown): RawProof[] => (Array.isArray(list) ? list.filter(isDict).map((p) => ({ fields: p, id: p.id, v4: false })) : [])
  if (Array.isArray(v)) {
    add({ mint: undefined, proofs: proofsOf(v) }, undefined, undefined)
    return { tokens, problems }
  }
  if (!isDict(v)) return { tokens, problems: [shape] }
  if (!Array.isArray(v.token)) {
    if (!Array.isArray(v.proofs)) return { tokens, problems: [shape] }
    add({ mint: v.mint, proofs: proofsOf(v.proofs) }, v.unit, v.memo)
    return { tokens, problems }
  }

  // T3, T4. A V3 token may list several mints, or one mint several times. Entries are gathered
  // by mint; then each mint gets a token of its own, since nothing newer than V3 holds two.
  const entries = (v.token as unknown[]).filter(isDict)
  if (entries.length === 0) return { tokens, problems: [{ code: 'T9', title: 'This token has no proofs', detail: 'Its list of mints is empty.' }] }
  const key = (mint: unknown) => {
    if (typeof mint !== 'string') return ''
    try {
      return normalizeMintUrl(mint)
    } catch {
      return mint
    }
  }
  const byMint = new Map<string, Entry>()
  for (const e of entries) {
    const k = key(e.mint)
    const existing = byMint.get(k)
    if (existing) existing.proofs.push(...proofsOf(e.proofs))
    else byMint.set(k, { mint: e.mint, proofs: proofsOf(e.proofs) })
  }
  const extra: Repair[] = []
  if (entries.length > byMint.size) extra.push({ code: 'T4', text: `Merged ${entries.length - byMint.size + 1} entries for the same mint into one.`, detail: 'The token listed one mint more than once.' })
  if (byMint.size > 1)
    extra.push({
      code: 'T3',
      text: `Split a token for ${byMint.size} mints into ${byMint.size} tokens, one per mint.`,
      detail: 'cashu-ts refuses a multi-mint token and a V4 token can only name one mint, so each mint’s proofs get a token of their own.',
    })
  for (const entry of byMint.values()) add(entry, v.unit, v.memo, { ...f, repairs: [...f.repairs, ...extra] })
  return { tokens, problems }
}

// ---- the whole run ----

/** Reads whatever was pasted and returns every token in it, repaired, with a full account. */
export function repairToken(input: string): RepairOutcome {
  const base: Repair[] = []
  const problems: Problem[] = []

  // T9. Bare JSON (proofs pasted as they sit in a wallet's storage, or a NUT-18 payload) is read
  // exactly as written, before any of the text clean-up below: that clean-up is for the wrapper
  // around base64, and here the secrets themselves are in the text.
  const bare = input.trim()
  if (/^[[{]/.test(bare)) {
    try {
      const value = parseJsonStrict(bare)
      const f: Found = {
        version: 'A',
        raw: bare,
        value,
        format: 'JSON',
        repairs: [{ code: 'T9', text: 'Read the token from bare JSON and encoded it.', detail: 'The proofs were pasted as JSON rather than as a token.' }],
        notes: [],
      }
      return { ...toTokens(f), requests: [] }
    } catch (e) {
      if (e instanceof CodecError && /"(proofs|token|secret)"/.test(bare)) return { tokens: [], problems: [describe(e, 'A')], requests: [] }
    }
  }

  // E3 first, so a hidden token is text before anything else looks at it.
  const peanut = peanutDecode(input)
  const hidden = /cashu[ab]/i.test(peanut.hidden)
  let text = input
  if (hidden) {
    text = `${peanut.hidden}\n${peanut.rest}`
    base.push({
      code: 'E3',
      text: `Decoded a token hidden in an emoji (${peanut.selectors.toLocaleString('en')} invisible characters).`,
      detail: 'cashu.me can hide a token in the variation selectors after a 🥜. No other wallet reads that form.',
    })
  } else if (peanut.selectors > 0) text = peanut.rest

  // E2.
  const decoded = urlDecode(text)
  if (decoded !== text) base.push({ code: 'E2', text: 'Decoded percent-encoding (%3D and the like).', detail: 'The token had been through a URL.' })

  // E4. Characters that are never part of a token and never visible: zero-width spaces, soft
  // hyphens, direction marks. Outside the token they're harmless; inside they break base64.
  const visible = decoded.replace(INVISIBLE, '')
  const cleaned = visible !== decoded

  let { found, problems: bad } = findTokens(visible, base)
  if (found.length === 0 && bad.length === 0) ({ found, problems: bad } = findHeaderless(visible, base))
  problems.push(...bad)

  const tokens: RepairedToken[] = []
  for (const f of found) {
    const said: Repair[] = []
    // Said only when it mattered to this token: one of them sat inside it.
    if (cleaned && !decoded.includes(f.raw))
      said.push({ code: 'E4', text: 'Removed invisible characters (zero-width spaces, soft hyphens or direction marks).', detail: 'They can’t be seen, and a single one inside a token stops it decoding.' })
    if (!hidden && visible.trim() !== f.raw)
      said.push({ code: 'E2', text: 'Lifted the token out of the text around it.', detail: 'Only the token itself is in the clean copy.' })
    f.repairs.splice(base.length, 0, ...said)
    const out = toTokens(f)
    tokens.push(...out.tokens)
    problems.push(...out.problems)
  }

  // A 🥜 with nothing behind it: the selectors were stripped on the way.
  if (tokens.length === 0 && problems.length === 0 && input.includes('🥜') && !hidden)
    problems.push({
      code: 'E3',
      title: 'This 🥜 is empty',
      detail: 'A peanut carries its token in invisible characters after the emoji, and whatever app this passed through removed them. The token isn’t in what’s left: ask for it again as text.',
    })

  const requests = [...visible.matchAll(/creqb1[a-z0-9]+|creqA[A-Za-z0-9+/=_-]+/gi)].map((m) => m[0])
  return { tokens, problems, requests }
}
