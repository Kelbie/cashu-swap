import { PROFILE_COUNTS, WALLETS, getWallet, walletIcon } from '../lib/wallets'
import { cn } from './ui'

interface Props {
  selected: string
  onChange: (id: string) => void
  profiles: number
  onProfilesChange: (count: number) => void
}

/** A radio drawn as a pill. The input itself is only hidden from sight, so the group keeps the
 *  browser's own behaviour: arrow keys move the choice, Tab enters and leaves it once. */
const pill =
  'inline-flex items-center rounded-full border border-pill-line font-medium whitespace-nowrap text-text-2 transition-[border-color,background-color,box-shadow,scale] duration-100 select-none ' +
  'hover:border-muted-ink hover:bg-pill hover:text-foreground active:scale-[0.97] active:bg-pill-press motion-reduce:transition-none ' +
  'peer-checked:border-foreground peer-checked:bg-pill peer-checked:text-foreground peer-checked:shadow-[0_0_0_1px_var(--fg),0_1px_2px_rgb(0_0_0/0.06)] ' +
  'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-foreground'

export function WalletSelector({ selected, onChange, profiles, onProfilesChange }: Props) {
  const wallet = getWallet(selected)

  return (
    <div className="flex w-full flex-col items-center gap-3">
      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend className="sr-only">The wallet this seed phrase is from</legend>
        <div className="flex flex-wrap justify-center gap-2">
          {WALLETS.map((w) => (
            <label key={w.id} className="relative" title={w.description}>
              <input
                type="radio"
                name="wallet"
                value={w.id}
                checked={w.id === selected}
                onChange={() => onChange(w.id)}
                className="peer sr-only"
              />
              <span className={cn(pill, 'h-10 gap-2 pr-3.5 pl-2 text-[14px]')}>
                <img
                  src={walletIcon(w)}
                  alt=""
                  width={24}
                  height={24}
                  className="size-6 flex-none rounded-[7px] object-cover shadow-[0_0_0_1px_var(--icon-ring)]"
                />
                {w.name}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {wallet.hasProfiles && (
        <fieldset className="arrive m-0 flex min-w-0 flex-wrap items-center justify-center gap-x-3 gap-y-2 border-0 p-0">
          <legend className="sr-only">How many {wallet.name} profiles to scan</legend>
          <span aria-hidden="true" className="text-[13px] text-muted-foreground">
            Profiles to scan
          </span>
          <div className="flex gap-1.5">
            {PROFILE_COUNTS.map((n) => (
              <label key={n} className="relative">
                <input
                  type="radio"
                  name="profiles"
                  value={n}
                  checked={n === profiles}
                  onChange={() => onProfilesChange(n)}
                  className="peer sr-only"
                />
                <span className={cn(pill, 'h-8 min-w-10 justify-center px-3 text-[13px] tabular-nums pointer-coarse:h-9')}>{n}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
    </div>
  )
}
