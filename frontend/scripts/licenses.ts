/** `licenses/packages.txt`: the license of every package whose code is in the page. The bundle decides which, not package.json.
    A package without a text of its own stops the build: whoever passes the page on has to pass that text on, too. */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'

export const PACKAGES = 'licenses/packages.txt'
/** Published without the text that its repository has: the package of the same repository that brings it. */
const SAME: Record<string, string> = { '@ionic/vue': '@ionic/core' }

/** Folder and name of the package that a module belongs to; the innermost, where one lies in another. */
export function packageOf(id: string): { folder: string; name: string } | null {
  const found = /^\0?(.*[\\/]node_modules[\\/])((?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/.exec(id)
  return found ? { folder: found[1]! + found[2]!, name: found[2]!.replaceAll('\\', '/') } : null
}

export function licenseText(folder: string): string | null {
  const files = existsSync(folder) ? readdirSync(folder).filter((file) => /^(licen[cs]e|copying|notice)([.-].*)?$/i.test(file)) : []
  return files.length ? files.sort().map((file) => readFileSync(join(folder, file), 'utf8').trim()).join('\n\n') : null
}

export function packageLicenses(): Plugin {
  return {
    name: 'anser:package-licenses',
    apply: 'build',
    generateBundle(_, bundle) {
      const found = new Map<string, string>()
      for (const part of Object.values(bundle)) {
        if (part.type !== 'chunk') continue
        for (const [id, module] of Object.entries(part.modules)) {
          const from = packageOf(id)
          // Nothing of it is left: a style sheet, whose fonts have a text of their own (licenses/noto-sans.txt).
          if (!from || !module.renderedLength) continue
          const about = JSON.parse(readFileSync(join(from.folder, 'package.json'), 'utf8')) as { version: string; license?: string }
          const other = SAME[from.name]
          const text = licenseText(from.folder) ?? (other ? licenseText(from.folder.slice(0, -from.name.length) + other) : null)
          if (!text) this.error(`${from.name} is in the page and brings no license text: scripts/licenses.ts`)
          found.set(`${from.name} ${about.version}`, `${from.name} ${about.version} (${about.license ?? 'see below'})\n\n${text}\n`)
        }
      }
      const texts = [...found].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, text]) => text)
      this.emitFile({ type: 'asset', fileName: PACKAGES, source: `Packages whose code is in this page, each with its license.\n\n${texts.join(`\n${'-'.repeat(80)}\n\n`)}` })
    },
  }
}
