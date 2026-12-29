/** HEIC on its way to a JPEG (lib/heic.ts), without the decoder itself: that is for tests/e2e/heic.spec.ts. */
import { createPinia, setActivePinia } from 'pinia'
import { readFileSync } from 'node:fs'
import { crc32, inflateSync } from 'node:zlib'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Decoder } from '../../src/lib/noDecoder.ts'
import type { Task } from '../../src/workers/heic.worker.ts'
import { fakeFetch, file, Reply } from './samples.ts'

const box = (kinds: string, name = 'ftyp') => {
  const size = 8 + kinds.length
  return new Blob([new Uint8Array([0, 0, 0, size]), name, kinds, 'more bytes, heic'])
}

const sample = (name: string) => readFileSync(`tests/media/${name}`)

/** What the stand-in for the worker says, and what it was given. */
let answers: (Blob | null | 'dies' | 'waits')[] = []
let tasks: Task[] = []
let ended = 0
class Stand {
  onmessage = (_: { data: Blob | null }) => {}
  onerror = () => {}
  postMessage(task: Task) {
    tasks.push(task)
    const answer = answers.shift()
    if (answer === 'waits') return
    queueMicrotask(() => (answer === 'dies' ? this.onerror() : this.onmessage({ data: answer ?? null })))
  }
  terminate() {
    ended++
  }
}
const JPEG = new Blob(['jpeg'], { type: 'image/jpeg' })
const HEIC = box('heic\0\0\0\0mif1heic')

/** The page as it is built with or without a decoder, in a browser that reads HEIC itself or not. */
async function page({ decoder, itself }: { decoder: boolean; itself: boolean }) {
  vi.resetModules()
  vi.doMock('#heic-decoder', () => ({ default: decoder ? ({ script: '/assets/libheif-1.js', wasm: '/assets/libheif-1.wasm', notice: '/assets/libheif-1.txt' } satisfies Decoder) : null }))
  vi.stubGlobal('createImageBitmap', () => (itself ? Promise.resolve({ close: () => {} }) : Promise.reject(new Error())))
  setActivePinia(createPinia())
  const [heic, pictures, { useOutbox }] = await Promise.all([import('../../src/lib/heic.ts'), import('../../src/lib/pictures.ts'), import('../../src/stores/outbox.ts')])
  return { ...heic, ...pictures, useOutbox }
}

beforeEach(() => {
  vi.stubGlobal('Worker', Stand)
  answers = []
  tasks = []
  ended = 0
})

