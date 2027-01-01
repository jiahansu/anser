import { defineConfig } from '@playwright/test'
import { beforeBrowsers, isWhole } from './scripts/mac-browsers.ts'

if (process.argv.includes('test')) beforeBrowsers(isWhole(process.argv.slice(process.argv.indexOf('test') + 1)), 'npm run test:e2e:linux')

const port = Number(process.env.E2E_PORT ?? 4731)

/** `E2E_BROWSER=webkit`: Safari's engine, for the specs written for both: group-picture, heic, chat and mentions. */
const webkit = process.env.E2E_BROWSER === 'webkit'

/** Every flow runs at every width; the build under test is the production one, with the mock behind it. The specs are
    written in zh-TW, and the browser's language is what picks the page's: these four stay Chinese. */
const widths = {
  desktop: { viewport: { width: 1440, height: 900 } },
  tablet: { viewport: { width: 768, height: 1024 } },
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  small: { viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true },
}
/** English: every screen once more, and the flows under `tests/e2e/en`. No zh-TW spec ever runs here: where it would
    pass, it would prove nothing. */
const english = { 'desktop-en': widths.desktop, 'phone-en': widths.phone, 'small-en': widths.small }
/** Simplified Chinese: the screens marked `@cn`, and the flows under `tests/e2e/zh-CN`. The zh-TW specs hold the rest: the
    two differ in their texts and in nothing else. */
const simplified = { 'desktop-cn': widths.desktop, 'phone-cn': widths.phone, 'small-cn': widths.small }

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // The machines of GitHub are small and slow: one test per processor, and more patience.
  workers: process.env.CI ? '100%' : 8,
  timeout: process.env.CI ? 60_000 : 20_000,
  expect: { timeout: process.env.CI ? 15_000 : 5_000 },
  reporter: [['list', { printSteps: false }]],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    browserName: webkit ? 'webkit' : 'chromium',
    locale: 'zh-TW',
    timezoneId: 'Asia/Taipei',
    trace: 'retain-on-failure',
    // No name of another host leads anywhere: a test that asks one fails, and asks nobody.
    // WebKit has no such switch; `outside request` of app.ts still fails the test.
    launchOptions: webkit ? {} : { args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] },
  },
  projects: [
    ...Object.entries(widths).map(([name, use]) => ({ name, use, testIgnore: /\/e2e\/(en|zh-CN)\// })),
    ...Object.entries(english).map(([name, use]) => ({ name, use: { ...use, locale: 'en-US' }, testMatch: [/screens\.spec\.ts$/, /\/e2e\/en\/.*\.spec\.ts$/] })),
    ...Object.entries(simplified).map(([name, use]) => ({ name, use: { ...use, locale: 'zh-CN' }, testMatch: [/screens\.spec\.ts$/, /\/e2e\/zh-CN\/.*\.spec\.ts$/], grep: /@cn\b|zh-CN\// })),
  ],
  webServer: {
    command: `npm run build:bundle -- --logLevel warn && npm run preview:mock -- --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
