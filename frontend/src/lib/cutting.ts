/**
 * A square cut out of a picture, all of it in this browser: the file itself never leaves the device, nor do the place and
 * the camera it names. What is shown while cutting and what is sent are drawn by the same function.
 */

/** Of what is sent, in pixels; the hub keeps the same (backend/app/picture_worker.py). */
export const SIDE = 256
/** How far the picture can be enlarged; 1: its short side fills the square. */
export const CLOSEST = 8
/** Of the short side of what is held while cutting: enough for a sharp square down to a fifth of it. */
const ENOUGH = 1280
/** And of the long side: a panorama would else take more room than a canvas may have on a phone. */
const LONGEST = 4096

/** What is tried. HEIC: some browsers draw it themselves, for the others GroupIconPicker makes a JPEG of it. No name at all:
    some systems do not know the newer kinds. */
const TRIED = /^(image\/(png|jpeg|webp|heic|heif))?$/

export interface Size {
  width: number
  height: number
}
/** Which square of the picture: its middle in the picture's own pixels, and how much it is enlarged. */
export interface View {
  x: number
  y: number
  zoom: number
}
/** The picture as it is held: the same one again and again at half the size, so that a small drawing is smooth. */
export interface Source extends Size {
  levels: HTMLCanvasElement[]
}
export interface Cut {
  image: Blob
  /** The same, to show it before it is sent. */
  address: string
}

/* --- which square --- */

/** The side of the square in the picture's pixels. */
export const region = (size: Size, view: View): number => Math.min(size.width, size.height) / view.zoom
/** The whole picture is in the square, with white beside it. */
export const widest = (size: Size): number => Math.min(size.width, size.height) / Math.max(size.width, size.height)
export const whole = (size: Size): View => ({ x: size.width / 2, y: size.height / 2, zoom: 1 })

/** The nearest square that is allowed: no white on a side while there is picture beyond the other. */
export function settle(size: Size, view: View): View {
  const zoom = Math.min(CLOSEST, Math.max(widest(size), view.zoom))
  const half = region(size, { ...view, zoom }) / 2
  const along = (middle: number, length: number) => (half * 2 >= length ? length / 2 : Math.min(length - half, Math.max(half, middle)))
  return { x: along(view.x, size.width), y: along(view.y, size.height), zoom }
}
/** The picture is pushed this far, in parts of the square's side. */
export function push(size: Size, view: View, right: number, down: number): View {
  const side = region(size, view)
  return settle(size, { ...view, x: view.x - right * side, y: view.y - down * side })
}
/** What lies under this point stays under it; the point in parts of the square's side, from its middle. */
export function enlarge(size: Size, view: View, by: number, right = 0, down = 0): View {
  const zoom = Math.min(CLOSEST, Math.max(widest(size), view.zoom * by))
  const less = region(size, view) - region(size, { ...view, zoom })
  return settle(size, { x: view.x + right * less, y: view.y + down * less, zoom })
}
/** The slider: 0 the whole picture, 100 the closest, and every step the same change to the eye. */
export const toSlider = (size: Size, zoom: number): number => (100 * Math.log(zoom / widest(size))) / Math.log(CLOSEST / widest(size))
export const fromSlider = (size: Size, value: number): number => widest(size) * (CLOSEST / widest(size)) ** (value / 100)

/** What of the picture is in the square, as a code for a sentence: for whoever does not see it. */
export function part(size: Size, view: View): string {
  if (view.zoom <= widest(size) * 1.001) return 'whole'
  const side = region(size, view)
  /** -1, 0, 1: in the first, the middle or the last third of its way. */
  const third = (middle: number, length: number) => {
    const at = length - side < 1 ? 0.5 : (middle - side / 2) / (length - side)
    return at < 1 / 3 ? -1 : at > 2 / 3 ? 1 : 0
  }
  const [across, along] = [third(view.x, size.width), third(view.y, size.height)]
  return [['top_left', 'top', 'top_right'], ['left', 'middle', 'right'], ['bottom_left', 'bottom', 'bottom_right']][along + 1]![across + 1]!
}

/* --- the picture --- */

function canvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const element = document.createElement('canvas')
  element.width = Math.max(1, Math.round(width))
  element.height = Math.max(1, Math.round(height))
  const context = element.getContext('2d')
  if (!context) throw new Error()
  context.imageSmoothingQuality = 'high'
  return [element, context]
}

/** Null: this browser cannot show it as a picture. Upright, as a viewer shows it; what is clear becomes white. */
export async function read(file: Blob): Promise<Source | null> {
  if (!TRIED.test(file.type)) return null
  const address = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = address
    await image.decode()
    const [width, height] = [image.naturalWidth, image.naturalHeight]
    if (!width || !height) return null
    const scale = Math.min(1, ENOUGH / Math.min(width, height), LONGEST / Math.max(width, height))
    const [first, context] = canvas(width * scale, height * scale)
    context.fillStyle = '#fff'
    context.fillRect(0, 0, first.width, first.height)
    context.drawImage(image, 0, 0, first.width, first.height)
    const levels = [first]
    for (let last = first; Math.min(last.width, last.height) > 64; levels.push(last)) {
      const [half, small] = canvas(last.width / 2, last.height / 2)
      small.drawImage(last, 0, 0, half.width, half.height)
      last = half
    }
    return { width: first.width, height: first.height, levels }
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(address)
  }
}

/** Fills a square canvas with that square of the picture. */
export function draw(target: HTMLCanvasElement, source: Source, view: View): void {
  const context = target.getContext('2d')
  if (!context) return
  const scale = target.width / region(source, view)
  // The smallest that still has a pixel for every one that is drawn.
  const level = source.levels.findLast((one) => one.width >= source.width * scale) ?? source.levels[0]!
  context.imageSmoothingQuality = 'high'
  context.fillStyle = '#fff'
  context.fillRect(0, 0, target.width, target.height)
  context.drawImage(level, target.width / 2 - view.x * scale, target.height / 2 - view.y * scale, source.width * scale, source.height * scale)
}

/** Does this browser give back what was drawn? Against being recognised by it some give out noise instead, while the screen
    shows the picture as it is: everybody else would see the noise. A few steps of brightness are no harm. */
export function faithful(context: CanvasRect & CanvasFillStrokeStyles & CanvasImageData = canvas(16, 16)[1]): boolean {
  const drawn = [[30, 60, 220], [240, 200, 20], [220, 30, 30], [255, 255, 255]]
  drawn.forEach(([r, g, b], at) => {
    context.fillStyle = `rgb(${r} ${g} ${b})`
    context.fillRect((at % 2) * 8, at < 2 ? 0 : 8, 8, 8)
  })
  const found = context.getImageData(0, 0, 16, 16).data
  return found.every((value, at) => {
    const [x, y] = [(at >> 2) % 16, at >> 6]
    return Math.abs(value - (at % 4 === 3 ? 255 : drawn[(y < 8 ? 0 : 2) + (x < 8 ? 0 : 1)]![at % 4]!)) < 16
  })
}

/** What is sent: a picture drawn anew, with nothing in it but its pixels. */
export async function cut(source: Source, view: View): Promise<Cut> {
  const [square] = canvas(SIDE, SIDE)
  draw(square, source, view)
  const image = await new Promise<Blob | null>((resolve) => square.toBlob(resolve, 'image/png'))
  if (!image) throw new Error()
  return { image, address: square.toDataURL('image/png') }
}
