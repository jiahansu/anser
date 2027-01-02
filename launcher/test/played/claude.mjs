#!/usr/bin/env node
/** Plays Claude Code as far as the launcher sees it: the file of a session, its first screens, its end. Steered by `behave.json` in its home. */
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const home = process.env.CLAUDE_CONFIG_DIR
const args = process.argv.slice(2)
const sessions = join(home, 'sessions')
const behave = existsSync(join(home, 'behave.json')) ? JSON.parse(readFileSync(join(home, 'behave.json'), 'utf8')) : {}

function startText() {
  if (process.platform === 'linux') {
    const stat = readFileSync('/proc/self/stat', 'utf8')
    return stat.slice(stat.lastIndexOf(') ') + 2).split(' ')[19]
  }
  if (process.platform === 'win32') return ''
  return execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(process.pid)], { env: { TZ: 'UTC', LC_ALL: 'C' }, encoding: 'utf8' }).trim()
}

if (args[0] === '--version') {
  console.log('9.8.7 (Claude Code)')
} else if (args[0] === 'agents') {
  const list = readdirSync(sessions).filter((name) => name.endsWith('.json')).map((name) => JSON.parse(readFileSync(join(sessions, name), 'utf8')))
  console.log(JSON.stringify(list.map(({ pid, sessionId, cwd, status, startedAt }) => ({ pid, sessionId, cwd, status, startedAt, kind: 'interactive' }))))
} else {
  appendFileSync(join(home, 'calls.jsonl'), JSON.stringify({ args, cwd: process.cwd(), env: process.env, pid: process.pid }) + '\n')
  if (behave.fails) process.exit(1)
  const file = join(sessions, `${process.pid}.json`)
  const end = () => {
    setTimeout(() => {
      rmSync(file, { force: true })
      process.exit(0)
    }, behave.ends_after ?? 0)
  }
  for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(signal, end)
  setInterval(() => {}, 1000)
  const open = () => {
    mkdirSync(sessions, { recursive: true })
    const entry = { entrypoint: process.env.PLAYED_ENTRY ?? 'cli', pid: process.pid, sessionId: args[args.indexOf('--resume') + 1], cwd: process.cwd(), startedAt: Date.now() - Math.round(process.uptime() * 1000), procStart: startText(), version: '9.8.7', kind: 'interactive', status: 'idle' }
    writeFileSync(file, JSON.stringify(entry))
    console.log('ready')
  }
  if (behave.asks) {
    console.log(behave.asks)
    const wait = setInterval(() => {
      if (!existsSync(join(home, 'answered'))) return
      clearInterval(wait)
      open()
    }, 50)
  } else open()
}
