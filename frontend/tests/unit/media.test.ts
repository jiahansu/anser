/** Videos and sounds of messages: `lib/media.ts` and the player of a file card. What browsers make of real ones: e2e/media.spec.ts. */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import FileCard from '../../src/components/FileCard.vue'
import { i18n } from '../../src/i18n/index.ts'
import { playTime } from '../../src/lib/format.ts'
import { canPlay, hearOnly, refused } from '../../src/lib/media.ts'
import { fakeFetch, file, Reply } from './samples.ts'

const HEVC = 'video/mp4; codecs="hvc1.1.6.L60.B0"'
const soon = new Date(Date.now() + 3_600_000).toISOString()
let app: ReturnType<typeof createApp> | undefined
function card(play: { type: string; seconds: number | null } | null): HTMLElement {
  const root = document.body.appendChild(document.createElement('div'))
  app = createApp(FileCard, { file: file({ id: 'f-9', name: 'demo.mp4', size: 2048, expires_at: soon, play }) })
  app.use(createPinia()).use(i18n).mount(root)
  return root
}

beforeEach(() => {
  setActivePinia(createPinia())
  // jsdom has no player. This one stands in for a browser without HEVC and AVI.
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation((type) => (/hvc1|msvideo|quicktime/.test(type) ? '' : 'maybe'))
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
})
afterEach(() => {
  app?.unmount()
  app = undefined
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('what this browser plays', () => {
  it('is asked of the browser with the codecs; of a QuickTime file as of an MP4', () => {
    const says = (type: string) => canPlay({ type, seconds: null })
    expect([says('video/mp4'), says(HEVC), says('video/x-msvideo'), says('video/quicktime'), says('video/quicktime; codecs="hvc1.1.6.L60.B0"'), says('audio/mpeg')]).toEqual([true, false, false, true, false, true])
  })

  it('a failure is the hub’s refusal, the network, or else the file', async () => {
    let answer: () => unknown = () => new Reply(410, { error: { code: 'FILE_EXPIRED', status: 'deleted' } })
    const { calls } = fakeFetch({ 'GET /files/f-9/play': () => answer() })
    expect((await refused('f-9'))?.code).toBe('FILE_EXPIRED')
    answer = () => new Reply(206, 'x')
    expect(await refused('f-9')).toBeNull()
    expect(calls.length).toBe(2)
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('no way')))
    expect((await refused('f-9'))?.code).toBe('NETWORK')
    vi.unstubAllGlobals()
  })

  it('one is heard at a time', () => {
    const [first, second] = [document.createElement('audio'), document.createElement('video')]
    const paused = vi.spyOn(first, 'pause')
    hearOnly(first)
    hearOnly(first)
    expect(paused).not.toHaveBeenCalled()
    hearOnly(second)
    expect(paused).toHaveBeenCalledOnce()
  })
})

it('the length of a video or a sound', () => {
  expect([0, 4, 75, 600, 3723].map(playTime)).toEqual(['0:00', '0:04', '1:15', '10:00', '1:02:03'])
})

describe('a file card', () => {
  it('a video is a button until it is pressed, then a player with a name', async () => {
    const root = card({ type: 'video/mp4', seconds: 75 })
    expect(root.textContent).toContain('1:15，2 KB')
    expect(root.querySelector('video')).toBeNull()
    root.querySelector<HTMLButtonElement>('[aria-label="播放 demo.mp4"]')!.click()
    await nextTick()
    const player = root.querySelector('video')!
    expect([player.getAttribute('src'), player.controls, player.getAttribute('aria-label')]).toEqual(['/api/files/f-9/play', true, 'demo.mp4'])
    expect(document.activeElement).toBe(player)
    expect(root.querySelector('a[download]')).not.toBeNull()
  })

  it('a sound has its controls at once and fetches nothing', () => {
    const player = card({ type: 'audio/mpeg', seconds: null }).querySelector('audio')!
    expect([player.controls, player.getAttribute('preload'), player.hasAttribute('autoplay')]).toEqual([true, 'none', false])
  })

  it('what the browser cannot play, and what is no video at all, is a file to download', () => {
    for (const play of [{ type: HEVC, seconds: 4 }, null]) {
      const root = card(play)
      expect([!!root.querySelector('button.screen, video, audio'), !!root.querySelector('a[download]'), root.textContent!.includes('這個瀏覽器無法播放，請下載。')]).toEqual([false, true, !!play])
      app!.unmount()
    }
  })
})
