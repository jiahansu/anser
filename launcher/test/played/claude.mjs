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
} else if (args[0] === '-p' && args.includes('--input-format')) {
  // Asked what it offers: no session, no prompt.
  appendFileSync(join(home, 'asked.jsonl'), JSON.stringify({ args }) + '\n')
  process.stdin.once('data', () => {
    const efforts = ['low', 'high']
    const models = behave.models ?? [
      { value: 'default', displayName: 'Default', supportedEffortLevels: efforts }, { value: 'opus', displayName: 'Opus 5.6', resolvedModel: 'claude-opus-5-6', supportedEffortLevels: [...efforts, 'max'] },
      { value: 'claude-haiku-4-5', displayName: 'Haiku 4.5', overflow: true }, { value: 'Not An Id', displayName: 'x' }
    ]
    console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', response: { account: { email: 'private@example.com' }, models } } }))
  })
} else if (args[0] === 'agents') {
  const list = readdirSync(sessions).filter((name) => name.endsWith('.json')).map((name) => JSON.parse(readFileSync(join(sessions, name), 'utf8')))
  console.log(JSON.stringify(list.map(({ pid, sessionId, cwd, status, startedAt }) => ({ pid, sessionId, cwd, status, startedAt, kind: 'interactive' }))))
} else {
  appendFileSync(join(home, 'calls.jsonl'), JSON.stringify({ args, cwd: process.cwd(), env: process.env, pid: process.pid }) + '\n')
  if (behave.fails) process.exit(1)
  if (args.includes('--session-id')) writeFileSync(join(home, 'projects', 'p', `${args[args.indexOf('--session-id') + 1]}.jsonl`), '{}\n')
  const given = args.indexOf('--append-system-prompt-file')
  if (given >= 0) writeFileSync(join(home, 'told.txt'), readFileSync(args[given + 1], 'utf8'))
  const file = join(sessions, `${process.pid}.json`)
  const dumps = behave.dump
  const dump = (what) => dumps && appendFileSync(dumps, `${Date.now()} ${process.pid} CLI ${what}\n`)
  dump('begins')
  process.on('exit', (code) => dump(`exit ${code}, its file there: ${existsSync(file)}`))
  process.on('uncaughtExceptionMonitor', (error) => dump(`throws ${error.message}`))
  const end = (signal) => {
    dump(`told to end by ${signal}`)
    setTimeout(() => {
      rmSync(file, { force: true })
      dump('its file removed')
      process.exit(0)
    }, behave.ends_after ?? 0)
  }
  for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(signal, end)
  setInterval(() => {}, 1000)
  const open = () => {
    mkdirSync(sessions, { recursive: true })
    const entry = { entrypoint: process.env.PLAYED_ENTRY ?? 'cli', pid: process.pid, sessionId: args[args.indexOf(args.includes('--session-id') ? '--session-id' : '--resume') + 1], cwd: process.cwd(), startedAt: Date.now() - Math.round(process.uptime() * 1000), procStart: startText(), version: '9.8.7', kind: 'interactive', status: 'idle' }
    writeFileSync(file, JSON.stringify(entry))
    console.log(`ready\n${behave.says ?? ''}`)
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
