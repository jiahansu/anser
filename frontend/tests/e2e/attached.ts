/** Pictures, videos, sounds and files as a person has them on the device. */
import type { Locator, Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'

export interface Given {
  name: string
  mimeType: string
  buffer: Buffer
}

/** `kind`: bits of a channel and the PNG's colour type. */
function packed(width: number, height: number, kind: [bits: number, type: number], rows: Buffer): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
    size.writeUInt32BE(data.length)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([size, body, sum])
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set(kind, 8)
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}
/** A real PNG of two colours, one above the other. */
export function png(width = 320, height = 200): Buffer {
  const row = (rgb: number[]) => Buffer.from([0, ...Array.from({ length: width }, () => rgb).flat()])
  const [above, below] = [row([29, 78, 216]), row([227, 195, 90])]
  return packed(width, height, [8, 2], Buffer.concat(Array.from({ length: height }, (_, y) => (y < height / 2 ? above : below))))
}
/** A small file that takes four bytes for each of its pixels once it is decoded. */
export const black = (side: number): Buffer => packed(side, side, [1, 0], Buffer.alloc((1 + Math.ceil(side / 8)) * side))
export const picture = (name: string, width?: number, height?: number): Given => ({ name, mimeType: 'image/png', buffer: png(width, height) })
export const plain = (name: string, size = 2048, mimeType = 'text/plain'): Given => ({ name, mimeType, buffer: Buffer.alloc(size, `${name}\n`) })

/** A real one of `tests/media/`: two seconds blue and two seconds gold, or a tone. Chromium has no HEVC: it plays the sound of hevc.mp4. */
export const media = (file: string): Buffer => readFileSync(new URL(`../media/${file}`, import.meta.url))

/** What the system's own picker would hand over. */
export const choose = (form: Locator, ...files: Given[]) => form.locator('input[type=file]').setInputFiles(files)

/** The colour in the middle of the upper half of a drawn picture; null while nothing is drawn. */
export const colour = (canvas: Locator) =>
  canvas.evaluate((el: HTMLCanvasElement) => (el.width < 2 ? null : [...el.getContext('2d')!.getImageData(Math.floor(el.width / 2), Math.floor(el.height / 4), 1, 1).data.slice(0, 3)]))
export const BLUE = [29, 78, 216]

/** Files dragged from outside: `over` holds them above `target`, `drop` lets go. The answer: the page kept the browser from opening them.
    A person sees the paper clip first: before it nothing listens, and an event comes once. */
export async function drag(page: Page, step: 'dragover' | 'drop' | 'dragleave', target: Locator, files: Given[]): Promise<boolean> {
  await page.locator('.attach').first().waitFor()
  const data = await page.evaluateHandle(
    (list) => {
      const transfer = new DataTransfer()
      for (const { name, mimeType, bytes } of list) transfer.items.add(new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], name, { type: mimeType }))
      return transfer
    },
    files.map(({ name, mimeType, buffer }) => ({ name, mimeType, bytes: buffer.toString('base64') })),
  )
  return target.evaluate((el, { step, data }) => !el.dispatchEvent(new DragEvent(step, { bubbles: true, cancelable: true, dataTransfer: data as DataTransfer })), { step, data })
}

/** Ctrl+V with files on the clipboard, and what a program may have put beside them. True: the page took them as files. */
export const paste = (box: Locator, files: Given[], beside: Record<string, string> = {}) =>
  box.evaluate(
    (el, { list, beside }) => {
      const data = new DataTransfer()
      for (const [type, text] of Object.entries(beside)) data.setData(type, text)
      for (const { name, mimeType, bytes } of list) data.items.add(new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], name, { type: mimeType }))
      return !el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
    },
    { list: files.map(({ name, mimeType, buffer }) => ({ name, mimeType, bytes: buffer.toString('base64') })), beside },
  )
