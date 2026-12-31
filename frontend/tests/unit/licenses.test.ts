// The license texts that go with the page (scripts/licenses.ts).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'vite'
import { afterEach, expect, test } from 'vitest'
import { PACKAGES, packageLicenses, packageOf } from '../../scripts/licenses.ts'

const made: string[] = []
afterEach(() => made.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true })))

/** A page of two packages, one of them used, and the text that comes of it. */
async function built(files: Record<string, string>): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'anser-licenses-'))
  made.push(root)
  const write = (path: string, text: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  write('main.js', "import { used } from '@some/used'\nimport 'unused'\nconsole.log(used)\n")
  for (const name of ['@some/used', 'unused']) {
    write(`node_modules/${name}/package.json`, JSON.stringify({ name, version: '1.2.3', license: 'MIT', type: 'module', main: 'index.js', sideEffects: false }))
    write(`node_modules/${name}/index.js`, 'export const used = Math.random()\n')
  }
  for (const [path, text] of Object.entries(files)) write(path, text)
  const result = await build({ configFile: false, root, logLevel: 'silent', build: { write: false, rolldownOptions: { input: join(root, 'main.js') } }, plugins: [packageLicenses()] })
  const parts = [result].flat().flatMap((one) => ('output' in one ? one.output : []))
  const file = parts.find((part) => part.fileName === PACKAGES)
  return file?.type === 'asset' ? String(file.source) : ''
}

test('the package a module belongs to, the innermost one', () => {
  expect(packageOf('/x/node_modules/vue/dist/a.js')).toEqual({ folder: '/x/node_modules/vue', name: 'vue' })
  expect(packageOf('\0/x/node_modules/@a/b/node_modules/@c/d/e.js?used')).toEqual({ folder: '/x/node_modules/@a/b/node_modules/@c/d', name: '@c/d' })
  expect(packageOf('/x/src/main.ts')).toBeNull()
})

test('what is in the page brings its text, what is not stays away', async () => {
  const text = await built({ 'node_modules/@some/used/LICENSE.md': 'Text of the used one', 'node_modules/unused/LICENSE': 'Text of the other' })
  expect(text).toContain('@some/used 1.2.3 (MIT)\n\nText of the used one')
  expect(text).not.toContain('unused')
})

test('without a text there is no page', async () => {
  await expect(built({})).rejects.toThrow('@some/used is in the page and brings no license text')
})
