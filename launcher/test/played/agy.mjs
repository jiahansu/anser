#!/usr/bin/env node
/** Plays Antigravity as far as the launcher sees it: a held file for each open conversation, which stays behind. Steered by `behave.json` in its home. */
import { randomUUID } from 'node:crypto'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Beside itself, and never by HOME: that is the one of whoever runs the tests.
const home = join(dirname(fileURLToPath(import.meta.url)), '.gemini', 'antigravity-cli')
if (!existsSync(home)) throw new Error('not in a played computer')
const args = process.argv.slice(2)
const behave = existsSync(join(home, 'behave.json')) ? JSON.parse(readFileSync(join(home, 'behave.json'), 'utf8')) : {}

if (args[0] === '--version') {
  console.log('1.6.7')
} else if (args[0] === 'models') {
  if (process.env.AGY_CLI_DISABLE_AUTO_UPDATE !== 'true') process.exit(3)
  console.error('Fetching available models...')
  console.log(behave.models ?? 'gem-4-neon-high\tGem Neon (High)\ngem-4-neon-low\tGem Neon (Low)\ngem-pro-neon\tOrchestrator (Neon)\nNot An Id\tX (Low)\nno tab')
} else {
  appendFileSync(join(home, 'calls.jsonl'), JSON.stringify({ args, cwd: process.cwd(), env: process.env, pid: process.pid }) + '\n')
  mkdirSync(join(home, 'presence'), { recursive: true })
  /** @type {number | undefined} */
  let held
  const open = () => {
    const first = held === undefined
    if (held !== undefined) closeSync(held)
    const given = args.includes('--conversation') ? args[args.indexOf('--conversation') + 1] : ''
    const known = (/** @type {string} */ one) => join(home, 'conversations', `${one}.db`)
    mkdirSync(join(home, 'conversations'), { recursive: true })
    // One that is not there: a new one, without a word.
    const id = first && given && existsSync(known(given)) && !behave.forgets ? given : randomUUID()
    writeFileSync(known(id), 'its messages')
    held = openSync(join(home, 'presence', `${id}.lock`), 'w')
    writeFileSync(join(home, `is-${process.pid}`), id)
  }
  // `/clear`: the same process, another conversation.
  process.on('SIGUSR2', open)
  setInterval(() => {}, 1000)
  const begin = () => {
    open()
    if (behave.permission) console.log('hub/join_group\nAllow calling this tool?\n> 1. Yes, allow tool call\n  2. Yes, and always allow\n  3. No, deny tool call')
    // It reads only now what it was given.
    setTimeout(() => {
      const file = /in the file (.+) : /.exec(args.at(-1) ?? '')?.[1]
      if (file && existsSync(file)) writeFileSync(join(home, 'told.txt'), readFileSync(file, 'utf8'))
    }, 700)
  }
  if (behave.asks) {
    console.log(behave.asks)
    const wait = setInterval(() => {
      if (!existsSync(join(home, 'answered'))) return
      clearInterval(wait)
      begin()
    }, 50)
  } else begin()
}
