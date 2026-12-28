/** Pixels with their colour profile, for `createImageBitmap`: it reads a profile out of a file only, so they become one, a
    PNG that is not compressed. Without a profile they go as they are. */

const TABLE = new Uint32Array(256).map((_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
  return n >>> 0
})
type Bytes = Uint8Array<ArrayBuffer>
const word = (value: number): Bytes => {
  const four = new Uint8Array(4)
  new DataView(four.buffer).setUint32(0, value)
  return four
}
function chunk(name: string, data: Bytes): Bytes[] {
  const title = new TextEncoder().encode(name)
  let sum = ~0
  for (const part of [title, data]) for (const byte of part) sum = TABLE[(sum ^ byte) & 255]! ^ (sum >>> 8)
  return [word(data.length), title, data, word(~sum >>> 0)]
}

/** The longest piece that zlib stores as it is. */
const PIECE = 65_535
function stored(raw: Bytes): Bytes {
  const pieces = Math.ceil(raw.length / PIECE)
  const out = new Uint8Array(2 + raw.length + pieces * 5 + 4)
  out.set([0x78, 1])
  let at = 2
  for (let n = 0; n < pieces; n++) {
    const piece = raw.subarray(n * PIECE, (n + 1) * PIECE)
    out.set([n === pieces - 1 ? 1 : 0, piece.length & 255, piece.length >> 8, ~piece.length & 255, (~piece.length >> 8) & 255], at)
    out.set(piece, at + 5)
    at += 5 + piece.length
  }
  let [a, b] = [1, 0]
  for (let n = 0; n < raw.length; ) {
    // So many fit before the sums do no more.
    for (const end = Math.min(n + 3800, raw.length); n < end; n++) {
      a += raw[n]!
      b += a
    }
    a %= 65_521
    b %= 65_521
  }
  out.set(word(((b << 16) | a) >>> 0), at)
  return out
}

/** For all parts of one picture. The pixels: RGBA. */
export async function wrapped(profile: Bytes | null): Promise<(pixels: Uint8ClampedArray<ArrayBuffer>, width: number, height: number) => ImageBitmapSource> {
  if (!profile) return (pixels, width, height) => new ImageData(pixels, width, height)
  const zlib = new CompressionStream('deflate')
  const packing = zlib.writable.getWriter()
  void packing.write(profile)
  void packing.close()
  const packed = new Uint8Array(await new Response(zlib.readable).arrayBuffer())
  // Its name, "i", and how it is packed.
  const colours = chunk('iCCP', new Uint8Array([105, 0, 0, ...packed]))
  return (pixels, width, height) => {
    const wide = width * 4
    const rows = new Uint8Array((wide + 1) * height)
    for (let y = 0; y < height; y++) rows.set(pixels.subarray(y * wide, (y + 1) * wide), y * (wide + 1) + 1)
    const head = new Uint8Array([...word(width), ...word(height), 8, 6, 0, 0, 0])
    const start = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    return new Blob([start, ...chunk('IHDR', head), ...colours, ...chunk('IDAT', stored(rows)), ...chunk('IEND', new Uint8Array())], { type: 'image/png' })
  }
}
