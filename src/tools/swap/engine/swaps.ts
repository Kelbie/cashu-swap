import type { Manager, MeltOperation, MeltQuote } from '@cashu/coco-core'
import { depositNeeded, maxPayoutFor } from '@/tools/swap/lib/fees'
import { invoiceFromLightningAddress, type Destination } from '@/tools/swap/lib/destination'
import { getManager } from '@/tools/swap/lib/wallet'
import { probeProvider, type Direction, type ProviderInfo } from '@/tools/swap/lib/provider'
import { OPEN_STATUSES, useApp, type Deposit, type Swap } from '@/tools/swap/store/app'

/**
 * The swap engine. A swap is a deposit on one rail followed by a payout on the
 * other, both at the same provider. Coco owns the coins (and auto-claims paid
 * deposits); this module owns intent: which sats are destined for which
 * payout, and what to do when a payout cannot go out.
 */

const store = () => useApp.getState()
const findSwap = (id: string) => store().swaps.find((s) => s.id === id)

function errorText(err: unknown): string {
  const msg = (err instanceof Error ? err.message : String(err)).trim().replace(/[.\s]+$/, '')
  return msg.length > 160 ? `${msg.slice(0, 157)}…` : msg
}

export async function connectProvider(url: string): Promise<void> {
  const manager = await getManager()
  await manager.mint.addMint(url, { trusted: true })
}

// ---------------------------------------------------------------------------
// Quoting
// ---------------------------------------------------------------------------

export interface FeeChoice {
  feeIndex: number
  reserve: number
  blocks: number
}

export interface SwapQuote {
  direction: Direction
  provider: ProviderInfo
  payout: number
  destination: Destination
  /** Onchain payouts offer several speeds; lightning payouts have exactly one entry. */
  choices: FeeChoice[]
}

async function resolveInvoice(destination: Destination, payout: number): Promise<string> {
  if (destination.kind === 'invoice') return destination.invoice
  if (destination.kind === 'lightning-address') return invoiceFromLightningAddress(destination.address, payout)
  throw new Error('Not a lightning destination')
}

async function createMeltQuote(manager: Manager, providerUrl: string, destination: Destination, payout: number) {
  if (destination.kind === 'bitcoin-address') {
    return manager.quotes.melt.create({
      mintUrl: providerUrl,
      method: 'onchain',
      methodData: { address: destination.address, amountSats: payout },
    })
  }
  const invoice = await resolveInvoice(destination, payout)
  return manager.quotes.melt.create({ mintUrl: providerUrl, method: 'bolt11', methodData: { invoice } })
}

function choicesFrom(quote: MeltQuote): FeeChoice[] {
  if (quote.method === 'onchain') {
    return quote.fee_options
      .map((o) => ({ feeIndex: o.fee_index, reserve: o.fee_reserve.toNumber(), blocks: o.estimated_blocks }))
      .sort((a, b) => a.blocks - b.blocks)
  }
  return [{ feeIndex: 0, reserve: (quote as MeltQuote<'bolt11'>).fee_reserve.toNumber(), blocks: 0 }]
}

export async function quoteSwap(
  provider: ProviderInfo,
  direction: Direction,
  payout: number,
  destination: Destination,
): Promise<SwapQuote> {
  const manager = await getManager()
  await connectProvider(provider.url)
  const quote = await createMeltQuote(manager, provider.url, destination, payout)
  return { direction, provider, payout, destination, choices: choicesFrom(quote) }
}

// ---------------------------------------------------------------------------
// Creating swaps
// ---------------------------------------------------------------------------

async function openDeposit(manager: Manager, providerUrl: string, method: Deposit['method'], amount: number): Promise<Deposit> {
  if (method === 'bolt11') {
    const q = await manager.quotes.mint.create({ mintUrl: providerUrl, method: 'bolt11', amount })
    return { method, quoteId: q.quoteId, request: q.request, amount, expiresAt: q.expiry ? q.expiry * 1000 : null }
  }
  const q = await manager.quotes.mint.create({ mintUrl: providerUrl, method: 'onchain', unit: 'sat' })
  return { method, quoteId: q.quoteId, request: q.request, amount, expiresAt: q.expiry ? q.expiry * 1000 : null }
}

