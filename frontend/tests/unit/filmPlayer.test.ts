/** The video of the help page when the page's language changes under it; everything else about it: `tests/e2e/help.spec.ts`.
    jsdom loads no frame. */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import FilmPlayer from '../../src/components/FilmPlayer.vue'
import { setLocale, type Film } from '../../src/i18n/index.ts'

let app: App
let root: HTMLElement
const frame = () => root.querySelector('iframe')
const buttons = () => [...root.querySelectorAll('button')].map((button) => button.textContent!.trim())
async function press(name: string): Promise<void> {
  const button = [...root.querySelectorAll('button')].find((item) => item.textContent!.trim() === name)!
  button.click()
  await nextTick()
  await nextTick()
}
function show(films: Record<Film, string | null>): void {
  app = createApp(FilmPlayer, { films })
  app.mount(root)
}

beforeEach(() => {
  root = document.body.appendChild(document.createElement('div'))
})
afterEach(() => {
  app.unmount()
  root.remove()
})

it('a new language brings the still of its own video: what played ends, and nothing starts by itself', async () => {
  show({ zh: 'film-zh-111', en: 'film-en-111' })
  await press('播放影片')
  expect(frame()!.getAttribute('src')).toContain('/embed/film-zh-111?')
  await setLocale('en')
  await nextTick()
  expect(frame()).toBeNull()
  expect(buttons()).toEqual(['Play the video', 'Switch to the Chinese version'])
  expect(root.querySelector('a')!.href).toBe('https://youtu.be/film-en-111')

  // Asked for the other one first: "the other" would now be the page's own.
  await press('Switch to the Chinese version')
  expect(buttons()).toEqual(['Play the Chinese version', 'Switch to the English version'])
  await setLocale('zh-TW')
  await nextTick()
  expect(buttons()).toEqual(['播放影片', '改看英文版'])
})

it('with one video only, the words around it follow the language', async () => {
  show({ zh: 'film-zh-111', en: null })
  expect(buttons()).toEqual(['播放影片'])
  await setLocale('en')
  await nextTick()
  expect(buttons()).toEqual(['Play the Chinese version'])
  expect(root.textContent).toContain('So far there is only a Chinese version.')
  await press('Play the Chinese version')
  const asked = new URL(frame()!.src)
  expect([asked.pathname, asked.searchParams.get('hl'), asked.searchParams.get('cc_lang_pref')]).toEqual(['/embed/film-zh-111', 'en', 'zh-TW'])
})

it('Simplified Chinese has the Chinese video and asks for subtitles of its own', async () => {
  const asked = () => {
    const { pathname, searchParams } = new URL(frame()!.src)
    return [pathname, searchParams.get('hl'), searchParams.get('cc_lang_pref')]
  }
  await setLocale('zh-CN')
  show({ zh: 'film-zh-111', en: 'film-en-111' })
  expect(buttons()).toEqual(['播放视频', '改看英文版'])
  await press('播放视频')
  expect(asked()).toEqual(['/embed/film-zh-111', 'zh-CN', 'zh-CN'])
  await press('改看英文版')
  await press('播放英文版')
  expect(asked()).toEqual(['/embed/film-en-111', 'zh-CN', 'en'])
})
