import { useState } from 'react'
import { ArrowLeft, Eye } from 'lucide-react'
import { Button } from '@/tools/swap/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/tools/swap/components/ui/dialog'
import { cn } from '@/tools/swap/lib/utils'
import { downloadBackup } from '@/tools/swap/lib/backup'
import { getPhrase } from '@/tools/swap/lib/wallet'
import { useApp } from '@/tools/swap/store/app'
import { PhraseGrid } from './BackupSheet'

interface Step {
  image: string
  title: string
  body: React.ReactNode
  cta: string
}

const STEPS: Step[] = [
  {
    image: '/onboarding/welcome.jpg',
    title: 'Lightning and on-chain, both ways',
    cta: 'Show me how',
    body: (
      <>
        <p>Cashu Swap moves your sats between Lightning and on-chain Bitcoin, in either direction.</p>
        <p>It runs entirely in this browser. No account, no sign-up, and no server of ours in the middle.</p>
      </>
    ),
  },
  {
    image: '/onboarding/how-it-works.jpg',
    title: 'How a swap works',
    cta: 'Makes sense',
    body: (
      <ol className="list-decimal space-y-1.5 pl-4">
        <li>Choose an amount and where it should arrive.</li>
        <li>Pay the deposit on the other side — a Lightning invoice or a Bitcoin address.</li>
        <li>A provider you pick pays out to you. Lightning payouts take seconds; on-chain ones wait for a block.</li>
        <li className="text-muted-foreground">
          You see worst-case fees before you commit, and deposits are sized so payouts always clear. Unused fees stay with you as spare balance.
        </li>
      </ol>
    ),
  },
  {
    image: '/onboarding/privacy.jpg',
    title: 'Who holds your sats',
    cta: 'One last thing',
    body: (
      <>
        <p>
          Providers are <span className="font-medium">Cashu mints</span> found through Nostr. For the short time between your deposit and the
          payout, the provider holds your sats — so only swap amounts you're comfortable trusting them with.
        </p>
        <p>
          Providers can't tell who you are, and each one's limits are checked before you deposit, so you won't get stuck with an amount it can't
          pay out.
        </p>
      </>
    ),
  },
  {
    image: '/onboarding/backup.jpg',
    title: 'Stash a backup',
    cta: "I've written it down",
    body: null,
  },
]

export function Onboarding() {
  const onboarded = useApp((s) => s.onboarded)
  const [step, setStep] = useState(0)
  const [reveal, setReveal] = useState(false)
  // Created during boot; null if this browser refused to generate one safely.
  const phrase = reveal ? getPhrase() : null
  const isLast = step === STEPS.length - 1
  const s = STEPS[step]

  const finish = (backedUp: boolean) => {
    const app = useApp.getState()
    if (backedUp) app.markBackedUp()
    app.setOnboarded(true)
  }

  return (
    <Dialog open={!onboarded}>
      <DialogContent showCloseButton={false} className="max-h-[95svh] gap-0 overflow-y-auto p-0 sm:max-w-md" onEscapeKeyDown={(e) => e.preventDefault()}>
        <div className="bg-[#faf7f2] dark:bg-[#1c1c1a]">
          <picture key={s.image} className="contents">
            <source media="(prefers-color-scheme: dark)" srcSet={s.image.replace(/\.jpg$/, '-dark.jpg')} />
            <img src={s.image} alt="" width={768} height={768} className="step-enter mx-auto aspect-square w-3/5 object-contain" />
          </picture>
        </div>
        <div className="space-y-4 p-6">
          <div className="flex gap-1.5">
            {STEPS.map((_, i) => (
              <span
                key={i}
                aria-hidden
                className={cn('h-1 flex-1 rounded-full transition-colors duration-300', i <= step ? 'bg-cashew' : 'bg-muted')}
              />
            ))}
            <span className="sr-only">
              Step {step + 1} of {STEPS.length}
            </span>
          </div>
          <DialogTitle key={s.title} className="step-enter text-xl">
            {s.title}
          </DialogTitle>
          <DialogDescription asChild>
            <div key={step} className="step-enter text-foreground/80 space-y-2 text-sm leading-relaxed">
              {isLast ? (
                <>
                  <p>These 12 words recover everything if this browser loses its data. Write them on paper and keep them private.</p>
                  {reveal && phrase ? (
                    <PhraseGrid phrase={phrase} />
                  ) : reveal ? (
                    <p className="text-destructive text-sm">No recovery phrase yet — this browser couldn't create one safely. Try a regular, up-to-date browser over HTTPS.</p>
                  ) : (
                    <button
                      onClick={() => setReveal(true)}
                      className="bg-muted/70 hover:bg-muted text-muted-foreground flex w-full items-center justify-center gap-2 rounded-xl py-5 text-sm transition-colors"
                    >
                      <Eye className="size-4" aria-hidden /> Tap to reveal your recovery phrase
                    </button>
                  )}
                  {getPhrase() && (
                  <p className="text-muted-foreground text-xs">
                    Prefer a file?{' '}
                    <button
                      className="text-foreground underline underline-offset-4"
                      onClick={() => {
                        downloadBackup()
                        finish(true)
                      }}
                    >
                      Download a backup file
                    </button>{' '}
                    instead. You can find both again under Backup.
                  </p>
                  )}
                </>
              ) : (
                s.body
              )}
            </div>
          </DialogDescription>
          <div className="flex items-center gap-2 pt-1">
            {step > 0 && (
              <Button variant="ghost" size="icon-lg" className="size-10" onClick={() => setStep(step - 1)} aria-label="Back">
                <ArrowLeft />
              </Button>
            )}
            {isLast ? (
              <>
                <Button variant="ghost" className="hit-40 text-muted-foreground" onClick={() => finish(false)}>
                  Later
                </Button>
                <Button className="h-10 flex-1" disabled={!phrase} onClick={() => finish(true)}>
                  {s.cta}
                </Button>
              </>
            ) : (
              <Button className="ml-auto h-10 min-w-32" onClick={() => setStep(step + 1)}>
                {s.cta}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
