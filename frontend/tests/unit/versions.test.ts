// The list of versions on the page "About" (src/lib/versions.ts), and the way the release job reads its first number.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { date } from '../../src/lib/format.ts'
import { VERSIONS } from '../../src/lib/versions.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const numbers = (version: string) => version.split('.').map(Number)

test('newest first, each version once, each with a day and something to say', () => {
  for (const { version, day, notes } of VERSIONS) {
    expect(version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(new Date(`${day}T00:00Z`).toISOString().slice(0, 10)).toBe(day)
    expect(notes.length).toBeGreaterThan(0)
    // The texts of this version, not of the one it was copied from.
    expect(notes.filter((note) => !note.startsWith(`about.v${version.replaceAll('.', '_')}.`))).toEqual([])
  }
  VERSIONS.slice(1).forEach((older, index) => {
    const newer = VERSIONS[index]!
    const [a, b] = [numbers(newer.version), numbers(older.version)]
    const first = a.findIndex((n, i) => n !== b[i])
    expect(a[first], `${newer.version} above ${older.version}`).toBeGreaterThan(b[first]!)
    expect(newer.day >= older.day).toBe(true)
  })
})

test('a day is the same day wherever the reader is', () => {
  expect(date('2026-12-30')).toBe('2026/12/30')
})

test('the release job reads the number of the first one', () => {
  const job = readFileSync(join(ROOT, '.github/workflows/release.yml'), 'utf8')
  const read = /page=\$\((grep .+ frontend\/src\/lib\/versions\.ts .+)\)$/m.exec(job)
  expect(read).not.toBeNull()
  expect(execFileSync('bash', ['-c', read![1]!], { cwd: ROOT, encoding: 'utf8' }).trim()).toBe(VERSIONS[0].version)
})
