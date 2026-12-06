import { useCallback, useEffect, useId, useReducer, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { fetchMints, normalizeMintUrl } from '../lib/discovery'
import { mintLabel } from '../lib/format'
import { fetchMintInfo } from '../lib/mint-info'
import { checkPhrase, emptyPhrase } from '../lib/phrase'
import { recoverFromSeed } from '../lib/restore'
import { idleScan, scanReducer } from '../lib/scan'
import { DEFAULT_PROFILE_COUNT, DEFAULT_WALLET_ID, getWallet } from '../lib/wallets'
import { StatusMark } from './icons'
import { ScanView } from './ScanView'
import { SeedInput } from './SeedInput'
import { caption, card, cn, headline, inkButton, lede } from './ui'
import { WalletSelector } from './WalletSelector'

type MintSource = 'discover' | 'manual'

/** A radio as a row: a dot, what it is, and what choosing it means. */
function SourceOption({ value, checked, onChange, title, children }: { value: MintSource; checked: boolean; onChange: () => void; title: string; children: ReactNode }) {
  return (
    <label className={cn('relative flex gap-3 rounded-[10px] px-3 py-2.5 transition-colors duration-100', checked ? 'bg-soft' : 'hover:bg-pill-hover/60')}>
      <input type="radio" name="mint-source" value={value} checked={checked} onChange={onChange} className="peer sr-only" />
      <span
        aria-hidden="true"
        className="mt-[3px] size-4 flex-none rounded-full border border-muted-ink bg-pill transition-[border-width,border-color] duration-100 peer-checked:border-[5px] peer-checked:border-foreground peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-foreground"
      />
      <span className="min-w-0">
        <span className="block text-[14px] leading-[22px] font-medium">{title}</span>
        <span className="block text-[13px] text-muted-foreground">{children}</span>
      </span>
    </label>
  )
}

/** Seed recovery: choose the wallet, enter its phrase, say where to look, and scan. A scan
 *  takes the form's place until a new one is asked for. */
export function RecoverPage() {
  const [words, setWords] = useState(emptyPhrase)
  const [walletId, setWalletId] = useState(DEFAULT_WALLET_ID)
  const [profiles, setProfiles] = useState(DEFAULT_PROFILE_COUNT)
  const [source, setSource] = useState<MintSource>('discover')
  const [mintInput, setMintInput] = useState('')
  /** Set once a scan was asked for with something missing, so the gaps are pointed out. */
  const [pressed, setPressed] = useState(false)
  const [scan, dispatch] = useReducer(scanReducer, idleScan)
  const run = useRef<AbortController | null>(null)
  const mintFieldId = useId()

  const wallet = getWallet(walletId)
  const phrase = checkPhrase(words)
  const manualUrl = normalizeMintUrl(mintInput)
  const mintMissing = source === 'manual' && manualUrl === null
  const ready = phrase.mnemonic !== null && !mintMissing

  // A scan in flight ends with the page.
  useEffect(() => () => run.current?.abort(), [])

  const startScan = useCallback(
    async (mnemonic: string, mintUrl: string | null) => {
      const controller = new AbortController()
      const { signal } = controller
      run.current?.abort()
      run.current = controller

      const profileCount = wallet.hasProfiles ? profiles : 1
      dispatch({ type: 'start', walletId: wallet.id, source: mintUrl ? 'manual' : 'discover', profileCount, at: Date.now() })

      try {
        const mintUrls = mintUrl ? [mintUrl] : await fetchMints(wallet.primaryMint)
        if (signal.aborted) return
        dispatch({ type: 'mints', urls: mintUrls, at: Date.now() })

        for (let profile = 0; profile < profileCount; profile++) {
          if (signal.aborted) return
          dispatch({ type: 'profile', profile, at: Date.now() })
          const seed = wallet.deriveSeed(mnemonic, profile)

          await recoverFromSeed(
            seed,
            mintUrls,
            wallet.restoreParams,
            (event) => {
              // A stopped scan's last answers arrive after it was stopped; they're let go.
              if (signal.aborted) return
              dispatch({ type: 'event', event, profile, at: Date.now() })
              if (event.type === 'probing' && event.mintUrl && !event.keysetId) {
                const url = event.mintUrl
                void fetchMintInfo(url).then((info) => {
                  if (info && !signal.aborted) dispatch({ type: 'info', url, info })
                })
              }
            },
            signal,
          )
        }
        if (!signal.aborted) dispatch({ type: 'finish', at: Date.now() })
      } catch (err) {
        if (!signal.aborted) dispatch({ type: 'fail', message: `The scan couldn’t finish: ${err instanceof Error ? err.message : String(err)}`, at: Date.now() })
      }
    },
    [wallet, profiles],
  )

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!ready) {
      setPressed(true)
      // Straight to what's missing.
      const target = phrase.mnemonic === null ? `seed-word-${Math.min(Math.max(phrase.problemAt, 0), words.length - 1)}` : mintFieldId
      document.getElementById(target)?.focus()
      return
    }
    setPressed(false)
    void startScan(phrase.mnemonic!, source === 'manual' ? manualUrl : null)
    window.scrollTo({ top: 0 })
  }

  const stop = () => {
    run.current?.abort()
    dispatch({ type: 'stop', at: Date.now() })
  }

  const newScan = () => {
    run.current?.abort()
    dispatch({ type: 'reset' })
    window.scrollTo({ top: 0 })
  }

  if (scan.phase !== 'idle') return <ScanView scan={scan} onStop={stop} onNewScan={newScan} />

  const primary = wallet.primaryMint ? mintLabel(wallet.primaryMint) : null

  return (
    <form onSubmit={submit} noValidate className="flex w-full max-w-[760px] flex-col items-center pt-12 max-sm:pt-9">
      <h1 className={headline}>Recover your Cashu ecash.</h1>
      <p className={lede}>Your seed phrase never leaves your browser.</p>

      <div className="mt-9 w-full max-sm:mt-7">
        <WalletSelector selected={walletId} onChange={setWalletId} profiles={profiles} onProfilesChange={setProfiles} />
      </div>

      <div className="mt-7 w-full max-sm:mt-6">
        <SeedInput words={words} onChange={setWords} />
      </div>

      <section className={cn(card, 'mt-3 w-full p-5 max-sm:p-4')} aria-labelledby={`${mintFieldId}-title`}>
        <h2 id={`${mintFieldId}-title`} className="mb-3 text-[16px] leading-6 font-semibold tracking-[-0.011em]">
          Mints
        </h2>
        <div role="radiogroup" aria-labelledby={`${mintFieldId}-title`} className="-mx-1.5 flex flex-col gap-1">
          <SourceOption value="discover" checked={source === 'discover'} onChange={() => setSource('discover')} title="Discover mints">
            {primary ? `Starts with ${primary}, ${wallet.name}’s own mint, then` : 'Scans'} Nostr relays, public mint auditors (MintRadar, IMF.gg, Cashu Auditor), and known mints.
          </SourceOption>
          <SourceOption value="manual" checked={source === 'manual'} onChange={() => setSource('manual')} title="Enter a mint URL">
            Scans one mint, at exactly the address you give.
          </SourceOption>
        </div>
        {source === 'manual' && (
          <div className="arrive mt-3 pl-[34px] max-sm:pl-0">
            <label htmlFor={mintFieldId} className="sr-only">
              Mint URL
            </label>
            <input
              id={mintFieldId}
              type="url"
              inputMode="url"
              value={mintInput}
              onChange={(e) => setMintInput(e.target.value)}
              placeholder="https://mint.minibits.cash/Bitcoin"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={(pressed && mintMissing) || undefined}
              aria-describedby={`${mintFieldId}-hint`}
              className={cn(
                'h-11 w-full rounded-[10px] border bg-background px-3 font-mono text-[13px] text-foreground outline-none transition-[border-color,box-shadow] duration-100 placeholder:text-muted-foreground/70 pointer-coarse:text-[16px]',
                pressed && mintMissing ? 'border-fail focus:shadow-[0_0_0_1px_var(--fail)]' : 'focus:border-foreground focus:shadow-[0_0_0_1px_var(--fg)]',
              )}
            />
            <p id={`${mintFieldId}-hint`} className={cn('mt-2 text-[12px]', pressed && mintMissing ? 'text-fail' : 'text-muted-foreground')}>
              {manualUrl ? (
                <>
                  Will scan <span className="font-mono text-[11.5px] text-text-2">{manualUrl}</span>
                </>
              ) : pressed && mintInput.trim() ? (
                'That doesn’t look like a mint’s address. It should read like https://mint.example.com.'
              ) : (
                'The whole address, with any path the mint uses.'
              )}
            </p>
          </div>
        )}
      </section>

      <button type="submit" aria-disabled={!ready} className={cn(inkButton, 'mt-5 h-[52px] w-full text-[15px]', !ready && 'opacity-45 hover:opacity-45 active:scale-100')}>
        Scan mints
      </button>

      <div aria-live="polite" className="w-full">
        {pressed && !ready && (
          <p className="arrive mt-3 flex items-start justify-center gap-2 text-[13px] text-fail">
            <StatusMark level="fail" className="mt-[2px] size-3.5" />
            {phrase.mnemonic === null ? (phrase.entered === 0 ? 'Enter your seed phrase first.' : phrase.message) : 'Enter the mint’s URL first.'}
          </p>
        )}
      </div>

      <p className={cn(caption, 'mt-[26px] flex flex-wrap justify-center gap-x-[1.2em] gap-y-1 text-[10.5px]/4 whitespace-nowrap')}>
        <span>Keys derived locally</span>
        <span aria-hidden="true">·</span>
        <span>NUT-09 restore</span>
        <span aria-hidden="true" className="max-sm:hidden">
          ·
        </span>
        <span className="max-sm:basis-full max-sm:text-center">NUT-07 spent check</span>
      </p>
    </form>
  )
}
