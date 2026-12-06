import type { WalletModule } from './types'
import { cashuMe } from './cashu-me'
import { sovran } from './sovran'
import { minibits } from './minibits'
import { macadamia } from './macadamia'
import { enuts } from './enuts'

export type { WalletModule, RestoreParams } from './types'

/** In the order they're offered. */
export const WALLETS: WalletModule[] = [sovran, cashuMe, minibits, enuts, macadamia]

export const DEFAULT_WALLET_ID = 'cashu-me'

/** How many profiles (account indexes from 0) to scan, for a wallet that has them. */
export const PROFILE_COUNTS = [1, 3, 5, 10]
export const DEFAULT_PROFILE_COUNT = 3

export function getWallet(id: string): WalletModule {
  const w = WALLETS.find((w) => w.id === id)
  if (!w) throw new Error(`Unknown wallet: ${id}`)
  return w
}

/** Where a wallet's bundled icon is served from. */
export function walletIcon(wallet: WalletModule): string {
  return `/icons/${wallet.icon}`
}
