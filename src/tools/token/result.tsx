// Draws one repaired token: a verdict that answers "what is it worth, and what was wrong with
// it?", then what was repaired, how its proofs stand with the mint, anything removed and why,
// and the clean token to copy or scan in a card that stays beside them.

import { ChevronRight } from 'lucide-react'
import { RadioGroup } from 'radix-ui'
import { useState, type ReactNode } from 'react'
import { CopyButton } from '@/components/copy-button'
import { StatusList, StatusMark, StatusText, type Level } from '@/components/status'
import { STATIC_QR_LIMIT, TokenQR } from '@/components/token-qr'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/utils'
import type { MintReport, Output, ProofState } from './mint'
import { displayText, type CleanProof, type Note, type RepairedToken } from './repair'

/** The small monospace caption this page labels things with. */
export const caption = 'font-mono text-[11px] leading-4 tracking-[0.1em] text-muted-foreground uppercase'

export type Check = { status: 'checking' } | { status: 'done'; report: MintReport; at: number }

const num = (n: bigint | number) => n.toLocaleString('en')
const plural = (n: number, word = 'proof') => `${num(n)} ${word}${n === 1 ? '' : 's'}`
const short = (s: string, keep = 8) => (s.length > keep * 2 + 1 ? `${s.slice(0, keep)}…${s.slice(-keep)}` : s)
const host = (mint: string) => {
  try {
    const url = new URL(mint)
    return url.host + (url.pathname === '/' ? '' : url.pathname)
  } catch {
    return mint
  }
}

/** An amount in a unit: the number carries the weight, the unit sits quietly after it. */
function Amount({ amount, unit, className }: { amount: bigint; unit: string; className?: string }) {
  return (
    <span className={cn('tabular-nums', className)}>
      {num(amount)} <span className="text-muted-foreground">{displayText(unit)}</span>
    </span>
  )
}

/** A raised card: a name, something at the far end, then its contents. */
function Card({ title, aside, children, className }: { title: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-[14px] border bg-card p-5 max-sm:p-4', className)}>
      <header className="mb-3.5 flex min-h-6 items-center gap-2.5">
        <h2 className="min-w-0 text-[16px] leading-6 font-semibold tracking-[-0.011em]">{title}</h2>
        {aside && <span className="ml-auto flex-none text-[12px] text-muted-foreground tabular-nums">{aside}</span>}
      </header>
      {children}
    </section>
  )
}

/** The catalog code a repair or note answers to, as a tag: E1, T10, P3. */
const Code = ({ code }: { code: string }) => (
  <Badge className="mt-px self-start justify-self-start font-mono text-[10.5px]" title={`docs/token-repair-catalog.md · ${code}`}>
    {code}
  </Badge>
)

// ---- verdict ----

function verdict(token: RepairedToken, check: Check | undefined): { level: 'pass' | 'warn' | 'fail'; title: string; notes: Note[] } {
  const report = check?.status === 'done' ? check.report : undefined
  const notes = [...token.notes, ...(report?.notes ?? [])].filter((n) => n.level !== 'info')
  const dead = token.removed.filter((r) => r.code !== 'P1' || !r.reason.startsWith('An exact copy')).length
  const fixes = token.repairs.length + (report?.repairs.length ?? 0)
  const fixed = fixes ? `${plural(fixes, 'repair')} applied` : 'nothing needed repairing'

  if (token.proofs.length === 0) return { level: 'fail', title: 'No spendable proofs in this token', notes }
  if (report?.reached) {
    const { unspent, spent, pending, unverified } = report.totals
    if (unspent.count === 0 && pending.count === 0 && unverified.count === 0) return { level: 'fail', title: 'Fully spent: there is nothing left to claim', notes }
    const parts = [`${plural(unspent.count)} unspent`, spent.count && `${num(spent.count)} spent`, pending.count && `${num(pending.count)} pending`, unverified.count && `${num(unverified.count)} unverified`].filter(Boolean)
    const level = notes.some((n) => n.level === 'fail') || dead ? 'fail' : spent.count || pending.count || unverified.count || notes.length ? 'warn' : 'pass'
    return { level, title: `Checked with the mint: ${parts.join(', ')}`, notes }
  }
  if (notes.some((n) => n.level === 'fail') || dead) return { level: 'fail', title: dead ? `${plural(dead)} can never be spent; the rest ${fixes ? 'was repaired' : 'is intact'}` : 'Repaired, with problems that can’t be repaired', notes }
  if (notes.length) return { level: 'warn', title: fixes ? `Repaired (${fixed}), with things to know` : 'Readable, with things to know', notes }
  return { level: 'pass', title: fixes ? `Repaired: ${fixed}` : 'Already clean: nothing needed repairing', notes }
}

