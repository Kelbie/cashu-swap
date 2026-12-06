// Reading and writing Cashu tokens at the byte level, without a wallet library in the way.
//
// Reading is tolerant: tokens that other wallets wrote slightly wrong (indefinite-length CBOR,
// tags, floats for whole numbers) still decode, and what was unusual is noted so it can be
// reported. Reading is also strict where being lenient would be dangerous: a duplicate map key
// is refused rather than resolved, since two `mint` keys can be a phishing attempt, and every
// map is built without a prototype so a key named `__proto__` is only ever data.
//
// Writing is canonical: definite lengths, shortest integers, no tags, base64url without padding.
// A proof's `secret` is written exactly as it was read, code unit for code unit.

export class CodecError extends Error {
  /** `truncated`: the data ends early. `duplicate-key`: a map names a key twice. */
  kind: 'truncated' | 'duplicate-key' | 'malformed'
  constructor(kind: CodecError['kind'], message: string) {
    super(message)
    this.name = 'CodecError'
    this.kind = kind
  }
}

/** A map from the wire: no prototype, so `__proto__` and `constructor` are ordinary keys. */
export type Dict = Record<string, unknown>
export const dict = (): Dict => Object.create(null) as Dict
export const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array)

// ---- hex ----

export const isHex = (s: string) => s.length % 2 === 0 && /^[0-9a-fA-F]*$/.test(s)

export function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (const b of bytes) out += b.toString(16).padStart(2, '0')
  return out
}

