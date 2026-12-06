import { useId, useState, type ClipboardEvent, type KeyboardEvent } from 'react'
import { DEFAULT_PHRASE_LENGTH, PHRASE_LENGTHS, isSeedWord, parsePhrase, phraseLengthFor, startsSeedWord } from '../lib/derivation'
import { checkPhrase, emptyPhrase } from '../lib/phrase'
import { Eye, EyeOff, StatusMark } from './icons'
import { card, cn, quietButton } from './ui'

interface Props {
  /** One entry per slot, empty where nothing is typed yet. Its length is the phrase length. */
  words: string[]
  onChange: (words: string[]) => void
}

const slotId = (index: number) => `seed-word-${index}`

function focusSlot(index: number) {
  // After the draw that follows, so a slot that was only just added is there to take focus.
  requestAnimationFrame(() => {
    const el = document.getElementById(slotId(index)) as HTMLInputElement | null
    el?.focus()
    el?.select()
  })
}

/** Dots without a password field, where the browser can draw them. A password field would have
 *  the browser offer to save the seed, so it's only the fallback. */
const canConceal = typeof CSS !== 'undefined' && CSS.supports('-webkit-text-security', 'disc')

export function SeedInput({ words, onChange }: Props) {
  const [hidden, setHidden] = useState(true)
  const [editing, setEditing] = useState<number | null>(null)
  const statusId = useId()
  const check = checkPhrase(words, editing)
  const slots = words.length

  /** Lays words out from a slot on. A whole phrase replaces what's there, from the first slot,
   *  and the card grows to the phrase length that holds it. */
  const place = (at: number, incoming: string[]) => {
    const longest = PHRASE_LENGTHS[PHRASE_LENGTHS.length - 1]
    if (incoming.length >= DEFAULT_PHRASE_LENGTH) {
      const phrase = incoming.slice(0, longest)
      const size = phraseLengthFor(phrase.length)
      onChange([...phrase, ...Array<string>(size - phrase.length).fill('')])
      focusSlot(Math.min(phrase.length, size - 1))
      return
    }
    const next = [...words]
    incoming.slice(0, slots - at).forEach((word, k) => (next[at + k] = word))
    onChange(next)
    focusSlot(Math.min(at + incoming.length, slots - 1))
  }

  const type = (at: number, raw: string) => {
    const parts = parsePhrase(raw)
    if (parts.length > 1) return place(at, parts)
    const next = [...words]
    next[at] = parts[0] ?? ''
    onChange(next)
    // A space ends the word, as it would in a sentence.
    if (parts.length === 1 && /\s$/.test(raw) && at < slots - 1) focusSlot(at + 1)
  }

  const paste = (at: number, event: ClipboardEvent<HTMLInputElement>) => {
    const parts = parsePhrase(event.clipboardData.getData('text/plain'))
    if (parts.length === 0) return
    event.preventDefault()
    place(at, parts)
  }

  const keyDown = (at: number, event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Backspace' && words[at] === '' && at > 0) {
      event.preventDefault()
      focusSlot(at - 1)
    } else if (event.key === 'Enter' && at < slots - 1 && check.mnemonic === null) {
      // Return moves on until the phrase is whole; then it's left to submit the form.
      event.preventDefault()
      focusSlot(at + 1)
    }
  }

  return (
    <section className={cn(card, 'w-full p-5 max-sm:p-4')} aria-labelledby={`${statusId}-title`}>
      <header className="mb-4 flex min-h-8 items-center gap-2.5">
        <h2 id={`${statusId}-title`} className="text-[16px] leading-6 font-semibold tracking-[-0.011em]">
          Seed phrase
        </h2>
        <span className="ml-auto font-mono text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
          {check.entered} of {slots} words
        </span>
        <button type="button" className={cn(quietButton, '-mr-1.5')} aria-pressed={!hidden} onClick={() => setHidden(!hidden)}>
          {hidden ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
          {hidden ? 'Show' : 'Hide'}
        </button>
      </header>

      <ol className="m-0 grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-3 lg:grid-cols-4">
        {words.map((word, i) => {
          const wrong = word !== '' && !isSeedWord(word) && !(i === editing && startsSeedWord(word))
          return (
            <li
              key={i}
              className={cn(
                'flex h-11 min-w-0 items-center gap-2 rounded-[10px] border bg-background pr-2.5 pl-2.5 transition-[border-color,box-shadow] duration-100',
                wrong
                  ? 'border-fail focus-within:shadow-[0_0_0_1px_var(--fail)]'
                  : 'focus-within:border-foreground focus-within:shadow-[0_0_0_1px_var(--fg)] [&:not(:focus-within):hover]:border-muted-ink/60',
              )}
            >
              <label htmlFor={slotId(i)} className="w-[18px] flex-none text-right font-mono text-[11px] text-muted-foreground tabular-nums select-none">
                <span className="sr-only">Word </span>
                {i + 1}
              </label>
              <input
                id={slotId(i)}
                type={hidden && !canConceal ? 'password' : 'text'}
                value={word}
                onChange={(e) => type(i, e.target.value)}
                onPaste={(e) => paste(i, e)}
                onKeyDown={(e) => keyDown(i, e)}
                onFocus={() => setEditing(i)}
                onBlur={() => setEditing((now) => (now === i ? null : now))}
                aria-invalid={wrong || undefined}
                aria-describedby={statusId}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint={i < slots - 1 ? 'next' : 'done'}
                data-1p-ignore=""
                data-lpignore="true"
                data-form-type="other"
                className={cn(
                  // 16px under a finger, so iOS doesn't zoom the page when the field is touched.
                  'h-full min-w-0 flex-1 bg-transparent p-0 text-[15px] text-foreground outline-none pointer-coarse:text-[16px]',
                  hidden && canConceal && 'conceal',
                )}
              />
            </li>
          )
        })}
      </ol>

      <div className="mt-3.5 flex min-h-8 items-center gap-3">
        <p
          id={statusId}
          aria-live="polite"
          className={cn('flex min-w-0 items-start gap-2 text-[13px]', check.level === 'fail' ? 'text-fail' : check.level === 'pass' ? 'text-foreground' : 'text-muted-foreground')}
        >
          {check.level !== 'info' && <StatusMark level={check.level} className="mt-[2px] size-3.5" />}
          <span>{check.message}</span>
        </p>
        {check.entered > 0 && (
          <button type="button" className={cn(quietButton, '-mr-1.5 ml-auto')} onClick={() => (onChange(emptyPhrase()), focusSlot(0))}>
            Clear
          </button>
        )}
      </div>
    </section>
  )
}