// ---- export ----

type Exportable = Pick<Output, 'unit' | 'proofs' | 'amount' | 'v4' | 'v4Blocked' | 'v3' | 'v3Blocked'> & { kind: Output['kind'] | 'offline'; fee: bigint; net: bigint }

const kindWords: Record<Exportable['kind'], string> = { offline: 'Clean token', unspent: 'Unspent', pending: 'Pending', unverified: 'Unverified' }

/** The clean token on its way out: which proofs, which encoding, the code to scan, the text to
 *  copy. Black on white whatever the theme, since that's what scanners read. */
function Export({ outputs, mint }: { outputs: Exportable[]; mint: string }) {
  const [which, setWhich] = useState(0)
  const [format, setFormat] = useState<'v4' | 'v3'>('v4')
  const out = outputs[Math.min(which, outputs.length - 1)]

  if (!out)
    return (
      <div className="rounded-[16px] border bg-card p-5 text-center">
        <p className={cn(caption, 'mb-2')}>Clean token</p>
        <p className="text-[13px] text-text-2">There’s nothing left to export: no proof in this token can be claimed.</p>
      </div>
    )

  // cashuB is the one to pass on; cashuA is there for wallets that predate it. Whichever was
  // asked for, a format that can't carry these proofs gives way to the one that can.
  const shown = out[format] ? format : out.v4 ? 'v4' : 'v3'
  const text = out[shown]
  const blocked = format === 'v4' ? out.v4Blocked : out.v3Blocked
  const segment =
    'h-8 rounded-[8px] px-2 text-[12.5px] font-medium whitespace-nowrap text-muted-foreground transition-colors duration-100 hover:text-foreground data-[state=checked]:bg-accent data-[state=checked]:text-foreground pointer-coarse:h-10 pointer-coarse:text-[13px]'

  return (
    <div className="rounded-[16px] border bg-card p-4">
      {outputs.length > 1 ? (
        <RadioGroup.Root aria-label="Proofs to export" value={String(which)} onValueChange={(v) => setWhich(Number(v))} className="mb-3 grid gap-1 rounded-[12px] border p-1">
          {outputs.map((o, i) => (
            <RadioGroup.Item key={i} value={String(i)} className={cn(segment, 'flex items-center justify-between gap-3 px-3')}>
              <span>{kindWords[o.kind]}</span>
              <Amount amount={o.amount} unit={o.unit} className="font-normal" />
            </RadioGroup.Item>
          ))}
        </RadioGroup.Root>
      ) : (
        <div className={cn(caption, 'mb-3 text-center')}>{kindWords[out.kind]}</div>
      )}

      <RadioGroup.Root aria-label="Encoding" value={format} onValueChange={(v) => setFormat(v as 'v4' | 'v3')} className="mb-4 grid grid-cols-2 gap-1 rounded-[12px] border p-1">
        <RadioGroup.Item value="v4" className={segment}>
          cashuB <span className="font-normal text-muted-foreground">· V4</span>
        </RadioGroup.Item>
        <RadioGroup.Item value="v3" className={segment}>
          cashuA <span className="font-normal text-muted-foreground">· V3</span>
        </RadioGroup.Item>
      </RadioGroup.Root>

      {blocked && !out[format] && (
        <p className="mb-3 flex gap-2 text-[12px] text-text-2">
          <StatusMark level="warn" className="mt-px size-4" />
          <span>
            {blocked}
            {text && ` Showing ${shown === 'v4' ? 'cashuB' : 'cashuA'} instead.`}
          </span>
        </p>
      )}

      {text ? (
        <>
          <div role="img" aria-label={`QR code: ${kindWords[out.kind]} token`} className="mx-auto w-[224px] max-w-full rounded-xl bg-white p-2 shadow-[inset_0_0_0_1px_var(--line)] [&_svg]:block [&_svg]:h-auto [&_svg]:w-full">
            <TokenQR value={text} size={208} />
          </div>
          {text.length > STATIC_QR_LIMIT && <p className="mt-2 text-center text-[11.5px] text-muted-foreground">Too long for one code, so it plays as an animated one (UR).</p>}
          {/* The padding is on the box and the clamp on the text inside it, so no fourth line peeks through. */}
          <div className="mt-4 rounded-[10px] bg-muted px-2.5 py-2">
            <p className="line-clamp-3 font-mono text-[11px] leading-[1.5] wrap-anywhere text-text-2 select-all" data-testid="clean-token">
              {text}
            </p>
          </div>
          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="pl-1 font-mono text-[11px] text-muted-foreground tabular-nums">
              {plural(out.proofs.length)} · {num(text.length)} chars
            </span>
            <CopyButton value={text} size="sm" what="token" />
          </div>
        </>
      ) : (
        <p className="py-6 text-center text-[13px] text-text-2">These proofs can’t be written as a token in either encoding.</p>
      )}

      <p className="mt-3.5 border-t pt-3 text-[12px] text-pretty text-muted-foreground">
        {out.kind === 'offline' && `Repaired offline. Nothing here says the proofs are unspent: check with ${host(mint)} before relying on it.`}
        {out.kind === 'unspent' &&
          (out.fee > 0n ? `Worth ${num(out.net)} ${out.unit} after ${num(out.fee)} ${out.unit} of input fees. ` : '') + 'Unspent a moment ago. A token is only safe once it’s been claimed, so swap it into a wallet soon.'}
        {out.kind === 'pending' && 'Part of a payment in flight. If that payment fails these become spendable again: check this token again later.'}
        {out.kind === 'unverified' && 'Kept because nothing shows these are spent, but nothing shows they aren’t. A wallet may refuse a token that mixes these with spent proofs, so they’re held apart.'}
      </p>
    </div>
  )
}

