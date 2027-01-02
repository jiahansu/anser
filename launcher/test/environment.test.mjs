import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Environment, plainEnv } from '../lib/environment.mjs'

const options = { skip: process.platform === 'win32' && 'one environment for all there' }

/** @param {import('node:test').TestContext} t @param {string} body */
function shell(t, body) {
  const folder = mkdtempSync(join(tmpdir(), 'anser-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const path = join(folder, 'shell')
  writeFileSync(path, `#!/bin/sh\nhere='${folder}'\n${body}\n`)
  chmodSync(path, 0o755)
  return { folder, path }
}

test('what its user exports in the files of their shell, and nothing of the terminal or agent that started the launcher', options, async (t) => {
  const set = { CLAUDE_CODE_SESSION_ID: 'x', CODEX_THREAD_ID: 'x', CLAUDECODE: '1', SOME_TOKEN: 'of the agent', ANSER_LAUNCHER_HOME: '/x' }
  Object.assign(process.env, set)
  t.after(() => Object.keys(set).forEach((name) => delete process.env[name]))
  assert.deepEqual(Object.keys(set).filter((name) => name in plainEnv({})), [])
  const { path, folder } = shell(t, `echo "welcome <<hello>>"; echo noise >&2
echo "$*" > "$here/args"
export PROJECT="two
lines; \\$(x) 'q'" PATH="$PATH:/own/tools" TERM=odd TMUX=/x SHLVL=7 CLAUDE_CODE_MAX=5
shift 3; eval "$1"`)
  let asked = 0
  const environment = new Environment({ settings: () => ((asked += 1), { path: '/usr/bin:/bin' }), shell: path })
  const env = await environment.now()
  assert.equal(env.PROJECT, "two\nlines; $(x) 'q'")
  assert.equal(env.PATH, '/usr/bin:/bin:/own/tools')
  assert.equal(env.CLAUDE_CODE_MAX, '5', 'set by its user on purpose')
  assert.deepEqual(['TERM', 'TMUX', 'SHLVL', 'SOME_TOKEN', 'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'VSCODE_RESOLVING_ENVIRONMENT'].filter((name) => name in env), [])
  assert.match(readFileSync(join(folder, 'args'), 'utf8'), /^-i -l -c /)
  await environment.now()
  assert.equal(asked, 1, 'not for each of many agents')
})

test('a shell that hangs, or is none, costs its time and not the agent', options, async (t) => {
  const { path, folder } = shell(t, `(sleep 3; touch "$here/late") & sleep 30`)
  const log = []
  const environment = new Environment({ settings: () => ({ path: '/p' }), shell: path, limit: 300, log: (line) => log.push(line) })
  const begin = Date.now()
  assert.equal((await environment.now()).PATH, '/p')
  assert.ok(Date.now() - begin < 2000)
  assert.equal(log.length, 1)
  await sleep(3200)
  assert.ok(!existsSync(join(folder, 'late')), 'what it started goes on')
  for (const none of ['/no/such/shell', '/usr/bin/false']) assert.equal((await new Environment({ settings: () => ({ path: '/p' }), shell: none }).now()).PATH, '/p')
  // What the files start in the background holds the line open.
  const held = shell(t, `sleep 20 &\nshift 3; eval "$1"`)
  const soon = Date.now()
  assert.ok((await new Environment({ settings: () => ({}), shell: held.path }).now()).HOME)
  assert.ok(Date.now() - soon < 5000)
})
