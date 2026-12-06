import { entropyToMnemonic, mnemonicToSeedSync, validateMnemonic } from '@scure/bip39'
import { randomBytes } from '@noble/hashes/utils.js'
import { assertEntropy, assertSecureRandom } from './entropy'
import { wordlist } from '@scure/bip39/wordlists/english.js'
import { initializeCoco, type Manager } from '@cashu/coco-core'
import { IndexedDbRepositories } from '@cashu/coco-indexeddb'

/**
 * The recovery phrase lives in localStorage; every coin the wallet ever holds
 * is derived from it (NUT-13), so the phrase plus the provider list is enough
 * to restore funds from the providers if browser storage is lost.
 */
const PHRASE_KEY = 'cashew-flip.phrase'
const DB_NAME = 'cashew-flip'

export function getPhrase(): string | null {
  return localStorage.getItem(PHRASE_KEY)
}

export function ensurePhrase(): string {
  const existing = getPhrase()
  if (existing) return existing
  // BIP-39: 128 bits of CSPRNG entropy → 12 words. Never derive from user input or Math.random.
  assertSecureRandom()
  const entropy = randomBytes(16)
  assertEntropy(entropy)
  const phrase = entropyToMnemonic(entropy, wordlist)
  entropy.fill(0)
  if (!validateMnemonic(phrase, wordlist)) throw new Error('Generated recovery phrase failed validation')
  localStorage.setItem(PHRASE_KEY, phrase)
  return phrase
}

export function isValidPhrase(phrase: string): boolean {
  return validateMnemonic(normalizePhrase(phrase), wordlist)
}

export function normalizePhrase(phrase: string): string {
  return phrase.trim().toLowerCase().split(/\s+/).join(' ')
}

let managerPromise: Promise<Manager> | null = null

export function getManager(): Promise<Manager> {
  if (!managerPromise) {
    const seed = mnemonicToSeedSync(ensurePhrase())
    managerPromise = initializeCoco({
      repo: new IndexedDbRepositories({ name: DB_NAME }),
      seedGetter: async () => seed,
    }).catch((err) => {
      managerPromise = null
      throw err
    })
  }
  return managerPromise
}

/** Replace the wallet with one derived from `phrase`. Wipes local wallet data; the caller restores from providers afterwards. */
export async function replacePhrase(phrase: string): Promise<void> {
  if (managerPromise) {
    const manager = await managerPromise.catch(() => null)
    await manager?.dispose()
    managerPromise = null
  }
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME)
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
    req.onblocked = () => resolve()
  })
  localStorage.setItem(PHRASE_KEY, normalizePhrase(phrase))
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false
  } catch {
    return false
  }
}
