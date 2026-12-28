/** `#heic-decoder` of a page built without one, which is the default (vite.config.ts, HEIC_DECODER). */
export interface Decoder {
  /** Addresses on this site. */
  script: string
  wasm: string
  /** Whose it is, its licenses, its source. */
  notice: string
}

export default null as Decoder | null