export function hexToBytes(hex: string): Uint8Array {
  if (!isHex(hex)) throw new CodecError('malformed', 'Not a hex string')
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

// ---- base64url ----

/** Decodes base64url (or standard base64, or a mix), padded or not. Throws on anything else. */
export function base64UrlToBytes(text: string): Uint8Array {
  const body = text.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/')
  if (!/^[A-Za-z0-9+/]*$/.test(body)) throw new CodecError('malformed', 'Not base64: it has characters outside the alphabet')
  // One character past a multiple of four can't encode a byte: the data was cut.
  if (body.length % 4 === 1) throw new CodecError('truncated', 'The base64 data ends mid-character: the token was cut short')
  const binary = atob(body + '='.repeat((4 - (body.length % 4)) % 4))
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

/** Encodes as base64url without padding, as NUT-00 writes tokens. */
export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// ---- CBOR ----

export type CborQuirk = 'indefinite-length' | 'tag' | 'float' | 'non-text-key'

export type CborResult = {
  value: unknown
  /** Bytes left over after the first complete item. */
  trailing: number
  /** Encodings a strict decoder (cashu-ts) refuses, which re-encoding removes. */
  quirks: Set<CborQuirk>
}

const MAX_DEPTH = 64

/** Decodes the first CBOR item in `bytes`. Maps become prototype-less objects keyed by text;
 *  byte strings stay `Uint8Array`; integers are numbers while they're safe and bigints beyond. */
export function decodeCbor(bytes: Uint8Array): CborResult {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const quirks = new Set<CborQuirk>()
  // ignoreBOM: a text string that begins with U+FEFF keeps it. It may be a proof's secret.
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  let at = 0

  const need = (n: number) => {
    if (at + n > bytes.length) throw new CodecError('truncated', 'Unexpected end of data: the token was cut short')
  }
  const byte = () => {
    need(1)
    return bytes[at++]!
  }
  const argument = (info: number): number | bigint => {
    if (info < 24) return info
    if (info === 24) return byte()
    if (info === 25) {
      need(2)
      at += 2
      return view.getUint16(at - 2)
    }
    if (info === 26) {
      need(4)
      at += 4
      return view.getUint32(at - 4)
    }
    if (info === 27) {
      need(8)
      at += 8
      const n = view.getBigUint64(at - 8)
      return n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n
    }
    throw new CodecError('malformed', `CBOR: reserved length encoding ${info}`)
  }
  const length = (info: number) => {
    const n = argument(info)
    if (typeof n === 'bigint') throw new CodecError('malformed', 'CBOR: a length too large to be real')
    return n
  }
  const chunk = (n: number) => {
    need(n)
    at += n
    return bytes.subarray(at - n, at)
  }
  const utf8 = (raw: Uint8Array) => {
    try {
      return text.decode(raw)
    } catch {
      throw new CodecError('malformed', 'CBOR: a text string is not valid UTF-8')
    }
  }
  const isBreak = () => {
    need(1)
    if (bytes[at] !== 0xff) return false
    at++
    return true
  }

  const item = (depth: number): unknown => {
    if (depth > MAX_DEPTH) throw new CodecError('malformed', 'CBOR: nested too deeply')
    const head = byte()
    const major = head >> 5
    const info = head & 31

    switch (major) {
      case 0:
        return argument(info)
      case 1: {
        const n = argument(info)
        return typeof n === 'bigint' ? -1n - n : -1 - n
      }
      case 2:
      case 3: {
        if (info === 31) {
          // Indefinite length: definite chunks of the same type until a break.
          quirks.add('indefinite-length')
          const parts: Uint8Array[] = []
          while (!isBreak()) {
            const h = byte()
            if (h >> 5 !== major || (h & 31) === 31) throw new CodecError('malformed', 'CBOR: a malformed indefinite-length string')
            parts.push(chunk(length(h & 31)))
          }
          const joined = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
          let offset = 0
          for (const p of parts) {
            joined.set(p, offset)
            offset += p.length
          }
          return major === 2 ? joined : utf8(joined)
        }
        const raw = chunk(length(info))
        return major === 2 ? raw.slice() : utf8(raw)
      }
      case 4: {
        const out: unknown[] = []
        if (info === 31) {
          quirks.add('indefinite-length')
          while (!isBreak()) out.push(item(depth + 1))
          return out
        }
        const n = length(info)
        // Every item takes at least a byte, so a count beyond what's left is a cut token.
        if (n > bytes.length - at) throw new CodecError('truncated', 'Unexpected end of data: the token was cut short')
        for (let i = 0; i < n; i++) out.push(item(depth + 1))
        return out
      }
      case 5: {
        const out = dict()
        const put = () => {
          const key = item(depth + 1)
          if (typeof key !== 'string') quirks.add('non-text-key')
          const name = typeof key === 'string' ? key : String(key)
          if (name in out) throw new CodecError('duplicate-key', `The key "${name}" appears twice in one map`)
          out[name] = item(depth + 1)
        }
        if (info === 31) {
          quirks.add('indefinite-length')
          while (!isBreak()) put()
          return out
        }
        const n = length(info)
        if (n * 2 > bytes.length - at) throw new CodecError('truncated', 'Unexpected end of data: the token was cut short')
        for (let i = 0; i < n; i++) put()
        return out
      }
      case 6: {
        // A tag wraps one item; tokens define none, so the item is taken as it is.
        argument(info)
        quirks.add('tag')
        return item(depth + 1)
      }
      default: {
        if (info === 20) return false
        if (info === 21) return true
        if (info === 22) return null
        if (info === 23) return undefined
        if (info === 25) {
          need(2)
          at += 2
          quirks.add('float')
          const half = view.getUint16(at - 2)
          const exp = (half >> 10) & 0x1f
          const frac = half & 0x3ff
          const magnitude = exp === 0 ? frac * 2 ** -24 : exp === 31 ? (frac ? Number.NaN : Number.POSITIVE_INFINITY) : (frac + 1024) * 2 ** (exp - 25)
          return half & 0x8000 ? -magnitude : magnitude
        }
        if (info === 26) {
          need(4)
          at += 4
          quirks.add('float')
          return view.getFloat32(at - 4)
        }
        if (info === 27) {
          need(8)
          at += 8
          quirks.add('float')
          return view.getFloat64(at - 8)
        }
        throw new CodecError('malformed', `CBOR: unsupported simple value ${info}`)
      }
    }
  }

  const value = item(0)
  return { value, trailing: bytes.length - at, quirks }
}

export type CborValue = number | bigint | string | boolean | Uint8Array | CborValue[] | { [key: string]: CborValue | undefined }

/** Encodes canonically: definite lengths, shortest integers. Map keys keep their given order;
 *  entries whose value is `undefined` are left out. */
export function encodeCbor(value: CborValue): Uint8Array {
  const out: number[] = []
  const head = (major: number, n: number | bigint) => {
    const big = BigInt(n)
    if (big < 0n || big > 0xffff_ffff_ffff_ffffn) throw new CodecError('malformed', 'CBOR: an integer out of range')
    const m = major << 5
    if (big < 24n) out.push(m | Number(big))
    else if (big <= 0xffn) out.push(m | 24, Number(big))
    else if (big <= 0xffffn) out.push(m | 25, Number(big >> 8n), Number(big & 0xffn))
    else if (big <= 0xffff_ffffn) {
      out.push(m | 26)
      for (let shift = 24n; shift >= 0n; shift -= 8n) out.push(Number((big >> shift) & 0xffn))
    } else {
      out.push(m | 27)
      for (let shift = 56n; shift >= 0n; shift -= 8n) out.push(Number((big >> shift) & 0xffn))
    }
  }
  const push = (bytes: Uint8Array) => {
    for (const b of bytes) out.push(b)
  }
  const write = (v: CborValue) => {
    if (typeof v === 'number' || typeof v === 'bigint') {
      if (typeof v === 'number' && !Number.isSafeInteger(v)) throw new CodecError('malformed', 'CBOR: not a whole number')
      head(0, v)
    } else if (typeof v === 'boolean') {
      out.push(v ? 0xf5 : 0xf4)
    } else if (typeof v === 'string') {
      const bytes = new TextEncoder().encode(v)
      head(3, bytes.length)
      push(bytes)
    } else if (v instanceof Uint8Array) {
      head(2, v.length)
      push(v)
    } else if (Array.isArray(v)) {
      head(4, v.length)
      v.forEach(write)
    } else {
      const entries = Object.entries(v).filter((e): e is [string, CborValue] => e[1] !== undefined)
      head(5, entries.length)
      for (const [k, x] of entries) {
        write(k)
        write(x)
      }
    }
  }
  write(value)
  return Uint8Array.from(out)
}

// ---- strict JSON ----

/** Parses JSON the way a token decoder must: integers beyond 2^53 become bigints rather than
 *  losing precision, a key that appears twice in one object is refused, and objects have no
 *  prototype. A leading byte-order mark is allowed. */
export function parseJsonStrict(source: string): unknown {
  let at = source.charCodeAt(0) === 0xfeff ? 1 : 0
  const fail = (what: string): never => {
    if (at >= source.length) throw new CodecError('truncated', 'Unexpected end of JSON: the token was cut short')
    throw new CodecError('malformed', `JSON: ${what} at position ${at}`)
  }
  const space = () => {
    while (at < source.length && ' \t\n\r'.includes(source[at]!)) at++
  }
  const string = (): string => {
    at++ // opening quote
    let out = ''
    for (;;) {
      if (at >= source.length) fail('unterminated string')
      const c = source[at++]!
      if (c === '"') return out
      if (c === '\\') {
        const e = source[at++]
        if (e === undefined) fail('unterminated string')
        if (e === 'u') {
          const code = source.slice(at, at + 4)
          if (!/^[0-9a-fA-F]{4}$/.test(code)) fail('bad \\u escape')
          out += String.fromCharCode(Number.parseInt(code, 16))
          at += 4
        } else {
          const plain = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }[e as string]
          if (plain === undefined) fail('bad escape')
          out += plain
        }
      } else if (c.charCodeAt(0) < 0x20) fail('control character in string')
      else out += c
    }
  }
  const number = (): number | bigint => {
    const m = /^-?(?:0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(source.slice(at, at + 400))
    if (!m) return fail('bad number')
    at += m[0].length
    if (m[1] === undefined && m[2] === undefined) {
      const n = Number(m[0])
      return Number.isSafeInteger(n) ? n : BigInt(m[0])
    }
    return Number(m[0])
  }
  const value = (depth: number): unknown => {
    if (depth > MAX_DEPTH) fail('nested too deeply')
    space()
    const c = source[at]
    if (c === undefined) fail('unexpected end')
    if (c === '{') {
      at++
      const out = dict()
      space()
      if (source[at] === '}') {
        at++
        return out
      }
      for (;;) {
        space()
        if (source[at] !== '"') fail('expected a key')
        const key = string()
        if (key in out) throw new CodecError('duplicate-key', `The key "${key}" appears twice in one object`)
        space()
        if (source[at++] !== ':') {
          at--
          fail('expected ":"')
        }
        out[key] = value(depth + 1)
        space()
        const next = source[at++]
        if (next === '}') return out
        if (next !== ',') {
          at--
          fail('expected "," or "}"')
        }
      }
    }
    if (c === '[') {
      at++
      const out: unknown[] = []
      space()
      if (source[at] === ']') {
        at++
        return out
      }
      for (;;) {
        out.push(value(depth + 1))
        space()
        const next = source[at++]
        if (next === ']') return out
        if (next !== ',') {
          at--
          fail('expected "," or "]"')
        }
      }
    }
    if (c === '"') return string()
    for (const [word, v] of [
      ['true', true],
      ['false', false],
      ['null', null],
    ] as const) {
      if (source.startsWith(word, at)) {
        at += word.length
        return v
      }
    }
    return number()
  }
  const out = value(0)
  space()
  if (at < source.length) fail('unexpected text after the value')
  return out
}

// ---- tokens ----

/** A proof as a token carries it. `amount` is exact at any size; `C`, `id`, the DLEQ and
 *  `p2pk_e` are lowercase hex (a legacy keyset `id` is base64 text). `secret` is the secret. */
export type TokenProof = {
  id: string
  amount: bigint
  secret: string
  C: string
  dleq?: { e: string; s: string; r: string }
  witness?: string
  p2pk_e?: string
}

export type TokenParts = {
  mint: string
  unit: string
  memo?: string
  proofs: TokenProof[]
}

/** Whether every keyset id is hex, which a V4 token needs: it stores ids as bytes. */
export const canEncodeV4 = (proofs: Pick<TokenProof, 'id'>[]) => proofs.every((p) => isHex(p.id) && p.id.length > 0)

/** The keyset id as a V4 token writes it: a 33-byte (version 01 and later) id is shortened to
 *  its first 8 bytes, per NUT-00; an 8-byte id is written whole. */
export const shortKeysetId = (id: string) => (id.length === 66 ? id.slice(0, 16) : id)

/** Proofs grouped by a key, each group in the order its first proof appeared. */
function groupBy<T>(items: T[], key: (item: T) => string): [string, T[]][] {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const k = key(item)
    const list = groups.get(k)
    if (list) list.push(item)
    else groups.set(k, [item])
  }
  return [...groups]
}

/** The V4 token's CBOR map. */
function v4Template(token: TokenParts) {
  if (!canEncodeV4(token.proofs)) throw new CodecError('malformed', 'A V4 token can’t carry a legacy (non-hex) keyset id')
  return {
    m: token.mint,
    u: token.unit,
    d: token.memo || undefined,
    t: groupBy(token.proofs, (p) => shortKeysetId(p.id)).map(([id, proofs]) => ({
      i: hexToBytes(id),
      p: proofs.map((p) => ({
        a: p.amount,
        s: p.secret,
        c: hexToBytes(p.C),
        d: p.dleq && { e: hexToBytes(p.dleq.e), s: hexToBytes(p.dleq.s), r: hexToBytes(p.dleq.r) },
        w: p.witness || undefined,
        pe: p.p2pk_e ? hexToBytes(p.p2pk_e) : undefined,
      })),
    })),
  }
}

/** A V4 token: `cashuB` and base64url CBOR, with no URI scheme and no padding. */
export function encodeTokenV4(token: TokenParts): string {
  return `cashuB${bytesToBase64Url(encodeCbor(v4Template(token)))}`
}

/** The same token as raw bytes (`crawB`), for NFC and the like. */
export function encodeTokenRaw(token: TokenParts): Uint8Array {
  const body = encodeCbor(v4Template(token))
  const out = new Uint8Array(5 + body.length)
  out.set(new TextEncoder().encode('crawB'))
  out.set(body, 5)
  return out
}

/** A V3 token: `cashuA` and base64url JSON. Amounts are written as plain integers at any size.
 *  V3 has no place for `p2pk_e`, so a token that carries one must not be written this way. */
export function encodeTokenV3(token: TokenParts): string {
  if (token.proofs.some((p) => p.p2pk_e)) throw new CodecError('malformed', 'A V3 token can’t carry p2pk_e: it would be lost, and the proof with it')
  const q = JSON.stringify
  const proof = (p: TokenProof) =>
    `{"id":${q(p.id)},"amount":${p.amount.toString()},"secret":${q(p.secret)},"C":${q(p.C)}` +
    (p.dleq ? `,"dleq":{"e":${q(p.dleq.e)},"s":${q(p.dleq.s)},"r":${q(p.dleq.r)}}` : '') +
    (p.witness ? `,"witness":${q(p.witness)}` : '') +
    '}'
  const json =
    `{"token":[{"mint":${q(token.mint)},"proofs":[${token.proofs.map(proof).join(',')}]}],"unit":${q(token.unit)}` + (token.memo ? `,"memo":${q(token.memo)}` : '') + '}'
  return `cashuA${bytesToBase64Url(new TextEncoder().encode(json))}`
}
