import type { Page } from '@playwright/test'

/** A fixed, valid test phrase so boot never depends on generation. Never use with real funds. */
export const TEST_PHRASE = 'arctic live gadget display excess mandate sniff autumn people disorder affair horn'

const caps = (min: number, max: number) => ({
  mintBolt11: { min: 1, max },
  mintOnchain: { min, max },
  meltBolt11: { min: 1, max },
  meltOnchain: { min, max },
  confirmations: 3,
  inputFeePpk: 0,
})

export const PROVIDERS = {
  'https://mint.example-one.com': {
    url: 'https://mint.example-one.com',
    name: 'Example Mint With A Fairly Long Name',
    caps: caps(10_000, 990_000),
    checkedAt: 0,
    enabled: true,
  },
  'https://two.example.org': {
    url: 'https://two.example.org',
    name: 'Second Mint',
    caps: { ...caps(1, 495_000), inputFeePpk: 100 },
    checkedAt: 0,
    enabled: true,
  },
}

const DISCOVERED = [
  { ...PROVIDERS['https://mint.example-one.com'], recommendations: 7, rating: 5 },
  { url: 'https://three.example.net', name: 'Third', caps: caps(5_000, 2_000_000), checkedAt: 0, recommendations: 2, rating: 4 },
]

const now = Date.now()
const base = {
  createdAt: now,
  updatedAt: now,
  providerUrl: 'https://mint.example-one.com',
  quotedReserve: 1_389,
  log: [
    { at: now - 60_000, text: 'Swap created' },
    { at: now, text: 'Received 51,389 sats' },
  ],
}
const btcAddress = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'
const invoice =
  'lnbc513890n1p4dddd7pp59fdsmg5vf2g48ckzcdul4x65sf92dy4ynjv6luqdf2lpw7jlrvesdqqcqzzsxqrrsssp5daw4alhmfzy8wzjj3t0k8dr7aecy2zgtj88vptc2enauzjkdujns9qxpqysgqej8jrlrgk53adhwcvyjh6qytlud6l25gn6t9tyrqnsxh7v50rhws5pg8vgmpta3kcw0qp96zxg9skn3272fc78hwwrrg8wsfmh3zs3gqsjtx87'

/** Two payments to the onchain deposit address: one confirmed, one below the minimum and unconfirmed. */
const MEMPOOL_TXS = [
  { txid: 'aa'.repeat(32), status: { confirmed: true, block_height: 900_001 }, vout: [{ scriptpubkey_address: btcAddress, value: 600_000 }] },
  { txid: 'bb'.repeat(32), status: { confirmed: false }, vout: [{ scriptpubkey_address: btcAddress, value: 2_500 }, { value: 1_000 }] },
]

/** One swap per screen state the live view can show. */
export const SWAPS = {
  lnDeposit: {
    ...base,
    id: 'ln-deposit',
    direction: 'ln-to-chain',
    payout: 50_000,
    destination: { kind: 'bitcoin-address', address: btcAddress },
    deposits: [{ method: 'bolt11', quoteId: 'q1', request: invoice, amount: 51_389, expiresAt: now + 3_600_000 }],
    funded: 0,
    needed: 51_389,
    status: 'awaiting_deposit',
  },
  onchainDeposit: {
    ...base,
    id: 'onchain-deposit',
    direction: 'chain-to-ln',
    payout: 876_543,
    destination: { kind: 'lightning-address', address: 'someone.with.a.long.name@wallet.example.com' },
    deposits: [{ method: 'onchain', quoteId: 'q2', request: btcAddress, amount: 885_400, expiresAt: now + 3_600_000 }],
    funded: 0,
    needed: 885_400,
    status: 'awaiting_deposit',
  },
  onchainDepositAcked: {
    ...base,
    id: 'onchain-acked',
    direction: 'chain-to-ln',
    payout: 876_543,
    destination: { kind: 'lightning-address', address: 'someone.with.a.long.name@wallet.example.com' },
    deposits: [{ method: 'onchain', quoteId: 'q3', request: btcAddress, amount: 885_400, expiresAt: now + 3_600_000 }],
    funded: 100_000,
    needed: 885_400,
    depositAckAt: now,
    status: 'awaiting_deposit',
  },
  paying: {
    ...base,
    id: 'paying',
    direction: 'ln-to-chain',
    payout: 250_000,
    destination: { kind: 'bitcoin-address', address: btcAddress },
    deposits: [],
    funded: 252_000,
    needed: 252_000,
    status: 'paying',
  },
  stuck: {
    ...base,
    id: 'stuck',
    direction: 'chain-to-ln',
    payout: 25_000,
    destination: { kind: 'invoice', invoice, amount: 25_000, expiresAt: now + 3_600_000 },
    deposits: [],
    funded: 25_250,
    needed: 25_250,
    status: 'needs_attention',
    attention: { kind: 'retry', message: "Payout didn't go through: no route found to the destination node. Your sats are safe." },
  },
  complete: {
    ...base,
    id: 'complete',
    direction: 'ln-to-chain',
    payout: 1_000_000,
    destination: { kind: 'bitcoin-address', address: btcAddress },
    deposits: [],
    funded: 1_001_400,
    needed: 1_001_400,
    status: 'complete',
    result: { outpoint: `${'ab'.repeat(32)}:0`, feePaid: 1_001 },
  },
} as const