export async function startSwap(quote: SwapQuote, choice: FeeChoice): Promise<Swap> {
  const manager = await getManager()
  const { provider, direction, payout, destination } = quote
  const needed = depositNeeded(payout, choice.reserve, provider.caps.inputFeePpk)
  const deposit = await openDeposit(manager, provider.url, direction === 'ln-to-chain' ? 'bolt11' : 'onchain', needed)
  const now = Date.now()
  const swap: Swap = {
    id: crypto.randomUUID(),
    createdAt: now,
    updatedAt: now,
    direction,
    providerUrl: provider.url,
    payout,
    destination,
    targetBlocks: direction === 'ln-to-chain' ? choice.blocks : undefined,
    quotedReserve: choice.reserve,
    deposits: [deposit],
    funded: 0,
    needed,
    status: 'awaiting_deposit',
    log: [{ at: now, text: 'Swap created' }],
  }
  store().addSwap(swap)
  return swap
}

/** Send spare balance at a provider to a destination, using the same payout path as a swap. */
export async function startSpareSend(provider: ProviderInfo, destination: Destination, payout: number, choice: FeeChoice) {
  const needed = depositNeeded(payout, choice.reserve, provider.caps.inputFeePpk)
  const now = Date.now()
  const swap: Swap = {
    id: crypto.randomUUID(),
    createdAt: now,
    updatedAt: now,
    direction: destination.kind === 'bitcoin-address' ? 'ln-to-chain' : 'chain-to-ln',
    providerUrl: provider.url,
    payout,
    destination,
    targetBlocks: destination.kind === 'bitcoin-address' ? choice.blocks : undefined,
    quotedReserve: choice.reserve,
    deposits: [],
    assigned: needed,
    funded: needed,
    needed,
    status: 'awaiting_deposit',
    log: [{ at: now, text: 'Sending spare balance' }],
  }
  store().addSwap(swap)
  void tryPayout(swap.id)
  return swap
}

// ---------------------------------------------------------------------------
// Funding
// ---------------------------------------------------------------------------

async function mintedFor(manager: Manager, swap: Swap): Promise<number> {
  let total = swap.assigned ?? 0
  for (const d of swap.deposits) {
    const ops = await manager.ops.mint.listByQuote({ mintUrl: swap.providerUrl, quoteId: d.quoteId })
    for (const op of ops) if (op.state === 'finalized') total += op.amount.toNumber()
  }
  return total
}

async function refreshFunding(id: string): Promise<Swap | undefined> {
  const swap = findSwap(id)
  if (!swap) return
  const manager = await getManager()
  const funded = await mintedFor(manager, swap)
  if (funded !== swap.funded) {
    store().updateSwap(id, { funded }, `Received ${funded.toLocaleString()} sats`)
  }
  return findSwap(id)
}

/** Ask the provider for fresh deposit status (coco also polls in the background). */
export async function checkDeposits(id: string): Promise<void> {
  const swap = findSwap(id)
  if (!swap) return
  const manager = await getManager()
  await Promise.all(
    swap.deposits.map((d) =>
      manager.quotes.mint.refresh({ mintUrl: swap.providerUrl, quoteId: d.quoteId }).catch(() => undefined),
    ),
  )
  await refreshFunding(id)
  await maybePayout(id)
}

/** Top up a short swap: a fresh invoice for lightning deposits, the same address again for onchain. */
export async function topUp(id: string): Promise<void> {
  const swap = findSwap(id)
  if (!swap) return
  const shortfall = Math.max(1, swap.needed - swap.funded)
  const last = swap.deposits.at(-1)
  if (last?.method === 'onchain') {
    store().updateSwap(id, { status: 'awaiting_deposit', attention: undefined }, `Waiting for ${shortfall.toLocaleString()} more sats`)
    return
  }
  const manager = await getManager()
  const deposit = await openDeposit(manager, swap.providerUrl, 'bolt11', shortfall)
  store().updateSwap(
    id,
    { deposits: [...swap.deposits, deposit], status: 'awaiting_deposit', attention: undefined },
    `Top-up invoice for ${shortfall.toLocaleString()} sats`,
  )
}

