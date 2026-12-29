/** Files on their way from the message box: `stores/outbox.ts` and what it stands on. */
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../src/api/client.ts'
import type { HelpOut, MessageOut } from '../../src/api/types.ts'
import { dropped } from '../../src/lib/drop.ts'
import { Away, hasPreview, hasThumb, pictureOf } from '../../src/lib/pictures.ts'
import { useDrafts } from '../../src/stores/drafts.ts'
import { useOutbox } from '../../src/stores/outbox.ts'
import { useThreads } from '../../src/stores/threads.ts'
import { fakeFetch, file, message, Reply } from './samples.ts'

const KEY = 'g:g-1'
const MB = 1024 * 1024
const HELP: HelpOut = { film_zh: null, film_en: null, file_max_mb: 50, files_per_message: 10, file_ttl_hours: 24 }
const some = (name: string, size = 3, type = '') => {
  const made = new File(['x'.repeat(Math.min(size, 10))], name, { type })
  Object.defineProperty(made, 'size', { value: size })
  return made
}

/** What the stand-in for the browser's uploader does with the next ones: a status, or never an answer. */
let answers: (number | 'busy' | 'lost' | 'waits')[] = []
let puts: { url: string; name: string; abort(): void }[] = []
class Uploader {
  upload = { onprogress: (_: { loaded: number }) => {} }
  status = 0
  responseText = ''
  onload = () => {}
  onerror = () => {}
  onabort = () => {}
  onloadend = () => {}
  #url = ''
  open(method: string, url: string) {
    expect(method).toBe('PUT')
    this.#url = url
  }
  setRequestHeader(name: string, value: string) {
    expect([name, value]).toEqual(['Content-Type', 'application/octet-stream'])
  }
  abort() {
    this.onabort()
    this.onloadend()
  }
  send(body: File) {
    puts.push({ url: this.#url, name: body.name, abort: () => this.abort() })
    const answer = answers.shift() ?? 201
    if (answer === 'waits') return
    queueMicrotask(() => {
      this.upload.onprogress({ loaded: body.size })
      if (answer === 'lost') this.onerror()
      else {
        this.status = answer === 'busy' ? 409 : answer
        this.responseText = answer === 201 ? '{}' : JSON.stringify({ error: { code: answer === 'busy' ? 'LINK_BUSY' : answer === 404 ? 'LINK_INVALID' : 'SIZE_MISMATCH' } })
        this.onload()
      }
      this.onloadend()
    })
  }
}

let ids = 0
/** What the page said of each file. */
let told: unknown[] = []
const announced = (_: URL, body: unknown) => told.push(body) && new Reply(201, { id: `f-${++ids}`, upload_url: `/files/up/t${ids}` })
const hub = (routes: Parameters<typeof fakeFetch>[0] = {}) => fakeFetch({ 'GET /help': () => HELP, 'POST /files': announced, 'DELETE /files/f-1': () => undefined, 'DELETE /files/f-2': () => undefined, 'DELETE /files/f-3': () => undefined, ...routes })
const messagesFor = (list: string[], text = ''): MessageOut[] => list.map((id, n) => message({ kind: 'file', mine: true, text: n ? '' : text, file: file({ id, name: id }) }))

beforeEach(() => {
  setActivePinia(createPinia())
  vi.stubGlobal('XMLHttpRequest', Uploader)
  // Like most browsers this one does not read HEIC: tests/unit/heic.test.ts.
  vi.stubGlobal('createImageBitmap', () => Promise.reject(new Error()))
  answers = []
  puts = []
  ids = 0
  told = []
})

describe('attached files', () => {
  it('are held against the numbers of the server, and what is left out is named with its reason', async () => {
    hub()
    const outbox = useOutbox()
    expect(await outbox.attach(KEY, [some('a.txt'), some('empty.txt', 0), some('film.mov', 50 * MB + 1), some('just.bin', 50 * MB)], ['photos'])).toBe(2)
    const box = outbox.parcel(KEY)
    expect(box.items.map(({ name }) => name)).toEqual(['a.txt', 'just.bin'])
    expect(box.refused).toEqual([
      { why: 'folder', names: ['photos'] },
      { why: 'empty', names: ['empty.txt'] },
      { why: 'large', names: ['film.mov'] },
    ])
    expect(await outbox.attach(KEY, Array.from({ length: 9 }, (_, n) => some(`${n}.txt`)))).toBe(8)
    expect([box.items.length, box.refused]).toEqual([10, [{ why: 'many', names: ['8.txt'] }]])
    // Each chat has its own.
    expect(outbox.parcel('d:a-1').items).toEqual([])
  })

  it('go to the server unchecked when its numbers cannot be had', async () => {
    hub({ 'GET /help': () => new Reply(503, { error: { code: 'UNAVAILABLE' } }) })
    expect(await useOutbox().attach(KEY, [some('film.mov', 90 * MB)])).toBe(1)
  })

  it('never have the same name twice: a screenshot is always called image.png', async () => {
    hub()
    const outbox = useOutbox()
    await outbox.attach(KEY, [some('image.png'), some('image.png'), some('README'), some('README'), some('.profile'), some('.profile')])
    await outbox.attach(KEY, [some('image.png')])
    expect(outbox.parcel(KEY).items.map(({ name }) => name)).toEqual(['image.png', 'image-2.png', 'README', 'README-2', '.profile', '.profile-2', 'image-3.png'])
  })

  it('are announced first, all of them, then travel one after the other, and are sent at once', async () => {
    const { calls } = hub()
    const outbox = useOutbox()
    await outbox.attach(KEY, [some('a.txt'), some('b.txt', 5)])
    const post = vi.fn(async (list: string[]) => ({ items: messagesFor(list, 'Look.'), next: null }))
    const sent = await outbox.send(KEY, post)
    expect(calls).toEqual(['GET /help', 'POST /files', 'POST /files'])
    expect(told).toEqual([{ name: 'a.txt', size: 3 }, { name: 'b.txt', size: 5 }])
    expect(puts.map(({ url, name }) => [url, name])).toEqual([['/files/up/t1', 'a.txt'], ['/files/up/t2', 'b.txt']])
    expect(post.mock.calls).toEqual([[['f-1', 'f-2']]])
    expect([sent?.length, outbox.parcel(KEY).items, outbox.parcel(KEY).phase]).toEqual([2, [], ''])
  })

  it('after a failure only what is missing travels again', async () => {
    const { calls } = hub()
    const outbox = useOutbox()
    await outbox.attach(KEY, [some('a.txt'), some('b.txt')])
    answers = [201, 'lost']
    const post = vi.fn(async (list: string[]) => ({ items: messagesFor(list), next: null }))
    await expect(outbox.send(KEY, post)).rejects.toMatchObject({ code: 'NETWORK' })
    const box = outbox.parcel(KEY)
    expect([box.failed, box.phase, box.items.map(({ held, sent }) => [held, sent]), post.mock.calls.length]).toEqual([{ reason: expect.objectContaining({ code: 'NETWORK' }), name: 'b.txt' }, '', [[true, 3], [false, 0]], 0])
    await outbox.send(KEY, post)
    expect(puts.map(({ name }) => name)).toEqual(['a.txt', 'b.txt', 'b.txt'])
    expect(post.mock.calls).toEqual([[['f-1', 'f-2']]])
    // Through the same link: only so many files can be announced in an hour.
    expect(calls).toEqual(['GET /help', 'POST /files', 'POST /files'])
  })

  it('are announced again after a refusal, and when the hub still waits for the bytes of a broken try', async () => {
    const { calls } = hub()
    const outbox = useOutbox()
    await outbox.attach(KEY, [some('a.txt')])
    const post = async (list: string[]) => ({ items: messagesFor(list), next: null })
    answers = [400]
    await expect(outbox.send(KEY, post)).rejects.toMatchObject({ code: 'SIZE_MISMATCH' })
    expect(calls.at(-1)).toBe('DELETE /files/f-1')
    answers = ['lost', 'busy']
    await expect(outbox.send(KEY, post)).rejects.toMatchObject({ code: 'NETWORK' })
    await outbox.send(KEY, post)
    expect(puts.map(({ url }) => url)).toEqual(['/files/up/t1', '/files/up/t2', '/files/up/t2', '/files/up/t3'])
    expect(calls.at(-2)).toBe('DELETE /files/f-2')
  })

  it('get a new link when theirs has run out on the way, and travel again when the hub has let them go', async () => {
    hub()
    const outbox = useOutbox()
    await outbox.attach(KEY, [some('a.txt')])
    answers = [404]
    let late = true
    const post = vi.fn(async (list: string[]) => {
      if (late) {
        late = false
        throw new ApiError(404, 'FILE_NOT_FOUND', '')
      }
      return { items: messagesFor(list), next: null }
    })
    expect(await outbox.send(KEY, post)).toHaveLength(1)
    expect(puts.map(({ url }) => url)).toEqual(['/files/up/t1', '/files/up/t2', '/files/up/t3'])
    expect(post.mock.calls).toEqual([[['f-2']], [['f-3']]])
  })

  it('stay when the upload is stopped by hand, and nothing is said to have failed', async () => {
    const { calls } = hub()
    const outbox = useOutbox()
    await outbox.attach(KEY, [some('a.txt'), some('b.txt')])
    answers = [201, 'waits']
    const going = outbox.send(KEY, async () => ({ items: [], next: null }))
    await vi.waitFor(() => expect(puts).toHaveLength(2))
    // What is on its way cannot be changed.
    outbox.remove(KEY, outbox.parcel(KEY).items[0]!)
    expect(await outbox.attach(KEY, [some('c.txt')])).toBe(0)
    outbox.cancel(KEY)
    expect(await going).toBeNull()
    expect([outbox.parcel(KEY).items.map(({ held }) => held), outbox.parcel(KEY).failed]).toEqual([[true, false], null])
    expect(calls.at(-1)).toBe('DELETE /files/f-2')
    outbox.remove(KEY, outbox.parcel(KEY).items[0]!)
    expect(calls.at(-1)).toBe('DELETE /files/f-1')
  })

  it('count as sent when only the answer got lost', async () => {
    const all: MessageOut[] = [message()]
    hub({ 'GET /groups/g-1/messages': () => ({ items: [...all].reverse(), next: null, later: null }) })
    const [outbox, threads, drafts] = [useOutbox(), useThreads(), useDrafts()]
    await threads.refresh(KEY)
    drafts.message(KEY).text = 'Look.'
    await outbox.attach(KEY, [some('a.txt')])
    const lose = async (list: string[]) => {
      all.push(...messagesFor(list, 'Look.'))
      throw new ApiError(0, 'NETWORK', '')
    }
    await expect(outbox.send(KEY, lose)).rejects.toMatchObject({ code: 'NETWORK' })
    expect(outbox.parcel(KEY).items).toHaveLength(1)
    // The live channel brings the message.
    await threads.refresh(KEY)
    expect([outbox.parcel(KEY).items, outbox.parcel(KEY).failed, drafts.message(KEY).text]).toEqual([[], null, ''])
  })

  it('leave what was written after a lost answer', async () => {
    const all: MessageOut[] = [message()]
    hub({ 'GET /groups/g-1/messages': () => ({ items: [...all].reverse(), next: null, later: null }) })
    const [outbox, threads, drafts] = [useOutbox(), useThreads(), useDrafts()]
    await threads.refresh(KEY)
    drafts.message(KEY).text = 'Look.'
    await outbox.attach(KEY, [some('a.txt')])
    const lose = async (list: string[]) => {
      all.push(...messagesFor(list, 'Look.'))
      throw new ApiError(0, 'NETWORK', '')
    }
    await expect(outbox.send(KEY, lose)).rejects.toMatchObject({ code: 'NETWORK' })
    drafts.message(KEY).text = 'Look. And the second page, please.'
    await threads.refresh(KEY)
    expect([outbox.parcel(KEY).items, drafts.message(KEY).text]).toEqual([[], 'Look. And the second page, please.'])
  })

  it('as a reply: once they are seen to have arrived it is over, but not another one that was chosen since', async () => {
    const [first, second] = [message(), message()]
    const all: MessageOut[] = [first, second]
    hub({ 'GET /groups/g-1/messages': () => ({ items: [...all].reverse(), next: null, later: null }) })
    const [outbox, threads, drafts] = [useOutbox(), useThreads(), useDrafts()]
    await threads.refresh(KEY)
    const lose = async (list: string[]) => {
      all.push({ ...messagesFor(list, 'Look.')[0]!, reply_to: first })
      throw new ApiError(0, 'NETWORK', '')
    }
    for (const since of [undefined, second]) {
      await outbox.attach(KEY, [some('a.txt')])
      drafts.message(KEY).text = 'Look.'
      drafts.answer(KEY, first, { id: 'a-1', name: 'one' })
      await expect(outbox.send(KEY, lose)).rejects.toMatchObject({ code: 'NETWORK' })
      if (since) drafts.answer(KEY, since)
      await threads.refresh(KEY)
      expect([drafts.message(KEY).text, drafts.message(KEY).to, drafts.message(KEY).reply?.id]).toEqual(['', 'all', since?.id])
    }
  })

  it('are gone with the account: uploads stop, and only their names wait for its return', async () => {
    hub()
    const [outbox, drafts] = [useOutbox(), useDrafts()]
    await outbox.attach(KEY, [some('a.txt'), some('b.txt')])
    answers = ['waits']
    const going = outbox.send(KEY, async () => ({ items: [], next: null }))
    await vi.waitFor(() => expect(puts).toHaveLength(1))
    outbox.keepNames()
    drafts.keep('u-1')
    drafts.reset()
    outbox.reset()
    expect([await going, outbox.parcels.size]).toEqual([null, 0])
    drafts.restore('u-1')
    expect(drafts.message(KEY)).toEqual({ text: '', to: 'all', toName: '', lost: ['a.txt', 'b.txt'] })
    drafts.keep('u-1')
    drafts.reset()
    drafts.restore('u-2')
    expect(drafts.messages.size).toBe(0)
  })
})

describe('a drop', () => {
  it('tells files from folders and text', () => {
    const item = (kind: string, name: string, isDirectory = false) => ({ kind, getAsFile: () => (kind === 'file' ? some(name) : null), webkitGetAsEntry: () => (kind === 'file' ? { isDirectory, name } : null) })
    const { files, folders } = dropped({ items: [item('file', 'a.txt'), item('string', ''), item('file', 'photos', true)] } as unknown as DataTransfer)
    expect([files.map(({ name }) => name), folders]).toEqual([['a.txt'], ['photos']])
  })
})

describe('a preview', () => {
  it('is for the four kinds every browser draws, never for a page or a drawing with scripts, and not for a huge one', () => {
    const drawn = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
    for (const type of [...drawn, 'image/svg+xml', 'text/html', 'image/heic', 'image/avif', 'application/pdf', '']) expect([type, hasPreview(file({ picture: type || null })), hasThumb(some('a', 3, type))]).toEqual([type, drawn.includes(type), drawn.includes(type)])
    expect([hasPreview(file({ picture: 'image/png', size: 10 * MB })), hasPreview(file({ picture: 'image/png', size: 10 * MB + 1 }))]).toEqual([true, false])
  })

  it('is fetched once, carries the type the hub found, and is asked for again after a failure', async () => {
    let fails = true
    const { calls } = fakeFetch({ 'GET /files/f-9/picture': () => (fails ? new Reply(410, {}) : 'bytes') })
    const one = file({ id: 'f-9', picture: 'image/png' })
    await expect(pictureOf(one)).rejects.toThrow('410')
    fails = false
    const [first, second] = await Promise.all([pictureOf(one), pictureOf(one)])
    expect([first === second, first.type, calls.length]).toEqual([true, 'image/png', 2])
  })

  it('is worth another try when the network or the hub was away, and only then', async () => {
    for (const [id, status, away] of [['f-5', 503, true], ['f-6', 410, false], ['f-7', 404, false]] as const) {
      fakeFetch({ [`GET /files/${id}/picture`]: () => new Reply(status, {}) })
      expect(await pictureOf(file({ id, picture: 'image/png' })).catch((error) => error instanceof Away)).toBe(away)
    }
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError()))
    expect(await pictureOf(file({ id: 'f-8', picture: 'image/png' })).catch((error) => error instanceof Away)).toBe(true)
  })
})
