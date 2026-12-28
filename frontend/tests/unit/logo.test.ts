/** The logo has one source, `doc/ui/brand/yanshu/`: what the page ships are copies. The home screen's names are the catalogues'. */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { LOCALES, setLocale, t } from '../../src/i18n/index.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
/** The page names the product itself: its copy of the mark has no name of its own. */
const unnamed = (svg: string) => svg.replace(/ role="img" aria-label="[^"]*"/, '')

it.each([
  ['src/assets/yanshu/mark.svg', 'mark.svg'],
  ['public/favicon.svg', 'tile.svg'],
  ['public/favicon-marked.svg', 'tile-marked.svg'],
])('%s is the approved %s', (copy, approved) => {
  expect(read(copy)).toBe(unnamed(read(`../doc/ui/brand/yanshu/${approved}`)))
})

it('each language has its manifest, with the name of the product in it, and the page points to it', async () => {
  document.head.innerHTML = read('index.html').match(/<link rel="manifest".*|<meta name="apple-mobile.*/g)!.join('')
  for (const language of LOCALES) {
    await setLocale(language)
    const href = document.querySelector('link[rel="manifest"]')!.getAttribute('href')
    expect(href).toBe(`/site.${language}.webmanifest`)
    expect(JSON.parse(read(`public${href}`))).toMatchObject({ name: t('common.app'), lang: document.documentElement.lang })
    expect(document.querySelector('meta[name="apple-mobile-web-app-title"]')!.getAttribute('content')).toBe(t('common.app'))
  }
})
