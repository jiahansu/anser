/**
 * Files attached to the next message of a chat (doc/architecture.md section 13). They stay here until it is sent: `send`
 * announces each, brings its bytes to the hub, which only holds them, and then has them sent with the text, all at once.
 * What the hub holds already is not sent again after a failure. Lives on while another screen is open; memory only.
 */
import { defineStore } from 'pinia'
import { markRaw, reactive, ref, shallowReactive } from 'vue'
import { ApiError } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { HelpOut, List, MessageOut } from '../api/types.ts'
import { putFile } from '../api/upload.ts'
import { isHeic, jpegOf } from '../lib/heic.ts'
import { hasThumb, keepPicture } from '../lib/pictures.ts'
import { useDrafts } from './drafts.ts'
import { useThreads, type ThreadKey } from './threads.ts'

export interface Attachment {
  readonly key: number
  /** A HEIC becomes a JPEG here, a moment after it was chosen: only that is sent. */
  file: File
  /** As it is sent: no two of one message are called the same. */
  name: string
  /** Becoming one. */
  turning: boolean
  /** On the hub, once announced. */
  id: string
  url: string
  /** The hub has its bytes. */
  held: boolean
  /** Bytes on their way. */
  sent: number
}

/** Not attached, and why. */
export interface Refused {
  why: 'large' | 'empty' | 'folder' | 'many'
  names: string[]
}

export interface Parcel {
  items: Attachment[]
  /** `files`: on their way, can be stopped. `message`: all there, being sent. */
  phase: '' | 'files' | 'message'
  /** What ended the last try, and at which file. */
  failed: { reason: unknown; name: string } | null
  refused: Refused[]
}

const isCode = (error: unknown, code: string) => error instanceof ApiError && error.code === code
const aborted = () => new ApiError(0, 'ABORTED', '')

