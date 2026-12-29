/**
 * HEIC, the photos of iPhones and the screenshots of some Macs. Hardly a browser but Safari shows one, and no agent does:
 * turned into a JPEG here, in this browser (doc/architecture.md, section 13, "HEIC"). A worker of its own for each picture, one after
 * the other. The decoder is part of the page only where the installation wants it, and fetched only once it is needed.
 */
import decoder from '#heic-decoder'
import { ref } from 'vue'
import type { Answer, Task } from '../workers/heic.worker.ts'

export const HEIC = 'image/heic'
/** Larger ones stay files: they are held in memory a few times over. */
const LARGEST = 30 * 1024 * 1024
/** A slow phone with a large photo. After that nothing comes any more. */
const PATIENCE = 60_000

/** 64 x 64 pixels of grey. */
const PROBE =
  'AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAUJtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAACJpbG9jAAAAAERAAAEAAQAAAAABZgABAAAAAAAAAA4AAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABodmMxAAAAAA5waXRtAAAAAAABAAAAwmlwcnAAAACkaXBjbwAAAHhodmNDAQNwAAAAkAAAAAAAHvAA/P34+AAADwNgAAEAGEABDAH//wNwAAADAJAAAAMAAAMAHroCQGEAAQArQgEBA3AAAAMAkAAAAwAAAwAeoCCBBZbqSSmubgIaDAgAAAMAyAAAAwAIQGIAAQAHRAHBcrAiQAAAABRpc3BlAAAAAAAAAEAAAABAAAAAEHBpeGkAAAAAAwgICAAAABZpcG1hAAAAAAAAAAEAAQOBAgMAAAAWbWRhdAAAAAooAa8EGPxK15vA'

/** Does this browser decode it itself? Asked once, when the first one turns up. */
const own = ref<boolean>()
let asked: Promise<boolean> | null = null
function itself(): Promise<boolean> {
  asked ??= createImageBitmap(new Blob([Uint8Array.from(atob(PROBE), (letter) => letter.charCodeAt(0))], { type: HEIC }))
    .then(
      (image) => (image.close(), true),
      () => false,
    )
    .then((does) => (own.value = does))
  return asked
}

/** For templates: may be false for a moment, while the browser is asked. */
export function canTurn(): boolean {
  if (decoder) return true
  void itself()
  return !!own.value
}

/** Is it the page's decoder that reads them here? For the choice of a file: a phone or a Mac with Safari hands a HEIC over
    as a JPEG as long as nobody names that kind; every other browser offers it only then. Known a moment after the first call. */
export function byDecoder(): boolean {
  if (!decoder) return false
  void itself()
  return own.value === false
}

const KINDS = ['heic', 'heix', 'heim', 'heis']
/** By its first bytes, whatever it is called; the hub's rule, too (backend/app/services/media.py). */
export async function isHeic(file: Blob): Promise<boolean> {
  try {
    const head = new Uint8Array(await file.slice(0, 64).arrayBuffer())
    const text = String.fromCharCode(...head)
    if (text.slice(4, 8) !== 'ftyp') return false
    // The kind, four bytes for its version, then what else it can be read as.
    const kinds = text.slice(8, new DataView(head.buffer).getUint32(0)).match(/.{4}/gs) ?? []
    return kinds.some((kind, at) => at !== 1 && KINDS.includes(kind))
  } catch {
    // Not to be read, or shorter than that.
    return false
  }
}

let wasm: Promise<ArrayBuffer> | null = null
async function bytes(address: string): Promise<ArrayBuffer> {
  wasm ??= fetch(address).then((response) => (response.ok ? response.arrayBuffer() : Promise.reject(new Error(String(response.status)))))
  try {
    return await wasm
  } catch (error) {
    wasm = null
    throw error
  }
}

let last: Promise<unknown> = Promise.resolve()
/** Throws when there is no way to show it: then it stays the file it is. */
export function jpegOf(file: Blob): Promise<Blob> {
  const turned = last.then(() => turn(file))
  last = turned.catch(() => {})
  return turned
}

async function turn(file: Blob): Promise<Blob> {
  if (file.size > LARGEST) throw new RangeError()
  const task: Task = { file, decoder: null }
  if (!(await itself())) {
    if (!decoder) throw new Error()
    task.decoder = { script: new URL(decoder.script, location.href).href, wasm: await bytes(decoder.wasm) }
  }
  const worker = new Worker(new URL('../workers/heic.worker.ts', import.meta.url), { type: 'module' })
  let patience: number | undefined
  try {
    const jpeg = await new Promise<Answer>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<Answer>) => resolve(data)
      worker.onerror = reject
      patience = window.setTimeout(reject, PATIENCE)
      worker.postMessage(task)
    })
    if (!jpeg) throw new Error()
    return jpeg
  } finally {
    clearTimeout(patience)
    worker.terminate()
  }
}