// ---- proof breakdown ----

const stateWords: Record<ProofState, { label: string; tone: string; hint: string }> = {
  unspent: { label: 'Unspent', tone: 'text-pass', hint: 'In the clean token' },
  spent: { label: 'Spent', tone: 'text-fail', hint: 'Removed' },
  pending: { label: 'Pending', tone: 'text-warn', hint: 'Held apart' },
  unverified: { label: 'Unverified', tone: 'text-text-2', hint: 'Kept, unchecked' },
}

function Breakdown({ token, check, onCheck, auto, onAuto }: { token: RepairedToken; check: Check | undefined; onCheck: () => void; auto: boolean; onAuto: (on: boolean) => void }) {
  const report = check?.status === 'done' ? check.report : undefined
  const checking = check?.status === 'checking'
  const totals = report?.totals ?? {
    unspent: { count: 0, amount: 0n },
    spent: { count: 0, amount: 0n },
    pending: { count: 0, amount: 0n },
    unverified: { count: token.proofs.length, amount: token.amount },
  }
  const unspent = report?.outputs.filter((o) => o.kind === 'unspent') ?? []

  return (
    <Card title="Proof breakdown" aside={report ? `Checked ${new Date(check!.status === 'done' ? check!.at : 0).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' })}` : 'Not checked with the mint yet'}>
      <dl className="grid grid-cols-4 gap-2 max-sm:grid-cols-2">
        {(['unspent', 'spent', 'pending', 'unverified'] as const).map((state) => {
          const t = totals[state]
          const known = !!report || state === 'unverified'
          return (
            <div key={state} className={cn('rounded-[12px] border px-3.5 py-3', !t.count && 'opacity-60')} data-state={state}>
              <dt className={cn('text-[12px] font-semibold', t.count ? stateWords[state].tone : 'text-muted-foreground')}>{stateWords[state].label}</dt>
              <dd className="mt-1 text-[22px] leading-7 font-[650] tracking-[-0.02em] tabular-nums">{known ? num(t.amount) : '—'}</dd>
              <dd className="text-[12px] text-muted-foreground tabular-nums">{known ? (t.count ? `${plural(t.count)} · ${stateWords[state].hint.toLowerCase()}` : 'None') : 'Ask the mint'}</dd>
            </div>
          )
        })}
      </dl>

      {report?.reached && unspent.some((o) => o.fee > 0n) && (
        <p className="mt-3 text-[13px] text-text-2">
          Net of input fees:{' '}
          {unspent.map((o, i) => (
            <span key={i} className="font-semibold text-foreground">
              {i > 0 && ', '}
              <Amount amount={o.net} unit={o.unit} />
            </span>
          ))}{' '}
          <span className="text-muted-foreground">({unspent.map((o) => `${num(o.fee)} ${o.unit}`).join(', ')} to swap)</span>
        </p>
      )}
      {report && !report.reached && (
        <p className="mt-3 flex gap-2.5 text-[13px] text-text-2">
          <StatusMark level="warn" className="mt-px" />
          <span>
            <span className="font-semibold text-warn">The mint couldn’t be asked.</span> {report.error} Every proof is kept, unverified.
          </span>
        </p>
      )}
      {report?.reached && (
        <p className="mt-3 text-[12px] text-pretty text-muted-foreground">
          Unspent means the mint has no record of the proof being spent. It says the same of a proof it never signed, so it isn’t proof the money is real: only a DLEQ proof that verifies, or claiming the token,
          shows that.
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2.5 border-t pt-4">
        <button
          type="button"
          onClick={onCheck}
          disabled={checking || !token.mintValid || token.proofs.length === 0}
          className={cn(
            'relative inline-flex h-9 flex-none items-center justify-center gap-2 rounded-full px-4 text-[13px] font-semibold transition-[opacity,scale,background-color] duration-100 active:scale-[0.97] disabled:pointer-events-none motion-reduce:transition-none pointer-coarse:h-11',
            report ? 'border border-pill-line bg-pill hover:border-muted-ink hover:bg-pill-hover active:bg-pill-press' : 'bg-foreground text-background hover:opacity-88 active:bg-primary-press active:opacity-100',
            (!token.mintValid || token.proofs.length === 0) && 'opacity-45',
          )}
        >
          {checking && <span className="spinner size-3.5 border-background/30 border-t-background" aria-hidden="true" />}
          {checking ? `Asking ${host(token.mint)}…` : report ? 'Check again' : 'Check with the mint'}
        </button>
        <label className="flex min-h-9 cursor-pointer items-center gap-2 text-[13px] text-text-2">
          <input type="checkbox" checked={auto} onChange={(e) => onAuto(e.target.checked)} className="size-4 accent-[var(--fg)]" />
          Check automatically from now on
        </label>
        <p className="basis-full text-[12px] text-pretty text-muted-foreground">
          {token.mintValid ? (
            <>
              Asks <span className="font-mono text-[11.5px] text-text-2">{host(token.mint)}</span> for its keysets and each proof’s state. The mint is sent a hash of each secret, never the secret, and nothing is
              spent.
            </>
          ) : (
            'This token’s mint address isn’t a usable URL, so there’s no mint to ask.'
          )}
        </p>
      </div>
      <span className="sr-only" role="status">
        {checking ? 'Asking the mint' : report ? 'Mint check finished' : ''}
      </span>
    </Card>
  )
}

// ---- proofs ----

const stateBadge: Record<ProofState, 'pass' | 'fail' | 'warn' | 'secondary'> = { unspent: 'pass', spent: 'fail', pending: 'warn', unverified: 'secondary' }

function ProofRows({ token, report }: { token: RepairedToken; report: MintReport | undefined }) {
  const rows: { proof: CleanProof; state?: ProofState; reason?: string; dleq?: string }[] = report ? report.proofs : token.proofs.map((proof) => ({ proof }))
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-[12.5px]">
        <thead className="text-[11.5px] text-muted-foreground">
          <tr className="border-b">
            <th className="py-2 pr-3 font-normal">#</th>
            <th className="py-2 pr-3 text-right font-normal">Amount</th>
            <th className="py-2 pr-3 font-normal">Keyset</th>
            <th className="py-2 pr-3 font-normal">Secret</th>
            <th className="py-2 font-normal">State</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b align-top last:border-0">
              <td className="py-2 pr-3 text-muted-foreground tabular-nums">{i + 1}</td>
              <td className="py-2 pr-3 text-right font-medium tabular-nums">{num(r.proof.amount)}</td>
              <td className="py-2 pr-3 font-mono text-[11.5px] text-text-2">{short(r.proof.id, 6)}</td>
              <td className="py-2 pr-3 font-mono text-[11.5px] text-text-2" title="Shortened for display. The secret itself is never changed.">
                {short(displayText(r.proof.secret), 6)}
              </td>
              <td className="py-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {r.state ? <Badge variant={stateBadge[r.state]}>{stateWords[r.state].label}</Badge> : <Badge variant="secondary">Not checked</Badge>}
                  {r.proof.lock && <Badge variant={r.proof.lock.state === 'malformed' ? 'fail' : r.proof.lock.state === 'expired-anyone' ? 'outline' : 'warn'}>{r.proof.lock.kind} lock</Badge>}
                  {r.dleq === 'valid' && <Badge variant="pass">DLEQ verified</Badge>}
                  {r.dleq === 'invalid' && <Badge variant="fail">DLEQ fails</Badge>}
                  {r.proof.p2pk_e && <Badge>P2BK</Badge>}
                </div>
                {(r.reason || r.proof.lock) && <p className="mt-1 max-w-[52ch] text-[12px] text-pretty text-muted-foreground">{r.state === 'unverified' && r.reason ? r.reason : r.proof.lock?.text}</p>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ---- the whole result ----

export function Result({ token, check, onCheck, auto, onAuto }: { token: RepairedToken; check: Check | undefined; onCheck: () => void; auto: boolean; onAuto: (on: boolean) => void }) {
  const report = check?.status === 'done' ? check.report : undefined
  const v = verdict(token, check)
  const repairs = [...token.repairs, ...(report?.repairs ?? [])]
  const info = [...token.notes, ...(report?.notes ?? [])].filter((n) => n.level === 'info')
  const outputs: Exportable[] = report ? report.outputs : token.proofs.length ? [{ kind: 'offline', unit: token.unit, proofs: token.proofs, amount: token.amount, fee: 0n, net: token.amount, v4: token.v4, v4Blocked: token.v4Blocked, v3: token.v3, v3Blocked: token.v3Blocked }] : []
  const unspent = report?.reached ? report.outputs.filter((o) => o.kind === 'unspent') : undefined
  const headline = unspent ? { amount: unspent.reduce((n, o) => n + o.net, 0n), unit: unspent[0]?.unit ?? token.unit, what: unspent.length > 1 ? 'claimable, across units' : 'claimable' } : { amount: token.amount, unit: token.unit, what: 'face value' }
  const removedAmount = token.removed.reduce((n, r) => n + (r.amount ?? 0n), 0n)
  const levelOf = (n: Note): Level => n.level

  return (
    <div className="grid gap-x-8 gap-y-7 min-[960px]:grid-cols-[minmax(0,1fr)_320px] min-[960px]:grid-rows-[auto_1fr]">
      <header className="min-w-0 min-[960px]:pt-1">
        <p className={cn(caption, 'flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5')}>
          <span className="text-text-2">Cashu token</span>
          <span className="tracking-normal normal-case">{token.format}</span>
        </p>
        <div className="mt-2.5 text-[52px] leading-[1.04] font-[650] tracking-[-0.04em] tabular-nums wrap-anywhere max-sm:text-[38px]">
          {num(headline.amount)} <span className="text-[24px] font-medium tracking-[-0.02em] text-muted-foreground max-sm:text-[20px]">{displayText(headline.unit)}</span>
        </div>
        <p className="mt-2 max-w-[60ch] text-[16px] text-text-2 max-sm:text-[15px]">
          {headline.what} · from <span className="font-mono text-[14px] wrap-anywhere">{displayText(host(token.mint))}</span>
          {token.memo && (
            <>
              {' '}
              · <span className="italic">“{displayText(token.memo)}”</span>
            </>
          )}
        </p>
        {v.level === 'pass' ? (
          <StatusText level="pass" className="mt-4 text-[15px]">
            {v.title}
          </StatusText>
        ) : (
          <Alert variant={v.level} className="mt-5 max-w-[64ch]">
            <StatusMark level={v.level} />
            <AlertTitle>{v.title}</AlertTitle>
            {v.notes.length > 0 && (
              <AlertDescription>
                <StatusList className="mt-1.5 text-foreground" items={v.notes.map((n) => ({ level: levelOf(n), text: n.text }))} />
              </AlertDescription>
            )}
          </Alert>
        )}
      </header>

      <aside aria-label="Clean token" className="min-w-0 min-[960px]:sticky min-[960px]:top-6 min-[960px]:col-start-2 min-[960px]:row-span-2 min-[960px]:row-start-1 min-[960px]:self-start">
        <Export key={report ? 'checked' : 'offline'} outputs={outputs} mint={token.mint} />
      </aside>

      <div className="min-w-0 space-y-4">
        <Card title="Repairs applied" aside={repairs.length ? plural(repairs.length, 'repair') : undefined}>
          {repairs.length ? (
            <ol className="-mb-1 grid text-[13px]">
              {repairs.map((r, i) => (
                <li key={i} className="grid grid-cols-[44px_minmax(0,1fr)] gap-x-2 border-t py-2.5 first:border-t-0 first:pt-0">
                  <Code code={r.code} />
                  <div className="min-w-0">
                    <p className="font-medium text-pretty">{r.text}</p>
                    {r.detail && <p className="mt-0.5 text-[12.5px] text-pretty text-muted-foreground">{r.detail}</p>}
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-[13px] text-text-2">Nothing needed repairing: the token was already in its canonical form. The copy beside this is the same proofs, re-encoded.</p>
          )}
          <p className="mt-3.5 border-t pt-3 text-[12px] text-pretty text-muted-foreground">No proof’s secret was changed: a secret is what the mint knows a proof by, so every repair is to what’s written around it.</p>
        </Card>

        <Breakdown token={token} check={check} onCheck={onCheck} auto={auto} onAuto={onAuto} />

        {token.removed.length > 0 && (
          <Card title="Removed from the token" aside={`${plural(token.removed.length)}${removedAmount ? ` · ${num(removedAmount)} ${token.unit} at face value` : ''}`}>
            <ul className="-mb-1 grid text-[13px]">
              {token.removed.map((r, i) => (
                <li key={i} className="grid grid-cols-[44px_minmax(0,1fr)_auto] gap-x-2 border-t py-2.5 first:border-t-0 first:pt-0">
                  <Code code={r.code} />
                  <div className="min-w-0">
                    <p className="text-pretty">{r.reason}</p>
                    {r.secret !== undefined && <p className="mt-0.5 font-mono text-[11.5px] text-muted-foreground">secret {short(displayText(r.secret), 8)}</p>}
                  </div>
                  <span className="font-medium whitespace-nowrap tabular-nums">{r.amount === null ? <span className="font-normal text-muted-foreground">no amount</span> : <Amount amount={r.amount} unit={token.unit} />}</span>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {info.length > 0 && (
          <Card title="Worth knowing">
            <StatusList items={info.map((n) => ({ level: 'info' as const, text: n.text }))} />
          </Card>
        )}
      </div>

      {token.proofs.length > 0 && (
        <Collapsible className="group/raw col-span-full border-t">
          <CollapsibleTrigger className="-mx-2 flex h-12 w-[calc(100%+1rem)] items-center gap-2 rounded-[10px] px-2 text-[13px] font-medium text-text-2 transition-colors duration-100 hover:text-foreground">
            <ChevronRight className="size-3.5 transition-transform duration-150 group-data-[state=open]/raw:rotate-90 motion-reduce:transition-none" />
            Every proof
            <span className="ml-auto font-mono text-[11px] font-normal text-muted-foreground tabular-nums">{plural(token.proofs.length)}</span>
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-1 pb-4">
            <ProofRows token={token} report={report} />
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  )
}