/**
 * Replace an expired deposit request. An unpaid lightning invoice is swapped
 * out; an expired onchain address is kept (the provider still credits
 * transactions it saw before expiry) and a fresh address is added for the rest.
 */
export async function renewDeposit(id: string): Promise<void> {
  const swap = findSwap(id)
  const last = swap?.deposits.at(-1)
  if (!swap || !last) return
  const manager = await getManager()
  if (last.method === 'bolt11') {
    const deposit = await openDeposit(manager, swap.providerUrl, 'bolt11', last.amount)
    store().updateSwap(id, { deposits: [...swap.deposits.slice(0, -1), deposit] }, 'New invoice issued')
    return
  }
  const remaining = Math.max(1, swap.needed - swap.funded)
  const deposit = await openDeposit(manager, swap.providerUrl, 'onchain', remaining)
  store().updateSwap(id, { deposits: [...swap.deposits, deposit], depositAckAt: undefined }, 'New deposit address issued')
}

/** Record that the user read the onchain deposit rules for the current address. */
export function acknowledgeDepositRules(id: string): void {
  store().updateSwap(id, { depositAckAt: Date.now() })
}

// ---------------------------------------------------------------------------
// Payout
// ---------------------------------------------------------------------------

const inFlight = new Set<string>()

function pickChoice(choices: FeeChoice[], target: number | undefined, budget: number, payout: number, ppk: number) {
  const affordable = choices.filter((c) => depositNeeded(payout, c.reserve, ppk) <= budget)
  if (!affordable.length) return null
  if (target === undefined) return affordable[0]
  // Closest confirmation target to what the user picked, preferring faster on ties.
  return affordable.reduce((best, c) => (Math.abs(c.blocks - target) < Math.abs(best.blocks - target) ? c : best))
}

async function maybePayout(id: string): Promise<void> {
  const swap = findSwap(id)
  if (swap?.status === 'awaiting_deposit' && swap.funded >= swap.needed) await tryPayout(id)
}

export async function tryPayout(id: string): Promise<void> {
  if (inFlight.has(id)) return
  inFlight.add(id)
  try {
    await payout(id)
  } finally {
    inFlight.delete(id)
  }
}

async function payout(id: string): Promise<void> {
  const swap = await refreshFunding(id)
  if (!swap || !OPEN_STATUSES.includes(swap.status) || swap.status === 'paying') return
  const provider = store().providers[swap.providerUrl]
  if (!provider) {
    store().updateSwap(id, { status: 'needs_attention', attention: { kind: 'retry', message: 'This provider was removed. Add it again from Providers to finish.' } })
    return
  }
  if (swap.destination.kind === 'invoice' && swap.destination.expiresAt < Date.now() + 30_000) {
    store().updateSwap(id, {
      status: 'needs_attention',
      attention: { kind: 'new_invoice', message: 'The invoice expired before the deposit landed. Paste a fresh one to finish.' },
    })
    return
  }

  const manager = await getManager()
  const ppk = provider.caps.inputFeePpk
  let prepared: MeltOperation | null = null
  try {
    await connectProvider(swap.providerUrl)
    const quote = await createMeltQuote(manager, swap.providerUrl, swap.destination, swap.payout)
    const choices = choicesFrom(quote)
    const spendable = (await manager.wallet.balances.byMint({ mintUrls: [swap.providerUrl] }))[swap.providerUrl]?.spendable.toNumber() ?? 0
    const budget = Math.min(swap.funded, spendable)
    const choice = pickChoice(choices, swap.targetBlocks, budget, swap.payout, ppk)
    if (!choice) {
      const cheapest = Math.min(...choices.map((c) => c.reserve))
      const needed = depositNeeded(swap.payout, cheapest, ppk)
      store().updateSwap(
        id,
        {
          needed,
          status: 'needs_attention',
          attention: {
            kind: 'top_up',
            message:
              swap.funded < swap.needed
                ? `The deposit is ${(needed - swap.funded).toLocaleString()} sats short of what this payout needs.`
                : `Network fees rose. ${Math.max(0, needed - swap.funded).toLocaleString()} more sats are needed to deliver the full amount.`,
          },
        },
        swap.funded < swap.needed ? 'Deposit short' : 'Fees rose above the deposit',
      )
      return
    }

    prepared = await manager.ops.melt.prepare(
      quote.method === 'onchain' ? { quote, feeIndex: choice.feeIndex } : { quote },
    )
    store().updateSwap(id, { status: 'paying', attention: undefined, meltOperationId: prepared.id }, 'Sending payout')
    const result = await manager.ops.melt.execute(prepared.id)
    applyMeltState(id, result)
  } catch (err) {
    if (prepared) {
      // Never offer a retry while a payment might still be in flight: that could pay twice.
      const op = await manager.ops.melt.get(prepared.id).catch(() => null)
      if (op?.state === 'prepared') {
        await manager.ops.melt.cancel(op.id).catch(() => undefined)
      } else if (op && op.state !== 'rolled_back') {
        applyMeltState(id, op)
        return
      }
    }
    const message = errorText(err)
    const expired = /expired|expiry/i.test(message)
    store().updateSwap(
      id,
      {
        status: 'needs_attention',
        meltOperationId: undefined,
        attention:
          expired && swap.destination.kind === 'invoice'
            ? { kind: 'new_invoice', message: 'The invoice expired. Paste a fresh one to finish.' }
            : { kind: 'retry', message: `Payout didn't go through: ${message}. Your sats are safe.` },
      },
      `Payout failed: ${message}`,
    )
  }
}

