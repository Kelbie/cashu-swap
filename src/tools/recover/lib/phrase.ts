import { DEFAULT_PHRASE_LENGTH, PHRASE_LENGTHS, isSeedWord, phraseLengthFor, startsSeedWord, validateMnemonic } from './derivation'

/** A seed phrase as it's entered: one entry per slot, empty where nothing is typed yet. */
export const emptyPhrase = (): string[] => Array<string>(DEFAULT_PHRASE_LENGTH).fill('')

export interface PhraseCheck {
  level: 'pass' | 'warn' | 'fail' | 'info'
  message: string
  /** The phrase to derive from, once it's a valid one. */
  mnemonic: string | null
  /** The slot to send someone to when they try to scan with this. */
  problemAt: number
  entered: number
}

const list = new Intl.ListFormat('en-GB', { type: 'conjunction' })

/** What's entered so far, read the way a person would be told about it. `editing` is the slot
 *  being typed in: a word in progress there isn't wrong until it can't become a seed word. */
export function checkPhrase(words: string[], editing: number | null = null): PhraseCheck {
  const entered = words.filter(Boolean).length
  const base = { mnemonic: null, entered }

  if (entered === 0) {
    return { ...base, level: 'info', message: 'Type the words in order, or paste the whole phrase into any box.', problemAt: 0 }
  }

  const unknown = words.flatMap((word, i) => (word && !isSeedWord(word) && !(i === editing && startsSeedWord(word)) ? [i] : []))
  if (unknown.length) {
    const places = list.format(unknown.map((i) => String(i + 1)))
    return {
      ...base,
      level: 'fail',
      message: `${unknown.length === 1 ? 'Word' : 'Words'} ${places} ${unknown.length === 1 ? 'isn’t a seed word' : 'aren’t seed words'}. Check the spelling.`,
      problemAt: unknown[0],
    }
  }

  const last = words.findLastIndex(Boolean)
  const gap = words.findIndex((word, i) => !word && i < last)
  if (gap !== -1) return { ...base, level: 'warn', message: `Word ${gap + 1} is missing.`, problemAt: gap }

  if (!PHRASE_LENGTHS.includes(entered)) {
    const needed = phraseLengthFor(entered) - entered
    return { ...base, level: 'info', message: `${needed} more ${needed === 1 ? 'word' : 'words'} to go.`, problemAt: entered }
  }

  const mnemonic = words.filter(Boolean).join(' ')
  // A word still being typed may be a seed word's beginning without being one yet.
  const unfinished = words.findIndex((word) => word && !isSeedWord(word))
  if (unfinished !== -1) return { ...base, level: 'info', message: `Finish word ${unfinished + 1}.`, problemAt: unfinished }
  if (!validateMnemonic(mnemonic)) {
    return {
      ...base,
      level: 'fail',
      message: 'These are seed words, but together they aren’t a valid phrase. Check their order, and that none was swapped for a similar word.',
      problemAt: 0,
    }
  }
  return { ...base, level: 'pass', message: `Valid ${entered}-word seed phrase.`, mnemonic, problemAt: -1 }
}