export type SwapKey = keyof typeof SWAPS

interface Seed {
  /** Consent for mempool.space lookups; when true, its API is mocked with MEMPOOL_TXS. */
  mempool?: boolean | null
  onboarded?: boolean
  backedUp?: boolean
  providers?: boolean
  swaps?: SwapKey[]
}

/**
 * Block everything off-box (mints, relays, icons) so layout is deterministic,
 * then seed the persisted stores before the app boots.
 */
export async function openApp(page: Page, seed: Seed = {}) {
  // Everything except the app's own origin (dev server, container or deployment).
  const appOrigin = new URL(process.env.BASE_URL ?? 'http://localhost').origin
  await page.route(
    (url) => url.protocol.startsWith('http') && url.origin !== appOrigin && url.hostname !== 'localhost',
    (route) => route.abort(),
  )
  await page.routeWebSocket(/^wss?:\/\/(?!localhost)/, (ws) => ws.close())
  // Registered after the block-all route, so it takes precedence for mempool.space only.
  await page.route(/^https:\/\/mempool\.space\/api\//, (route) => {
    const url = route.request().url()
    if (url.endsWith('/blocks/tip/height')) return route.fulfill({ json: 900_002 })
    return route.fulfill({ json: MEMPOOL_TXS })
  })
  const state = {
    state: {
      onboarded: seed.onboarded ?? true,
      backedUpAt: seed.backedUp ? now : null,
      fileBackupAt: null,
      mempoolUpdates: seed.mempool ?? null,
      providers: seed.providers === false ? {} : PROVIDERS,
      pinnedProvider: null,
      swaps: (seed.swaps ?? []).map((k) => SWAPS[k]),
    },
    version: 1,
  }
  const discovery = { state: { found: DISCOVERED, checkedAt: now }, version: 0 }
  await page.addInitScript(
    ([phrase, s, d]) => {
      if (sessionStorage.getItem('seeded')) return
      sessionStorage.setItem('seeded', '1')
      localStorage.setItem('cashew-flip.phrase', phrase)
      localStorage.setItem('cashew-flip.state', s)
      localStorage.setItem('cashew-flip.discovery', d)
    },
    [TEST_PHRASE, JSON.stringify(state), JSON.stringify(discovery)] as const,
  )
  await page.goto('/')
  // Boot finishes when the skeleton gives way to real content.
  await page.locator('[aria-label="Loading wallet"]').waitFor({ state: 'detached', timeout: 20_000 })
}

/** Set the live (unpersisted) wallet total so the spare pill renders. */
export async function setWalletTotal(page: Page, sats: number) {
  await page.evaluate(async (n) => {
    const mod = await import('/src/store/app.ts' as string)
    mod.useApp.getState().setWalletTotal(n)
  }, sats)
}
