import * as bip39 from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'

/** The phrase lengths BIP-39 allows. */
export const PHRASE_LENGTHS = [12, 15, 18, 21, 24]
export const DEFAULT_PHRASE_LENGTH = 12

const words = new Set(wordlist)

export function validateMnemonic(mnemonic: string): boolean {
  return bip39.validateMnemonic(mnemonic.trim(), wordlist)
}

export function isSeedWord(word: string): boolean {
  return words.has(word)
}

/** Whether some BIP-39 word starts this way, so a word still being typed isn't called wrong. */
export function startsSeedWord(prefix: string): boolean {
  return wordlist.some((w) => w.startsWith(prefix))
}

/** The words in pasted or typed text. BIP-39's English words are a to z only, so numbering,
 *  commas and line breaks from a backup sheet all count as gaps between words. */
export function parsePhrase(text: string): string[] {
  return text.toLowerCase().split(/[^a-z]+/).filter(Boolean)
}

/** The shortest BIP-39 phrase length that holds this many words. */
export function phraseLengthFor(count: number): number {
  return PHRASE_LENGTHS.find((n) => n >= count) ?? PHRASE_LENGTHS[PHRASE_LENGTHS.length - 1]
}
