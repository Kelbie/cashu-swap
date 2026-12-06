import { useEffect, useRef, useState } from 'react'
import { Check, Download, Eye, EyeOff, LifeBuoy, Loader2, ShieldCheck, Upload } from 'lucide-react'
import { IconTile } from './IconTile'
import { toast } from 'sonner'
import { confirmAction } from '@/tools/swap/components/Confirm'
import { Button } from '@/tools/swap/components/ui/button'
import { Separator } from '@/tools/swap/components/ui/separator'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/tools/swap/components/ui/sheet'
import { Textarea } from '@/tools/swap/components/ui/textarea'
import { downloadBackup, importBackup, parseBackup } from '@/tools/swap/lib/backup'
import { getPhrase } from '@/tools/swap/lib/wallet'
import { restoreFromProviders } from '@/tools/swap/engine/swaps'
import { useApp } from '@/tools/swap/store/app'

export function PhraseGrid({ phrase }: { phrase: string }) {
  return (
    <ol className="grid grid-cols-2 gap-1.5 font-mono text-xs min-[360px]:grid-cols-3">
      {phrase.split(' ').map((w, i) => (
        <li key={i} className="bg-muted/70 rounded-md px-2 py-1.5">
          <span className="text-muted-foreground mr-1.5 select-none">{i + 1}</span>
          {w}
        </li>
      ))}
    </ol>
  )
}

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function BackupSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const fileBackupAt = useApp((s) => s.fileBackupAt)
  const backedUpAt = useApp((s) => s.backedUpAt)
  const [showPhraseRestore, setShowPhraseRestore] = useState(false)
  const [reveal, setReveal] = useState(false)
  const [persisted, setPersisted] = useState<boolean | null>(null)
  const [restoring, setRestoring] = useState<string | null>(null)
  const [phraseInput, setPhraseInput] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const phrase = getPhrase() ?? ''

  useEffect(() => {
    if (open) navigator.storage?.persisted?.().then(setPersisted).catch(() => setPersisted(null))
    else {
      setReveal(false)
      setShowPhraseRestore(false)
    }
  }, [open])

  async function rescan() {
    setRestoring('Starting…')
    try {
      const failed = await restoreFromProviders((url) => setRestoring(new URL(url).host))
      if (failed.length) toast.warning(`Couldn't reach ${failed.length} provider${failed.length === 1 ? '' : 's'}. Try again later.`)
      else toast.success('Rescan complete')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setRestoring(null)
    }
  }

  async function restoreFrom(input: Parameters<typeof importBackup>[0]) {
    const ok = await confirmAction({
      title: 'Restore this backup?',
      description:
        'If it uses a different recovery phrase, this browser switches to it and rescans your providers. Make sure your current phrase is saved first.',
      confirmLabel: 'Restore',
      cancelLabel: 'Cancel',
    })
    if (!ok) return
    try {
      await importBackup(input)
      location.reload()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 overflow-y-auto overscroll-contain data-[side=right]:w-full sm:max-w-md data-[side=right]:sm:max-w-md">
        <SheetHeader className="flex-row items-start gap-3 pr-11">
          <IconTile icon={ShieldCheck} />
          <div className="min-w-0 flex-1 space-y-1">
            <SheetTitle>Backup & recovery</SheetTitle>
            <SheetDescription>Your wallet lives only in this browser. Your recovery phrase is what brings it back.</SheetDescription>
          </div>
        </SheetHeader>

        <div className="px-4 pb-2">
          {backedUpAt ? (
            <p className="bg-success/10 text-success flex items-center gap-2 rounded-xl px-3 py-2.5 text-xs font-medium">
              <Check className="size-4" aria-hidden /> Backed up {dateTime.format(backedUpAt)}
            </p>
          ) : (
            <div className="bg-cashew-soft text-accent-foreground flex items-center gap-3 rounded-xl px-3 py-2.5 text-xs">
              <picture className="shrink-0">
                <source media="(prefers-color-scheme: dark)" srcSet="/onboarding/backup-dark.jpg" />
                <img src="/onboarding/backup.jpg" alt="" width={40} height={40} className="size-10 shrink-0 rounded-lg object-cover paper-art" />
              </picture>
              <p>
                <span className="font-medium">Not backed up yet.</span> Reveal and write down your phrase, or download a file.
              </p>
            </div>
          )}
        </div>

        <div className="space-y-7 px-4 pb-8">
          <section className="space-y-2.5" aria-labelledby="phrase-heading">
            <div className="flex h-7 items-center justify-between">
              <h3 id="phrase-heading" className="text-sm font-medium">
                Recovery phrase
              </h3>
              {reveal && (
                <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setReveal(false)}>
                  <EyeOff aria-hidden /> Hide
                </Button>
              )}
            </div>
            {reveal ? (
              <PhraseGrid phrase={phrase} />
            ) : (
              <button
                onClick={() => setReveal(true)}
                className="bg-muted/70 hover:bg-muted text-muted-foreground flex w-full items-center justify-center gap-2 rounded-xl py-6 text-sm transition-colors"
              >
                <Eye className="size-4" aria-hidden /> Reveal 12 words
              </button>
            )}
            <p className="text-muted-foreground text-xs">Write them on paper. Anyone with these words can take your sats.</p>
          </section>

          <section className="space-y-2.5" aria-labelledby="file-heading">
            <h3 id="file-heading" className="text-sm font-medium">
              Backup file
            </h3>
            <p className="text-muted-foreground text-xs">
              Adds your providers and swap history, so unfinished swaps resume after a restore.
              {fileBackupAt ? ` Last downloaded ${dateTime.format(fileBackupAt)}.` : ''}
            </p>
            <Button variant="outline" className="h-10 w-full" onClick={downloadBackup}>
              <Download aria-hidden /> Download backup
            </Button>
            {persisted === false && (
              <p className="text-muted-foreground text-xs">This browser may clear site storage when space runs low, so keep a file somewhere safe.</p>
            )}
          </section>

          <section className="space-y-2.5" aria-labelledby="rescan-heading">
            <h3 id="rescan-heading" className="text-sm font-medium">
              Something looks wrong?
            </h3>
            <p className="text-muted-foreground text-xs">Recovers any sats your providers hold for this phrase and re-checks unfinished swaps. Safe to run any time.</p>
            <Button variant="outline" className="h-10 w-full" onClick={rescan} disabled={!!restoring}>
              {restoring ? <Loader2 className="animate-spin" aria-hidden /> : <LifeBuoy aria-hidden />}
              {restoring ? `Rescanning ${restoring}…` : 'Rescan providers'}
            </Button>
          </section>

          <Separator />

          <section className="space-y-2.5" aria-labelledby="restore-heading">
            <h3 id="restore-heading" className="text-sm font-medium">
              Restore
            </h3>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={async (e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (!file) return
                try {
                  await restoreFrom(parseBackup(await file.text()))
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err))
                }
              }}
            />
            <Button variant="outline" className="h-10 w-full" onClick={() => fileRef.current?.click()}>
              <Upload aria-hidden /> Restore from backup file
            </Button>
            {showPhraseRestore ? (
              <div className="space-y-2">
                <Textarea
                  aria-label="Recovery phrase"
                  name="recovery-phrase"
                  placeholder="twelve words separated by spaces…"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={phraseInput}
                  onChange={(e) => setPhraseInput(e.target.value)}
                  className="font-mono text-xs"
                  rows={3}
                />
                <Button className="h-10 w-full" disabled={!phraseInput.trim()} onClick={() => restoreFrom(phraseInput)}>
                  Restore from phrase
                </Button>
              </div>
            ) : (
              <Button variant="ghost" className="text-muted-foreground h-10 w-full" onClick={() => setShowPhraseRestore(true)}>
                Use a recovery phrase instead
              </Button>
            )}
          </section>
        </div>
      </SheetContent>
    </Sheet>
  )
}
