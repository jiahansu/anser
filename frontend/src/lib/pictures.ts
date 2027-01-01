/** Previews of pictures. Drawn from bytes in memory, never from an address and never SVG: what somebody sent stays a
    picture and cannot act as a page of this site. */
import { pictureUrl } from '../api/index.ts'
import type { FileOut } from '../api/types.ts'
import { canTurn, HEIC, jpegOf } from './heic.ts'

/** What every browser decodes; the hub names a file's `picture` by the same list, and HEIC. */
const DRAWN = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
/** Above this a preview costs more than it helps. */
const LARGEST = 10 * 1024 * 1024
/** So many are kept in memory; an older one is fetched again. */
const KEPT = 30
/** Decoded, each takes four bytes, however small the file is. More than a camera's: made to fill the memory. */
const MOST_PIXELS = 64_000_000
/** Of a canvas, on every device. */
const LONGEST = 16_384
/** The side of the largest preview. What is opened larger was seen in one. */
const PREVIEW = 800

/** The network or the hub was away: worth another try. */
export class Away extends Error {}

const kept = new Map<string, Promise<Blob>>()

function keep(fid: string, blob: Promise<Blob>): void {
  kept.set(fid, blob)
  for (const oldest of kept.keys()) {
    if (kept.size <= KEPT) break
    kept.delete(oldest)
  }
}

/** Of a file on this device. Its type is a guess by its name: what cannot be drawn shows no preview. */
export const hasThumb = (file: Blob) => DRAWN.includes(file.type) && file.size <= LARGEST

export const hasPreview = ({ picture, size }: Pick<FileOut, 'picture' | 'size'>) => !!picture && size <= LARGEST && (DRAWN.includes(picture) || (picture === HEIC && canTurn()))

export function pictureOf({ id, picture }: Pick<FileOut, 'id' | 'picture'>): Promise<Blob> {
  const known = kept.get(id)
  if (known) return known
  const bytes = fetched(id, picture ?? '')
  const found = picture === HEIC ? bytes.then(jpegOf) : bytes
  keep(id, found)
  found.catch(() => kept.delete(id))
  return found
}

async function fetched(id: string, type: string): Promise<Blob> {
  let status: number
  try {
    const response = await fetch(pictureUrl(id), { credentials: 'same-origin' })
    // With the hub's word for it: the answer itself says "some bytes".
    if (response.ok) return new Blob([await response.arrayBuffer()], { type })
    status = response.status
  } catch {
    throw new Away()
  }
  throw status >= 500 ? new Away() : new Error(String(status))
}

/** Just sent from here: no need to fetch it back. */
export const keepPicture = (fid: string, blob: Blob) => keep(fid, Promise.resolve(blob))

export const dropPictures = () => kept.clear()

/** By its header alone: nothing is decoded for it. */
async function pixels(blob: Blob): Promise<number> {
  const image = new Image()
  image.src = URL.createObjectURL(blob)
  try {
    await new Promise((resolve, reject) => Object.assign(image, { onload: resolve, onerror: reject }))
    return image.naturalWidth * image.naturalHeight
  } finally {
    URL.revokeObjectURL(image.src)
  }
}

let last: Promise<unknown> = Promise.resolve()
/** Still, also of an animation: its first frame. At most as many pixels as a square of this side has. One picture after the
    other: a screen full of large ones is not decoded at once. */
export function drawStill(canvas: HTMLCanvasElement, blob: Blob, side: number): Promise<void> {
  const drawn = last.then(() => draw(canvas, blob, side))
  last = drawn.catch(() => {})
  return drawn
}

/** Nothing of it can be seen: of a file that breaks off before its first line Safari makes an empty picture, where others find
    none. On a sheet of its own: one that is read is slow to show. */
function blank(image: ImageBitmap, width: number, height: number): boolean {
  const sheet = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d', { willReadFrequently: true })
  sheet?.drawImage(image, 0, 0, width, height)
  return !!sheet && !sheet.getImageData(0, 0, width, height).data.some((value, i) => i % 4 === 3 && value > 0)
}

async function draw(canvas: HTMLCanvasElement, blob: Blob, side: number): Promise<void> {
  if ((await pixels(blob)) > MOST_PIXELS) throw new RangeError()
  const image = await createImageBitmap(blob)
  const scale = Math.min(1, side / Math.sqrt(image.width * image.height), LONGEST / Math.max(image.width, image.height))
  canvas.width = Math.max(1, Math.round(image.width * scale))
  canvas.height = Math.max(1, Math.round(image.height * scale))
  const empty = side <= PREVIEW && blank(image, canvas.width, canvas.height)
  if (!empty) canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height)
  image.close()
  if (empty) throw new Error('blank')
}
