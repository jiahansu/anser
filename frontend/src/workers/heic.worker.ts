/**
 * Turns one HEIC into a JPEG beside the page, and ends with it (lib/heic.ts): what a hostile file does to the decoder's
 * memory, the next picture never meets. With the decoder it runs under a policy of its own, vendor/libheif/nginx.map: no
 * network, so its bytes come with the task. Nothing but pixels gets into the JPEG: no place, no camera.
 */
import { faithful } from '../lib/cutting.ts'
import { wrapped } from '../lib/wrapped.ts'

export interface Task {
  file: Blob
  /** Null: this browser decodes HEIC itself. */
  decoder: { script: string; wasm: ArrayBuffer } | null
}
/** Null: not a picture that can be shown. */
export type Answer = Blob | null

/** More than any camera's: made to fill the memory. The same for every picture of the page (lib/pictures.ts). */
const LONGEST_SQUARE = 8000
/** What the enlarged view draws at most. */
const MOST_PIXELS = 16_000_000
const QUALITY = 0.92
/** Rows at a time, where the picture is not made of tiles. */
const BAND = 256

/** libheif's C functions: a pointer is a number, a `heif_error` comes back through the first argument. */
type Heif = Record<`_${string}`, (...given: number[]) => number> & { HEAPU8: Uint8Array<ArrayBuffer> }
const RGB = 1
const RGBA = 11
const INTERLEAVED = 10

interface Sheet {
  size: [width: number, height: number]
  paint: (image: ImageBitmap, x: number, y: number) => void
  done: () => Promise<Blob>
}

/** What the JPEG is drawn on: smaller by a whole number, so that tiles meet without a seam. */
function sheet(width: number, height: number, less = Math.max(1, Math.ceil(Math.sqrt((width * height) / MOST_PIXELS)))): Sheet {
  const canvas = new OffscreenCanvas(Math.max(1, Math.floor(width / less)), Math.max(1, Math.floor(height / less)))
  const context = canvas.getContext('2d')!
  // JPEG knows nothing transparent.
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.imageSmoothingQuality = 'high'
  return {
    size: [width, height],
    paint: (image, x, y) => {
      context.drawImage(image, Math.floor(x / less), Math.floor(y / less), image.width / less, image.height / less)
      image.close()
    },
    done: () => canvas.convertToBlob({ type: 'image/jpeg', quality: QUALITY }),
  }
}

async function byBrowser(file: Blob): Promise<Blob> {
  const image = await createImageBitmap(file)
  const drawn = sheet(image.width, image.height)
  drawn.paint(image, 0, 0)
  return drawn.done()
}

async function byLibheif(file: Blob, script: string, wasm: ArrayBuffer): Promise<Blob> {
  const { default: start } = (await import(/* @vite-ignore */ script)) as { default: (given: { wasmBinary: ArrayBuffer }) => Promise<Heif> }
  const heif = await start({ wasmBinary: wasm })
  const call = (name: string, ...given: number[]) => heif[`_${name}`]!(...given)
  /** The memory moves when it grows: looked up each time. */
  const word = (at: number) => new DataView(heif.HEAPU8.buffer).getUint32(at, true)
  /** For errors, answers and the description of the tiles. */
  const [error, answer, tiles] = [call('malloc', 16), call('malloc', 16), call('malloc', 128)] as const
  heif.HEAPU8.fill(0, tiles, tiles + 128)
  const must = (name: string, ...given: number[]) => {
    call(name, error, ...given)
    if (word(error)) throw new Error(`${name}: ${word(error)}.${word(error + 4)}`)
  }

  const bytes = new Uint8Array(await file.arrayBuffer())
  const held = call('malloc', bytes.length)
  heif.HEAPU8.set(bytes, held)
  const context = call('heif_context_alloc')
  call('heif_context_set_maximum_image_size_limit', context, LONGEST_SQUARE)
  must('heif_context_read_from_memory_without_copy', context, held, bytes.length, 0)
  must('heif_context_get_primary_image_handle', context, answer)
  const picture = word(answer)
  const about = (what: string) => call(`heif_image_handle_${what}`, picture)
  // As it is seen: libheif turns, mirrors and crops by the file's own instructions.
  const [width, height] = [about('get_width'), about('get_height')]
  if (width < 1 || height < 1 || width * height > LONGEST_SQUARE ** 2) throw new RangeError()

  const length = about('get_raw_color_profile_size')
  let profile: Uint8Array<ArrayBuffer> | null = null
  if (length) {
    const at = call('malloc', length)
    must('heif_image_handle_get_raw_color_profile', picture, at)
    profile = heif.HEAPU8.slice(at, at + length)
  }
  /** Into the screen's own colours: a Mac's screenshot has more than the web's. */
  const wrap = await wrapped(profile)
  const drawn = sheet(width, height)
  /** Rows of a decoded image, painted with its corner at x, y. */
  const copy = async (image: number, from: number, rows: number, x: number, y: number) => {
    const wide = call('heif_image_get_width', image, INTERLEAVED)
    const plane = call('heif_image_get_plane_readonly2', image, INTERLEAVED, answer)
    if (!plane) throw new Error()
    const stride = word(answer)
    const pixels = new Uint8ClampedArray(wide * rows * 4)
    for (let row = 0; row < rows; row++) {
      const start = plane + (from + row) * stride
      pixels.set(heif.HEAPU8.subarray(start, start + wide * 4), row * wide * 4)
    }
    drawn.paint(await createImageBitmap(wrap(pixels, wide, rows)), x, y)
  }

  must('heif_image_handle_get_image_tiling', picture, 1, tiles)
  const [columns, lines, tileWidth, tileHeight] = [word(tiles + 4), word(tiles + 8), word(tiles + 12), word(tiles + 16)] as const
  // libheif 1.23.7 names a wrong offset for a turned picture; that there is one is right.
  const top = word(tiles + 28) && lines * tileHeight - height
  const left = word(tiles + 32) && columns * tileWidth - width
  const stored = [about('get_ispe_width'), about('get_ispe_height')].sort((a, b) => a - b)
  const cropped = stored[0] !== Math.min(width, height) || stored[1] !== Math.max(width, height)
  if (columns * lines > 1 && !cropped && !(tileWidth % 2) && !(tileHeight % 2) && !about('has_alpha_channel')) {
    // One tile in memory at a time.
    for (let y = 0; y < lines; y++)
      for (let x = 0; x < columns; x++) {
        must('heif_image_handle_decode_image_tile', picture, answer, RGB, RGBA, 0, x, y)
        const tile = word(answer)
        await copy(tile, 0, call('heif_image_get_height', tile, INTERLEAVED), x * tileWidth - left, y * tileHeight - top)
        call('heif_image_release', tile)
      }
  } else {
    must('heif_decode_image', picture, answer, RGB, RGBA, 0)
    const whole = word(answer)
    for (let y = 0; y < height; y += BAND * 2) await copy(whole, y, Math.min(BAND * 2, height - y), 0, y)
  }
  return drawn.done()
}

self.onmessage = async ({ data: { file, decoder } }: MessageEvent<Task>) => {
  let answer: Answer = null
  try {
    // Some browsers give out noise for what was drawn, and noise is not sent.
    if (faithful(new OffscreenCanvas(16, 16).getContext('2d')!)) answer = await (decoder ? byLibheif(file, decoder.script, decoder.wasm) : byBrowser(file))
  } catch {
    // The page shows the file as a file.
  }
  self.postMessage(answer)
}
