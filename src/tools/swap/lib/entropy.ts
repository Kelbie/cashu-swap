/**
 * Guards around the only randomness that matters for funds: the recovery
 * phrase. Every coin secret, blinding factor and NUT-20 key is derived from
 * it deterministically (NUT-13), so a weak phrase means weak everything.
 *
 * Generation itself is @scure/bip39 → @noble/hashes `randomBytes`, which reads
 * `crypto.getRandomValues` (the platform CSPRNG, seeded from the OS) and throws
 * instead of falling back. These checks refuse to create a phrase when that
 * source looks missing, replaced, or broken — the failure mode behind
 * Randstorm, where browser wallets silently used Math.random-grade entropy.
 */

export class InsecureRandomError extends Error {
  constructor(reason: string) {
    super(`This browser can't generate a safe recovery phrase: ${reason}`)
    this.name = 'InsecureRandomError'
  }
}

function isNative(fn: unknown): boolean {
  return typeof fn === 'function' && /\{\s*\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(fn))
}

/** Throws unless a native, working CSPRNG is available in a secure context. */
export function assertSecureRandom(): void {
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    throw new InsecureRandomError('the page is not served over HTTPS')
  }
  const cr = globalThis.crypto
  if (!cr || typeof cr.getRandomValues !== 'function') {
    throw new InsecureRandomError('Web Crypto is unavailable')
  }
  // A polyfill or extension that swaps getRandomValues is how weak entropy sneaks in.
  if (!isNative(cr.getRandomValues) || !isNative(Crypto.prototype.getRandomValues) || cr.getRandomValues !== Crypto.prototype.getRandomValues) {
    throw new InsecureRandomError('crypto.getRandomValues has been replaced')
  }

  // Health test: catches a stuck or constant generator, not a subtle bias.
  const a = new Uint8Array(64)
  const b = new Uint8Array(64)
  cr.getRandomValues(a)
  cr.getRandomValues(b)
  const distinct = new Set(a).size
  const same = a.every((v, i) => v === b[i])
  if (same || distinct < 16) {
    throw new InsecureRandomError('the random number generator failed a self-test')
  }
}

/** Rejects entropy that is obviously degenerate (e.g. all zeros, or one repeated byte). */
export function assertEntropy(bytes: Uint8Array): void {
  // 16 uniform random bytes have fewer than 8 distinct values with probability < 1e-9.
  if (bytes.length < 16 || new Set(bytes).size < 8) {
    throw new InsecureRandomError('the generated entropy failed a sanity check')
  }
}