describe('a HEIC', () => {
  it('is known by what its first box says it can be read as', async () => {
    const { isHeic } = await page({ decoder: false, itself: false })
    const known = await Promise.all([box('heic\0\0\0\0'), box('mif1\0\0\0\0mif1heic'), box('msf1\0\0\0\0hevcheis')].map(isHeic))
    // AVIF; a version that reads like a kind; behind the box; another box; a video; nothing.
    const other = await Promise.all([box('avif\0\0\0\0mif1avif'), box('mif1heicmif1'), box('mif1\0\0\0\0'), box('heic', 'free'), box('isom\0\0\0\0mp42'), new Blob([])].map(isHeic))
    expect([known, other]).toEqual([Array(3).fill(true), Array(6).fill(false)])
    for (const name of ['photo.heic', 'clear.heic']) expect(await isHeic(new Blob([sample(name)]))).toBe(true)
    expect(await isHeic(new Blob([sample('hevc.mp4')]))).toBe(false)
  })

  it('is turned by the decoder, whose bytes are fetched once, and each by a worker of its own', async () => {
    const { calls } = fakeFetch({ 'GET /assets/libheif-1.wasm': () => 'wasm' })
    const { jpegOf } = await page({ decoder: true, itself: false })
    expect(calls).toHaveLength(0)
    answers = [JPEG, JPEG]
    expect(await Promise.all([jpegOf(HEIC), jpegOf(HEIC)])).toEqual([JPEG, JPEG])
    expect([calls.length, ended, tasks.map(({ decoder }) => decoder?.script)]).toEqual([1, 2, Array(2).fill('http://localhost:3000/assets/libheif-1.js')])
  })

  it('is left to a browser that reads it: no decoder is fetched, and none is needed', async () => {
    const { calls } = fakeFetch({})
    for (const decoder of [true, false]) {
      const { jpegOf } = await page({ decoder, itself: true })
      answers = [JPEG]
      expect(await jpegOf(HEIC)).toBe(JPEG)
    }
    expect([calls.length, tasks.map(({ decoder }) => decoder)]).toEqual([0, [null, null]])
  })

  it('stays what it is where nobody reads it: no worker, no request', async () => {
    const { calls } = fakeFetch({})
    const { jpegOf } = await page({ decoder: false, itself: false })
    await expect(jpegOf(HEIC)).rejects.toThrow()
    expect([calls.length, tasks.length]).toEqual([0, 0])
  })

  it('fails alone: refused, a worker that died, one that never ends, a decoder that did not come, too large', async () => {
    let status = 503
    fakeFetch({ 'GET /assets/libheif-1.wasm': () => (status === 200 ? 'wasm' : new Reply(status, {})) })
    const { jpegOf } = await page({ decoder: true, itself: false })
    await expect(jpegOf(HEIC)).rejects.toThrow('503')
    status = 200
    const huge = box('heic\0\0\0\0')
    Object.defineProperty(huge, 'size', { value: 30 * 1024 * 1024 + 1 })
    await expect(jpegOf(huge)).rejects.toThrow(RangeError)
    expect(tasks).toHaveLength(0)
    vi.useFakeTimers()
    answers = [null, 'dies', 'waits', JPEG]
    const four = [HEIC, HEIC, HEIC, HEIC].map((one) => jpegOf(one).catch(() => 'failed'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await Promise.all(four)).toEqual(['failed', 'failed', 'failed', JPEG])
    expect(ended).toBe(4)
    vi.useRealTimers()
  })

  it('has a preview where the page can turn it; without a decoder the browser is asked first', async () => {
    const heic = file({ picture: 'image/heic' })
    const seen = async (built: Parameters<typeof page>[0]) => {
      const { hasPreview } = await page(built)
      const first = hasPreview(heic)
      await new Promise((resolve) => setTimeout(resolve))
      return [first, hasPreview(heic)]
    }
    expect(await seen({ decoder: true, itself: false })).toEqual([true, true])
    expect(await seen({ decoder: false, itself: true })).toEqual([false, true])
    expect(await seen({ decoder: false, itself: false })).toEqual([false, false])
  })

  it('is named in the choice of a file only where the decoder of the page reads it', async () => {
    const seen = async (built: Parameters<typeof page>[0]) => {
      const { byDecoder } = await page(built)
      const first = byDecoder()
      await new Promise((resolve) => setTimeout(resolve))
      return [first, byDecoder()]
    }
    expect(await seen({ decoder: true, itself: false })).toEqual([false, true])
    expect(await seen({ decoder: true, itself: true })).toEqual([false, false])
    expect(await seen({ decoder: false, itself: false })).toEqual([false, false])
  })
})

describe('an attached HEIC', () => {
  const HELP = { film_zh: null, film_en: null, file_max_mb: 50, files_per_message: 10, file_ttl_hours: 24 }
  const heic = (name: string) => new File([HEIC], name, { type: 'image/heic' })

  it('is in the box at once and becomes a JPEG there; what cannot is left alone', async () => {
    fakeFetch({ 'GET /help': () => HELP, 'GET /assets/libheif-1.wasm': () => 'wasm' })
    const { useOutbox } = await page({ decoder: true, itself: false })
    const outbox = useOutbox()
    answers = [JPEG, null]
    expect(await outbox.attach('g:g-1', [heic('IMG.v2.HEIC'), heic('no'), new File(['x'], 'IMG.v2.jpg')])).toBe(3)
    const { items } = outbox.parcel('g:g-1')
    expect(items.map(({ name, turning }) => [name, turning])).toEqual([['IMG.v2.HEIC', true], ['no', true], ['IMG.v2.jpg', false]])
    await vi.waitFor(() => expect(items.some(({ turning }) => turning)).toBe(false))
    expect(items.map(({ name, file }) => [name, file.name, file.type])).toEqual([['IMG.v2-2.jpg', 'IMG.v2-2.jpg', 'image/jpeg'], ['no', 'no', 'image/heic'], ['IMG.v2.jpg', 'IMG.v2.jpg', '']])
  })
})

describe('pixels with their colour profile', () => {
  it('are a PNG that says what they were', async () => {
    const { wrapped } = await import('../../src/lib/wrapped.ts')
    const [width, height] = [200, 130]
    const pixels = Uint8ClampedArray.from({ length: width * height * 4 }, (_, at) => (at * 7) % 251)
    const profile = new Uint8Array(3000).map((_, at) => at % 13)
    const png = Buffer.from(await ((await wrapped(profile))(pixels, width, height) as Blob).arrayBuffer())
    expect(png.subarray(0, 8).toString('latin1')).toBe('\x89PNG\r\n\x1a\n')
    const parts = new Map<string, Buffer>()
    for (let at = 8; at < png.length; ) {
      const size = png.readUInt32BE(at)
      expect(png.readUInt32BE(at + 8 + size)).toBe(crc32(png.subarray(at + 4, at + 8 + size)))
      parts.set(png.toString('latin1', at + 4, at + 8), png.subarray(at + 8, at + 8 + size))
      at += 12 + size
    }
    expect([...parts.keys()]).toEqual(['IHDR', 'iCCP', 'IDAT', 'IEND'])
    expect([parts.get('IHDR')!.readUInt32BE(0), parts.get('IHDR')!.readUInt32BE(4)]).toEqual([width, height])
    expect(inflateSync(parts.get('iCCP')!.subarray(3)).equals(Buffer.from(profile))).toBe(true)
    const rows = inflateSync(parts.get('IDAT')!)
    for (let y = 0; y < height; y++) {
      expect(rows[y * (width * 4 + 1)]).toBe(0)
      expect(rows.subarray(y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1)).equals(Buffer.from(pixels.subarray(y * width * 4, (y + 1) * width * 4)))).toBe(true)
    }
  })
})