function applyMeltState(id: string, op: MeltOperation): void {
  const swap = findSwap(id)
  if (!swap) return
  if (op.state === 'finalized') {
    const data = (op.finalizedData ?? {}) as { outpoint?: string; preimage?: string }
    store().updateSwap(
      id,
      {
        status: 'complete',
        attention: undefined,
        result: { outpoint: data.outpoint, preimage: data.preimage, feePaid: op.effectiveFee?.toNumber() },
      },
      'Delivered',
    )
  } else if (op.state === 'pending' || op.state === 'executing') {
    if (swap.status !== 'paying') store().updateSwap(id, { status: 'paying' }, 'Payout in flight')
  } else if (op.state === 'rolled_back' || op.state === 'failed') {
    store().updateSwap(
      id,
      {
        status: 'needs_attention',
        meltOperationId: undefined,
        attention: { kind: 'retry', message: "The payment didn't go through. Your sats are safe — try again." },
      },
      'Payout returned',
    )
  }
}

/** Point a stuck lightning payout at a fresh invoice, then retry. */
export async function replaceDestination(id: string, destination: Destination): Promise<void> {
  store().updateSwap(id, { destination, attention: undefined, status: 'needs_attention' }, 'Destination updated')
  await tryPayout(id)
}

/** Deliver whatever the held sats can cover instead of the original amount. */
export async function payoutWhatsThere(id: string): Promise<void> {
  const swap = findSwap(id)
  const provider = swap && store().providers[swap.providerUrl]
  if (!swap || !provider) return
  const reserve = swap.quotedReserve
  const amount = maxPayoutFor(swap.funded, reserve, provider.caps.inputFeePpk)
  store().updateSwap(id, { payout: amount, needed: swap.funded }, `Reduced payout to ${amount.toLocaleString()} sats`)
  await tryPayout(id)
}

