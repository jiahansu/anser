/** The logo of whoever runs this hub, above the product's own. nginx serves the folder `/brand/`: `public/brand/`, which names none, or what
    an installation puts in its place (docker-compose.yml, `BRAND_DIR`). So its logo is never part of the build, nor of an image. */
import { shallowRef } from 'vue'

export interface Logo {
  /** Whose it is, for who cannot see it. */
  name: string
  src: string
  /** In CSS pixels. The height follows from the picture; named, it keeps the room until the picture is here. */
  width: number
  height?: number
}
export const logo = shallowRef<Logo | null>(null)

/** `brand.json` as this page takes it. Null when it is anything else: then none is drawn, and nothing broken. */
export function readLogo(told: unknown): Logo | null {
  const { name, logo: file, width, height } = (told ?? {}) as Record<string, unknown>
  if (typeof name !== 'string' || !name || typeof file !== 'string' || !/^\w[\w.-]*$/.test(file)) return null
  if (typeof width !== 'number' || !(width >= 16 && width <= 240)) return null
  return { name, src: `/brand/${file}`, width, ...(typeof height === 'number' && height > 0 ? { height } : {}) }
}

/** Asked once, at the start of a visit. */
export async function loadLogo(): Promise<void> {
  const response = await fetch('/brand/brand.json').catch(() => null)
  logo.value = response?.ok ? readLogo(await response.json().catch(() => null)) : null
}