export const useOutbox = defineStore('outbox', () => {
  const drafts = useDrafts()
  const threads = useThreads()
  const parcels = reactive(new Map<ThreadKey, Parcel>())
  const stops = new Map<ThreadKey, AbortController>()
  /** Chosen, not in the box yet: a press of Send in this moment means them, too. */
  const coming = shallowReactive(new Map<ThreadKey, Promise<number>>())
  /** By the attachment's key: pictures that become a JPEG. None of these fails: what cannot be turned is sent as it is. */
  const turns = new Map<number, Promise<void>>()
  /** The server's numbers. Null: not known (yet); then the server refuses what is too much. */
  const limits = ref<Pick<HelpOut, 'file_max_mb' | 'files_per_message'> | null>(null)
  let asking: Promise<void> | null = null
  let last = 0

  function parcel(key: ThreadKey): Parcel {
    if (!parcels.has(key)) parcels.set(key, { items: [], phase: '', failed: null, refused: [] })
    return parcels.get(key)!
  }

  /** Asked for once somebody is about to attach something. */
  function learn(): Promise<void> {
    if (limits.value) return Promise.resolve()
    asking ??= api
      .help()
      .then((facts) => void (limits.value = facts))
      .catch(() => {})
      .finally(() => (asking = null))
    return asking
  }

  function nameFor(name: string, taken: Set<string>): string {
    const at = name.lastIndexOf('.')
    const [stem, ending] = at > 0 ? [name.slice(0, at), name.slice(at)] : [name, '']
    let free = name
    for (let n = 2; taken.has(free); n++) free = `${stem}-${n}${ending}`
    return free
  }

  /** `folders`: names of what was dropped with them and is no file. The answer: how many were attached. */
  function attach(key: ThreadKey, files: File[], folders: string[] = []): Promise<number> {
    const all = take(key, files, folders).finally(() => coming.get(key) === all && coming.delete(key))
    coming.set(key, all)
    return all
  }
  async function take(key: ThreadKey, files: File[], folders: string[]): Promise<number> {
    const place = parcel(key)
    const [heic] = await Promise.all([Promise.all(files.map(isHeic)), learn()])
    // Its group was forgotten meanwhile.
    if (parcels.get(key) !== place) return 0
    const box = parcel(key)
    if (box.phase) return 0
    const before = box.items.length
    const no: Record<Refused['why'], string[]> = { folder: folders, empty: [], large: [], many: [] }
    const taken = new Set(box.items.map((item) => item.name))
    for (const [at, file] of files.entries()) {
      if (!file.size) no.empty.push(file.name)
      else if (limits.value && file.size > limits.value.file_max_mb * 1024 * 1024) no.large.push(file.name)
      else if (limits.value && box.items.length >= limits.value.files_per_message) no.many.push(file.name)
      else {
        const name = nameFor(file.name, taken)
        taken.add(name)
        box.items.push({ key: ++last, file: markRaw(file), name, turning: heic[at]!, id: '', url: '', held: false, sent: 0 })
        if (heic[at]) turns.set(last, turn(box, box.items.at(-1)!))
      }
    }
    box.failed = null
    box.refused = (Object.keys(no) as Refused['why'][]).filter((why) => no[why].length).map((why) => ({ why, names: no[why] }))
    return box.items.length - before
  }

  async function turn(box: Parcel, item: Attachment): Promise<void> {
    try {
      const jpeg = await jpegOf(item.file)
      const others = new Set(box.items.filter((other) => other !== item).map((other) => other.name))
      item.name = nameFor(`${item.name.replace(/\.[^.]*$/, '')}.jpg`, others)
      item.file = markRaw(new File([jpeg], item.name, { type: jpeg.type }))
    } catch {
      // A file like any other.
    } finally {
      item.turning = false
      turns.delete(item.key)
    }
  }

  /** The hub forgets it now, not when its time is up. */
  function release(item: Attachment): void {
    if (item.id) void api.deleteFile(item.id).catch(() => {})
    forget(item)
  }

  function forget(item: Attachment): void {
    Object.assign(item, { id: '', url: '', held: false, sent: 0 })
  }

  function remove(key: ThreadKey, item: Attachment): void {
    const box = parcel(key)
    if (box.phase) return
    release(item)
    box.items = box.items.filter((other) => other.key !== item.key)
    box.failed = null
    box.refused = []
  }

  async function announceFile(item: Attachment): Promise<void> {
    const { id, upload_url } = await api.announceFile(item.name, item.file.size)
    item.id = id
    item.url = upload_url
  }

  async function upload(box: Parcel, at: { item: Attachment | null }, signal: AbortSignal): Promise<void> {
    const check = () => {
      if (signal.aborted) throw aborted()
    }
    await Promise.race([Promise.all(box.items.map((item) => turns.get(item.key))), new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))])
    check()
    // All of them first: what the hub refuses it refuses before anything travels.
    for (const item of box.items) {
      at.item = item
      if (!item.id) await announceFile(item)
      check()
    }
    for (const item of box.items) {
      if (item.held) continue
      at.item = item
      const put = () => putFile(item.url, item.file, (bytes) => (item.sent = Math.min(bytes, item.file.size)), signal)
      try {
        await put()
      } catch (error) {
        // The files before it took longer than its link lasts, or the hub still waits for the bytes of a broken try.
        if (!isCode(error, 'LINK_INVALID') && !isCode(error, 'LINK_BUSY')) throw error
        release(item)
        await announceFile(item)
        check()
        await put()
      }
      item.held = true
      item.sent = item.file.size
    }
    at.item = null
  }

  /** `post`: sends the message with these ids. Null: stopped by hand. Throws what ended it, which `failed` keeps. */
  async function send(key: ThreadKey, post: (ids: string[]) => Promise<List<MessageOut>>): Promise<MessageOut[] | null> {
    const box = parcel(key)
    const stop = new AbortController()
    const at: { item: Attachment | null } = { item: null }
    stops.set(key, stop)
    box.failed = null
    box.refused = []
    window.addEventListener('beforeunload', hold)
    try {
      for (let again = false; ; again = true) {
        box.phase = 'files'
        await upload(box, at, stop.signal)
        box.phase = 'message'
        try {
          const { items } = await post(box.items.map((item) => item.id))
          sent(box, new Set(box.items.map((item) => item.id)))
          return items
        } catch (error) {
          // Held for an hour only.
          if (again || !isCode(error, 'FILE_NOT_FOUND')) throw error
          box.items.forEach(forget)
        }
      }
    } catch (reason) {
      const there = arrived(box, threads.threads.get(key)?.items ?? [])
      if (there) return there
      for (const item of box.items.filter(({ held }) => !held || parcels.get(key) !== box)) {
        // The way there failed, not the link: every announcement counts against the hour's.
        if (isCode(reason, 'NETWORK')) item.sent = 0
        else release(item)
      }
      if (stop.signal.aborted) return null
      box.failed = { reason, name: at.item?.name ?? '' }
      throw reason
    } finally {
      box.phase = ''
      stops.delete(key)
      if (!stops.size) window.removeEventListener('beforeunload', hold)
    }
  }

  function sent(box: Parcel, ids: Set<string>): void {
    for (const { id, file } of box.items) if (ids.has(id) && hasThumb(file)) keepPicture(id, file)
    box.items = box.items.filter((item) => !ids.has(item.id))
    box.failed = null
  }

  const cancel = (key: ThreadKey) => stops.get(key)?.abort()

  /** The browser asks before it leaves in the middle of an upload. */
  const hold = (event: BeforeUnloadEvent) => event.preventDefault()

  /** The answer to the last step got lost, and the messages are there: sent, not failed. */
  function arrived(box: Parcel, messages: MessageOut[]): MessageOut[] | null {
    const ids = new Set(box.items.map((item) => item.id))
    const ours = messages.filter((message) => message.file && ids.has(message.file.id))
    if (!ids.size || ours.length < ids.size) return null
    sent(box, ids)
    return ours
  }
  threads.onArrival((key, messages) => {
    const box = parcels.get(key)
    if (!box || box.phase || !arrived(box, messages)) return
    const draft = drafts.message(key)
    const own = messages.filter(({ mine }) => mine)
    // Not what was written, or chosen to answer, since.
    if (own.some(({ text }) => text === draft.text.trim())) draft.text = ''
    if (own.some(({ reply_to }) => reply_to && reply_to.id === draft.reply?.id)) drafts.settle(key)
  })

  /** The session ended under an open page: files cannot be put away, their names can. */
  function keepNames(): void {
    for (const [key, box] of parcels) if (box.items.length) drafts.message(key).lost = box.items.map((item) => item.name)
  }

  /** Only `forgetGroup` calls this. What `send` holds at this moment it gives back itself. */
  function lose(key: ThreadKey): void {
    const box = parcels.get(key)
    cancel(key)
    parcels.delete(key)
    coming.delete(key)
    if (box?.phase === '') box.items.forEach(release)
  }

  function reset(): void {
    for (const stop of stops.values()) stop.abort()
    parcels.clear()
    limits.value = null
  }

  return { parcels, limits, parcel, learn, attach, coming: (key: ThreadKey) => coming.get(key), remove, send, cancel, keepNames, lose, reset }
})
