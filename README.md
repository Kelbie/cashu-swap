# Cashu Suite (`cashu.kelbie.dev`)

Four browser-only Cashu tools in one static app — no backend, talking directly to Cashu mints, Nostr relays, and (when opted in) mempool.space:

- **Swap (`/swap`)** — swap sats between Lightning and on-chain Bitcoin via NUT-23 / NUT-30 mints.
- **Debug (`/debug`)** — inspect Cashu payment requests (NUT-18 / NUT-26), tokens (V3 / V4), BIP-321 URIs, BOLT-11 invoices, LNURLs, and mint info.
- **Recover (`/recover`, legacy `/restore`)** — restore unspent Cashu proofs from a BIP-39 seed phrase (NUT-09 / NUT-13).
- **Token (`/token`, legacy `#/clean-token`)** — clean, repair, inspect, and re-encode damaged Cashu tokens.

## Development

```sh
bun install
bun run dev          # http://localhost:5173
bun run build        # static site in dist/
bun test             # unit tests (src/)
bun run lint         # oxlint
bun run test:mobile  # Playwright responsive suite (e2e/)
```

The responsive suite renders screens at 320, 375, 390, 412, and 768px touch viewports plus 1280px desktop with mocked storage (`SHOTS=1` saves screenshots to `test-results/shots/`).

## Swap architecture

A swap is a deposit on one rail and a payout on the other at the same provider. The user deposits (pays a BOLT-11 invoice or sends to an on-chain address), the mint issues ecash, and the app melts it to the destination (NUT-23 BOLT-11 or NUT-30 on-chain).

- **Coins vs. intent.** [coco](https://github.com/cashubtc/coco) owns proofs in IndexedDB and auto-claims paid deposits. The zustand store (`src/tools/swap/store/app.ts`) owns swap intent, holding funds reserved by open swaps out of the visible **spare balance**.
- **Deposit sizing.** `depositNeeded` (`src/tools/swap/lib/fees.ts`) covers the quoted routing/mining reserve plus worst-case NUT-02 input fees; unused reserve returns as change to spare balance.
- **Limits & retry.** Amounts are checked against NUT-04/05 min/max before creating a deposit address. Failed payouts move to `needs_attention` with sats reserved so the user can retry, paste a fresh invoice, top up, or send what is funded.
- **Providers** are mints offering both BOLT-11 and on-chain mint/melt in sats with NUT-20, discovered via NIP-87 on Nostr (kinds 38172 / 38000) or added by URL.
- **Backup & entropy.** Coins derive deterministically from a 12-word BIP-39 phrase (NUT-13) generated via `@noble/hashes` `randomBytes` with native `crypto.getRandomValues` self-tests (`src/tools/swap/lib/entropy.ts`). **Rescan providers** runs NUT-09 restore across known providers.
- **mempool.space (opt-in).** On Bitcoin → Lightning deposits, the app asks before querying mempool.space and remembers the user's choice.

## Deploy (Railway)

`railway.json` builds the `Dockerfile`: Bun installs from `bun.lock` and runs `bun run build`, then `caddy:2-alpine` serves `dist/` on `$PORT` with brotli/gzip precompression, `immutable` caching for `/assets/*`, `no-cache` for the HTML shell, `/restore` → `/recover` 301, and strict security headers (`Caddyfile`).
