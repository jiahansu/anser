/** Pictures for the mock and the tests, painted here: nobody's photo, no file to keep. */
import { crc32, deflateSync } from 'node:zlib'

export type Paint = (x: number, y: number) => readonly [red: number, green: number, blue: number]

/** A PNG; `paint` gets the place in parts of the side, 0 to 1. */
export function png(width: number, height: number, paint: Paint): Buffer {
  const chunk = (kind: string, body: Buffer) => {
    const named = Buffer.concat([Buffer.from(kind, 'latin1'), body])
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
    length.writeUInt32BE(body.length)
    sum.writeUInt32BE(crc32(named))
    return Buffer.concat([length, named, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  // 8 bits a channel, red green blue.
  header.set([8, 2, 0, 0, 0], 8)
  const rows = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) rows.set(paint((x + 0.5) / width, (y + 0.5) / height).map(Math.round), y * (width * 3 + 1) + 1 + x * 3)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

const mix = (from: readonly number[], to: readonly number[], part: number) => from.map((value, at) => value + (to[at]! - value) * part) as [number, number, number]
/** Hills under an evening sky. */
export const HILLS: Paint = (x, y) => {
  if (Math.hypot(x - 0.68, y - 0.36) < 0.11) return [255, 236, 190]
  if (y > 0.78 + 0.05 * Math.sin(x * 9)) return [24, 50, 66]
  if (y > 0.62 + 0.08 * Math.sin(x * 6 + 1.2)) return [46, 88, 104]
  if (y > 0.52 + 0.1 * Math.sin(x * 4 + 3.4)) return [104, 132, 146]
  return mix([88, 116, 168], [246, 178, 130], Math.min(1, y / 0.6))
}
/** Four quarters, to see which part of a picture is where: red, green / blue, yellow. */
export const QUARTERS: Paint = (x, y) => (y < 0.5 ? (x < 0.5 ? [220, 30, 30] : [30, 160, 60]) : x < 0.5 ? [30, 60, 220] : [240, 200, 20])
/** A head and shoulders before a plain wall, in one of six colours. */
export const person = (colour: number): Paint => {
  const wall = ([[196, 214, 204], [238, 206, 176], [188, 204, 230], [226, 196, 206], [214, 214, 178], [202, 196, 226]] as const)[colour % 6]!
  const coat = ([[46, 88, 104], [150, 74, 52], [52, 72, 128], [122, 58, 88], [92, 98, 44], [84, 66, 132]] as const)[colour % 6]!
  return (x, y) => {
    if (Math.hypot((x - 0.5) / 0.19, (y - 0.42) / 0.23) < 1 && y > 0.32 + 0.12 * Math.abs(x - 0.42)) return [236, 200, 170]
    if (Math.hypot((x - 0.5) / 0.23, (y - 0.38) / 0.24) < 1) return [58, 44, 40]
    if (Math.hypot((x - 0.5) / 0.38, (y - 1.02) / 0.34) < 1) return coat
    return wall
  }
}
