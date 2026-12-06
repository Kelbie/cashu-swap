import { expect, test } from '@playwright/test'
import { expectResponsive } from './audit'
import { openApp, setWalletTotal, SWAPS, type SwapKey } from './fixtures'

/**
 * Every screen and state, audited at every viewport in playwright.config.ts.
 * Network is blocked; state comes from seeded storage so no mint is needed.
 */

test.describe('onboarding', () => {
  test('each step fits and stays usable', async ({ page }, info) => {
    await openApp(page, { onboarded: false })
    const ctas = ['Show me how', 'Makes sense', 'One last thing']
    for (const [i, cta] of ctas.entries()) {
      await expectResponsive(page, info, `onboarding-step-${i + 1}`)
      await page.getByRole('button', { name: cta }).click()
    }
    await page.getByRole('button', { name: /Tap to reveal/ }).click()
    await expectResponsive(page, info, 'onboarding-step-4-phrase')
  })
})

test.describe('swap form', () => {
  test('first run with no providers or history', async ({ page }, info) => {
    await openApp(page, { providers: false })
    await expect(page.getByText('No swaps yet')).toBeVisible()
    await expectResponsive(page, info, 'form-first-run')
  })

  test('busy header with spare balance and history', async ({ page }, info) => {
    await openApp(page, { swaps: ['complete', 'stuck', 'paying'] })
    await page.getByRole('button', { name: 'New swap' }).click()
    await setWalletTotal(page, 1_234_567 + SWAPS.stuck.funded + SWAPS.paying.funded)
    await expect(page.getByRole('button', { name: /Spare/ })).toBeVisible()
    await expectResponsive(page, info, 'form-busy-header')
  })

  test('paste button sits inside the address field', async ({ page }) => {
    await openApp(page)
    const field = await page.getByLabel('Your Bitcoin address').boundingBox()
    const paste = await page.getByRole('button', { name: 'Paste' }).boundingBox()
    expect(field && paste).toBeTruthy()
    expect(paste!.y).toBeGreaterThanOrEqual(field!.y)
    expect(paste!.y + paste!.height).toBeLessThanOrEqual(field!.y + field!.height)
    expect(paste!.x + paste!.width).toBeLessThanOrEqual(field!.x + field!.width)
  })

  test('validation errors and custom amount', async ({ page }, info) => {
    await openApp(page)
    await page.getByRole('textbox', { name: 'Custom amount in sats' }).fill('123456789')
    await page.getByRole('button', { name: 'Get quote' }).click()
    await expect(page.getByRole('alert').first()).toBeVisible()
    await expectResponsive(page, info, 'form-errors')
  })

  test('both directions', async ({ page }, info) => {
    await openApp(page)
    await page.getByRole('button', { name: 'Switch direction' }).click()
    await page.getByLabel('Lightning invoice or address').fill('someone.with.a.long.name@wallet.example.com')
    await expectResponsive(page, info, 'form-chain-to-ln')
  })

  test('provider picker', async ({ page }, info) => {
    await openApp(page)
    await page.getByRole('button', { name: /Change/ }).click()
    await expect(page.getByRole('heading', { name: 'Choose a provider' })).toBeVisible()
    await expectResponsive(page, info, 'provider-picker')
    await page.getByRole('button', { name: 'Add by URL' }).click()
    await expectResponsive(page, info, 'provider-picker-add-url')
  })
})

const states: [SwapKey, string][] = [
  ['lnDeposit', 'Pay this Lightning invoice'],
  ['onchainDeposit', 'Before you send bitcoin'],
  ['onchainDepositAcked', 'Check the amount in your wallet'],
  ['paying', 'Swapping your sats'],
  ['stuck', 'Hit a snag'],
  ['complete', 'Delivered'],
]

test.describe('live swap', () => {
  for (const [key, marker] of states) {
    test(`state: ${key}`, async ({ page }, info) => {
      await openApp(page, { swaps: [key] })
      // Only unfinished swaps open automatically; finished ones are opened from history.
      if (key === 'complete') await page.getByRole('button', { name: /1,000,000 sats/ }).click()
      await expect(page.getByText(marker).first()).toBeVisible()
      await expectResponsive(page, info, `swap-${key}`)
    })
  }

  test('mempool.space consent prompt', async ({ page }, info) => {
    await openApp(page, { swaps: ['onchainDepositAcked'] })
    await expect(page.getByText('Watch for your payment on mempool.space?')).toBeVisible()
    await expectResponsive(page, info, 'mempool-consent')
  })

  test('mempool.space live updates', async ({ page }, info) => {
    await openApp(page, { swaps: ['onchainDepositAcked'], mempool: true })
    await expect(page.getByText('2 of 3 confirmations')).toBeVisible()
    await expect(page.getByText(/won't be credited/)).toBeVisible()
    await expectResponsive(page, info, 'mempool-live')
  })

  test('details timeline expanded', async ({ page }, info) => {
    await openApp(page, { swaps: ['complete'] })
    await page.getByRole('button', { name: /1,000,000 sats/ }).click()
    await page.getByText('Details').click()
    await expectResponsive(page, info, 'swap-details')
  })

  test('cancel confirmation dialog', async ({ page }, info) => {
    await openApp(page, { swaps: ['stuck'] })
    await page.getByRole('button', { name: 'Cancel swap' }).click()
    await expect(page.getByRole('alertdialog')).toBeVisible()
    await expectResponsive(page, info, 'confirm-dialog')
  })
})

test.describe('sheets and dialogs', () => {
  test('providers sheet, both tabs', async ({ page }, info) => {
    await openApp(page)
    await page.getByRole('button', { name: 'Providers' }).click()
    // Sheets load lazily; wait for it before measuring its slide-in.
    await expect(page.getByRole('dialog', { name: 'Providers' })).toBeVisible()
    await expectResponsive(page, info, 'providers-saved')
    await page.getByRole('tab', { name: 'Discover' }).click()
    await expectResponsive(page, info, 'providers-discover')
  })

  test('backup sheet, not backed up, phrase revealed', async ({ page }, info) => {
    await openApp(page)
    await page.getByRole('button', { name: /^Backup/ }).click()
    await expect(page.getByRole('dialog', { name: 'Backup & recovery' })).toBeVisible()
    await page.getByRole('button', { name: /Reveal 12 words/ }).click()
    await page.getByRole('button', { name: 'Use a recovery phrase instead' }).click()
    await expectResponsive(page, info, 'backup-sheet')
  })

  test('spare balance dialog', async ({ page }, info) => {
    await openApp(page)
    await setWalletTotal(page, 4_321)
    await page.getByRole('button', { name: /Spare/ }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await expectResponsive(page, info, 'spare-dialog')
  })
})
