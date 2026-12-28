/** The decoder for HEIC as the page finds it: `#heic-decoder` with HEIC_DECODER=1 (vite.config.ts). Each file is served as it
    is, never bundled with ours: the license wants it replaceable. */
import script from './built/page/libheif.js?url'
import wasm from './built/page/libheif.wasm?url'
import notice from './built/page/libheif.txt?url'
import type { Decoder } from '../../src/lib/noDecoder.ts'

export default { script, wasm, notice } as Decoder | null