export function cancelSwap(id: string): void {
  store().updateSwap(id, { status: 'cancelled', attention: undefined }, 'Cancelled — any received sats return to your spare balance')
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

async function refreshWalletTotal(manager: Manager) {
  const total = await manager.wallet.balances.total()
  store().setWalletTotal(total.total.toNumber())
}

function swapByDepositQuote(quoteId: string | undefined) {
  return quoteId ? store().swaps.find((s) => s.deposits.some((d) => d.quoteId === quoteId)) : undefined
}

let engine: Promise<void> | null = null

export function startEngine(): Promise<void> {
  engine ??= runEngine().catch((err) => {
    engine = null
    throw err
  })
  return engine
}

async function runEngine(): Promise<void> {
  const manager = await getManager()

  manager.on('mint-op:finalized', async ({ operation }) => {
    const swap = swapByDepositQuote(operation.quoteId)
    if (swap) {
      await refreshFunding(swap.id)
      await maybePayout(swap.id)
    }
  })
  for (const event of ['melt-op:finalized', 'melt-op:rolled-back', 'melt-op:pending'] as const) {
    manager.on(event, ({ operationId, operation }) => {
      const swap = store().swaps.find((s) => s.meltOperationId === operationId)
      if (swap) applyMeltState(swap.id, operation)
    })
  }
  for (const event of ['proofs:saved', 'proofs:deleted', 'proofs:state-changed', 'proofs:released'] as const) {
    manager.on(event, () => void refreshWalletTotal(manager))
  }

  await Promise.all(Object.values(store().providers).map((p) => connectProvider(p.url).catch(() => undefined)))
  await resumeOpenSwaps()
  await refreshWalletTotal(manager)
}

/** Reconcile every open swap with coco after a reload or crash. */
export async function resumeOpenSwaps(): Promise<void> {
  const manager = await getManager()
  for (const swap of store().swaps.filter((s) => OPEN_STATUSES.includes(s.status))) {
    try {
      await refreshFunding(swap.id)
      if (swap.meltOperationId) {
        const op = await manager.ops.melt.get(swap.meltOperationId)
        if (op && (op.state === 'pending' || op.state === 'executing')) {
          applyMeltState(swap.id, await manager.ops.melt.refresh(op.id))
          continue
        }
        if (op) applyMeltState(swap.id, op)
      }
      await maybePayout(swap.id)
    } catch {
      // Leave the swap as-is; the user can retry from the UI.
    }
  }
}

/** Seed restore from every known provider (NUT-09/13), then reconcile swaps. */
export async function restoreFromProviders(onProgress?: (url: string) => void): Promise<string[]> {
  const manager = await getManager()
  const failed: string[] = []
  for (const url of Object.keys(store().providers)) {
    onProgress?.(url)
    try {
      await manager.wallet.restore(url, { units: ['sat'] })
    } catch {
      failed.push(url)
    }
  }
  await resumeOpenSwaps()
  await refreshWalletTotal(manager)
  return failed
}

// ---------------------------------------------------------------------------
// Spare balance
// ---------------------------------------------------------------------------

/** Spendable sats at each provider that no open swap has a claim on. */
export async function spareByProvider(): Promise<Record<string, number>> {
  const manager = await getManager()
  const balances = await manager.wallet.balances.byMint()
  const open = store().swaps.filter((s) => OPEN_STATUSES.includes(s.status))
  const spare: Record<string, number> = {}
  for (const [url, b] of Object.entries(balances)) {
    const held = open.filter((s) => s.providerUrl === url).reduce((sum, s) => sum + s.funded, 0)
    const free = b.spendable.toNumber() - held
    if (free > 0) spare[url] = free
  }
  return spare
}

/**
 * Work out the largest payout `spare` can cover at a provider. Fees depend on
 * the amount, so quote once with a guess and tighten with the real reserve.
 */
export async function planSpareSend(provider: ProviderInfo, destination: Destination, spare: number) {
  const ppk = provider.caps.inputFeePpk
  const fixed = destination.kind === 'invoice' ? destination.amount : null
  let payout = fixed ?? maxPayoutFor(spare, Math.max(2, Math.ceil(spare * 0.01)), ppk)
  for (let attempt = 0; attempt < 3; attempt++) {
    if (payout <= 0) break
    const quote = await quoteSwap(provider, destination.kind === 'bitcoin-address' ? 'ln-to-chain' : 'chain-to-ln', payout, destination)
    const cheapest = quote.choices.reduce((a, b) => (b.reserve < a.reserve ? b : a))
    if (depositNeeded(payout, cheapest.reserve, ppk) <= spare) return { payout, choice: cheapest }
    if (fixed !== null) break
    payout = maxPayoutFor(spare, cheapest.reserve, ppk)
  }
  throw new Error(fixed !== null ? 'Not enough spare balance for that invoice after fees.' : 'Spare balance is too small to cover fees.')
}

/** Probe, connect and save a provider so swaps can use it. */
export async function adoptProvider(url: string): Promise<ProviderInfo> {
  const info = await probeProvider(url)
  await connectProvider(info.url)
  store().upsertProvider(info, true)
  return info
}
