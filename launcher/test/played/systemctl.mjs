#!/usr/bin/env node
/** Plays `systemctl --user` and `loginctl`, for a manager that has next to no environment. Its state lies beside it. */
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

const here = dirname(process.argv[1])
const [first, ...rest] = process.argv.slice(2)
if (basename(process.argv[1]) === 'loginctl') {
  if (first === 'show-user') console.log(existsSync(join(here, 'lingers')) ? 'yes' : 'no')
  else writeFileSync(join(here, 'lingers'), '')
  process.exit(0)
}
if (existsSync(join(here, 'no-bus'))) {
  console.error('Failed to connect to user scope bus')
  process.exit(1)
}
const [what, ...names] = rest.filter((one) => !one.startsWith('--'))
appendFileSync(join(here, 'told'), `${what} ${names.join(' ')}\n`)
const home = process.env.HOME ?? ''
const folder = join(home, '.config', 'systemd', 'user')
const file = join(folder, names[0] ?? '')
const pid = join(here, 'pid')
const words = (/** @type {string} */ line) => [...line.matchAll(/"((?:\\.|[^"\\])*)"/g)].map(([, one]) => one.replace(/\\(.)/g, '$1').replace(/%%/g, '%').replace(/\$\$/g, '$'))

if (what === 'show-environment') console.log(`HOME=${home}\nPATH=/usr/bin:/bin`)
else if (['enable', 'start'].includes(what) && !existsSync(file)) {
  console.error(`Unit ${names[0]} does not exist`)
  process.exit(1)
} else if (what === 'enable') {
  mkdirSync(join(folder, 'default.target.wants'), { recursive: true })
  rmSync(join(folder, 'default.target.wants', names[0]), { force: true })
  symlinkSync(file, join(folder, 'default.target.wants', names[0]))
} else if (what === 'start') {
  const unit = readFileSync(file, 'utf8')
  const [program, ...args] = words(/^ExecStart=(.*)$/m.exec(unit)?.[1] ?? '')
  const env = Object.fromEntries([...unit.matchAll(/^Environment=(.*)$/gm)].map(([, line]) => words(line)[0]).map((one) => [one.slice(0, one.indexOf('=')), one.slice(one.indexOf('=') + 1)]))
  if (existsSync(program)) {
    const child = spawn(program, args, { detached: true, stdio: 'ignore', env: { HOME: home, PATH: '/usr/bin:/bin', ...env } })
    writeFileSync(pid, String(child.pid))
    child.unref()
  }
} else if (what === 'stop' || what === 'disable') {
  try {
    process.kill(Number(readFileSync(pid, 'utf8')), 'SIGTERM')
  } catch {
    // It does not run.
  }
}
