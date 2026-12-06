import { defineConfig } from '@playwright/test'

const PORT = 5199
/** Point at a deployed or containerised build instead of the dev server: BASE_URL=http://localhost:8089 */
const external = process.env.BASE_URL

/**
 * Mobile UX responsiveness suite. Every scenario in e2e/ runs at each of these
 * sizes; touch projects also enforce touch-target and iOS input-zoom rules.
 */
const touch = { isMobile: true, hasTouch: true, deviceScaleFactor: 2 }

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  reporter: [['list']],
  use: {
    baseURL: external ?? `http://localhost:${PORT}`,
    browserName: 'chromium',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'small-phone-320', use: { ...touch, viewport: { width: 320, height: 568 } } },
    { name: 'iphone-se-375', use: { ...touch, viewport: { width: 375, height: 667 } } },
    { name: 'iphone-14-390', use: { ...touch, viewport: { width: 390, height: 844 } } },
    { name: 'pixel-7-412', use: { ...touch, viewport: { width: 412, height: 915 } } },
    { name: 'ipad-mini-768', use: { ...touch, viewport: { width: 768, height: 1024 } } },
    { name: 'desktop-1280', use: { viewport: { width: 1280, height: 800 } } },
  ],
  webServer: external
    ? undefined
    : {
    command: `bun run dev --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: true,
    timeout: 60_000,
  },
})
