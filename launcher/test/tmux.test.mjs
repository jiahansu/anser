import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { find } from '../lib/find.mjs'
import { Tmux } from '../lib/tmux.mjs'
import { until } from './played/world.mjs'

const tmux = process.platform === 'win32' ? null : find('tmux')

test('a secret of many lines reaches the agent whole, and no command line', { skip: !tmux && 'no tmux here' }, async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'anser-'))
  const socket = join(folder, 's.tmux')
  t.after(() => {
    execFileSync(tmux ?? '', ['-S', socket, 'kill-server'])
    rmSync(folder, { recursive: true, force: true })
  })
  const program = join(folder, 'tmux')
  writeFileSync(program, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${folder}/args'\nexec '${tmux}' "$@"\n`, { mode: 0o755 })
  const KEY = `-----BEGIN KEY-----\n${'aB3dE6gH'.repeat(8)}\nhunter2secret\n\\"; export FAKED;\nends with a stroke \\`
  const place = new Tmux({ program, socket, settings: join(folder, 'tmux.conf'), env: {} })
  const open = async (/** @type {string} */ name, /** @type {Record<string, string>} */ env) => {
    const out = join(folder, `${name}.json`)
    await place.open({ name, run: name, cwd: folder, env: { PATH: process.env.PATH ?? '', HOME: folder, ...env }, command: [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.env)); setInterval(() => {}, 999)`] })
    return until(() => {
      try {
        return JSON.parse(readFileSync(out, 'utf8'))
      } catch {
        return null
      }
    }, name)
  }
  assert.equal((await open('a-1', { KEY, OLD: '1' })).KEY, KEY)
  const second = await open('a-2', { KEY: `${KEY}!` })
  assert.deepEqual([second.KEY, second.OLD], [`${KEY}!`, undefined])
  const args = readFileSync(join(folder, 'args'), 'utf8') + execFileSync(tmux ?? '', ['-S', socket, 'show-options', '-g'], { encoding: 'utf8' })
  for (const word of ['hunter2secret', 'aB3dE6gH', 'FAKED']) assert.ok(!args.includes(word), word)
})

test('which tmux it is, and why it did not open', { skip: process.platform === 'win32' && 'none there' }, async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'anser-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const program = join(folder, 'tmux')
  const place = new Tmux({ program, socket: join(folder, 's'), settings: join(folder, 'c'), env: {} })
  assert.equal(await place.version(), null)
  for (const [text, old] of /** @type {[string, boolean][]} */ ([['tmux 2.9a', true], ['tmux 3.0a', false], ['tmux next-3.7', false], ['tmux master', false]])) {
    writeFileSync(program, `#!/bin/sh\n[ "$1" = -V ] && echo '${text}' && exit\necho 'unknown option -- p' >&2; exit 1\n`, { mode: 0o755 })
    assert.deepEqual(await place.version(), { version: text.slice(5), old })
  }
  await assert.rejects(place.open({ name: 'a', run: 'r', cwd: folder, command: ['x'] }), /unknown option -- p/)
  // Not there just now is not "nothing is open".
  assert.deepEqual(await place.list(), [])
  writeFileSync(join(folder, 's'), '')
  rmSync(program)
  await assert.rejects(place.list())
})
