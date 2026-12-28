/** Pictures to choose, painted by the tests themselves, and the dialog in which one is cut. */
import type { Locator, Page } from '@playwright/test'
import { png, QUARTERS, type Paint } from '../../mock/picture.ts'
import { dialog, expect, tr } from './app.ts'

export interface Chosen {
  name: string
  mimeType: string
  buffer: Buffer
}
/** Red and green above, blue and yellow below. */
export const quarters = (width = 1200, height = 900, paint: Paint = QUARTERS): Chosen => ({ name: 'quarters.png', mimeType: 'image/png', buffer: png(width, height, paint) })

/** What a phone hands over: a JPEG that lies on its side with a note how to turn it, and that says where it was taken. */
export async function photo(page: Page, width = 1600, height = 1200): Promise<Chosen> {
  const lying = await page.evaluate(
    ([w, h]) => {
      const canvas = document.createElement('canvas')
      ;[canvas.width, canvas.height] = [h!, w!]
      const context = canvas.getContext('2d')!
      // A quarter turn to the left of what the person saw: the viewer turns it back.
      context.translate(0, w!)
      context.rotate(-Math.PI / 2)
      for (const [x, y, color] of [[0, 0, '#dc1e1e'], [1, 0, '#1ea03c'], [0, 1, '#1e3cdc'], [1, 1, '#f0c814']] as const) {
        context.fillStyle = color
        context.fillRect((x * w!) / 2, (y * h!) / 2, w! / 2, h! / 2)
      }
      return canvas.toDataURL('image/jpeg', 0.92)
    },
    [width, height],
  )
  const jpeg = Buffer.from(lying.split(',')[1]!, 'base64')
  const exif = Buffer.alloc(82)
  exif.write('Exif\0\0MM\0*', 0, 'latin1')
  exif.writeUInt32BE(8, 10)
  exif.writeUInt16BE(2, 14)
  // Orientation: turn it a quarter to the right.
  exif.set([0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0], 16)
  // The place: a block of its own that names itself.
  exif.set([0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 38], 28)
  exif.writeUInt16BE(1, 44)
  exif.set([0, 0x1b, 0, 2, 0, 0, 0, 12, 0, 0, 0, 56], 46)
  exif.write('SecretPlace\0', 62, 'latin1')
  const head = Buffer.from([0xff, 0xe1, 0, exif.length + 2])
  return { name: 'IMG_0042.jpg', mimeType: 'image/jpeg', buffer: Buffer.concat([jpeg.subarray(0, 2), head, exif, jpeg.subarray(2)]) }
}

export const cutter = (page: Page): Locator => dialog(page).filter({ has: page.locator('.cutter') })
/** Straight to the hidden field; that the button opens it is a test of its own. */
export async function cutting(page: Page, chosen: Chosen = quarters()): Promise<Locator> {
  await dialog(page).locator('input[type=file]').setInputFiles(chosen)
  await expect(cutter(page).getByRole('heading', { name: tr('groupIcon.picture.title') })).toBeVisible()
  await page.waitForFunction(() => {
    const parts = document.querySelector('ion-modal:has(.cutter)')?.shadowRoot
    return parts && parts.getAnimations().every((animation) => animation.playState !== 'running') && getComputedStyle(parts.querySelector('.modal-wrapper')!).opacity === '1'
  })
  return cutter(page)
}
const COLORS: Record<string, [number, number, number]> = { red: [220, 30, 30], green: [30, 160, 60], blue: [30, 60, 220], yellow: [240, 200, 20], white: [255, 255, 255] }
const named = ([r, g, b]: number[]) => Object.entries(COLORS).find(([, color]) => Math.hypot(color[0] - r!, color[1] - g!, color[2] - b!) < 40)?.[0] ?? `${r},${g},${b}`
/** The colours of a picture or a canvas at places given in parts of its side, row by row. */
export async function colors(at: Locator, places: [number, number][] = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]): Promise<string[]> {
  const found = await at.evaluate((source, spots) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 100
    const context = canvas.getContext('2d', { willReadFrequently: true })!
    context.drawImage(source as HTMLCanvasElement | HTMLImageElement, 0, 0, 100, 100)
    return spots.map(([x, y]) => [...context.getImageData(x! * 100, y! * 100, 1, 1).data].slice(0, 3))
  }, places)
  return found.map(named)
}
export const middle = async (page: Page): Promise<string> => (await colors(cutter(page).locator('.frame canvas'), [[0.5, 0.5]]))[0]!
