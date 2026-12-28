/** The unit tests are written against zh-TW, and jsdom says `en-US`: every test starts in zh-TW with no stored choice,
    so one that switches the language cannot leak into the next. */
import { beforeEach } from 'vitest'
import { setLocale } from '../../src/i18n/index.ts'

// jsdom lays nothing out: no size ever changes, and it has no observer of sizes.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(async () => {
  localStorage.removeItem('yanshu.locale')
  await setLocale('zh-TW')
})
