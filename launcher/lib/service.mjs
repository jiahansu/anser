/**
 * Started when its user signs in, and again after a crash. All of it is the user's own: no administrator, nothing outside their home.
 *
 * Adapted from Orca (https://github.com/stablyai/orca), src/cli/runtime/serve/supervision/serve-service-unit.ts and src/cli/server/serve-service.ts
 * at 3f7d0b97c36dc0dae3815ce3e64ed19836c8ed6b, MIT License, Copyright (c) 2026 Lovecast Inc. (licenses/orca.txt).
 */
import { spawn } from 'node:child_process'
import { existsSync, openSync, rmSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { writeText } from './files.mjs'
import { ask } from './processes.mjs'

/** @typedef {{name: string, command: string[], log: string, env: Record<string, string>}} What `command`: program and arguments, whole paths */

/** @param {string} text */
const xml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** launchd knows no end of trying: `run` has one (brake.mjs). The agents are children of its children: they stay when it goes.
 * @param {What} what */
export function launchAgent({ name, command, log, env }) {
  const strings = command.map((one) => `    <string>${xml(one)}</string>`).join('\n')
  const more = Object.entries(env).map(([key, value]) => `    <key>${xml(key)}</key>\n    <string>${xml(value)}</string>`).join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(name)}</string>
  <key>ProgramArguments</key>
  <array>
${strings}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${more}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>AbandonProcessGroup</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>ExitTimeOut</key>
  <integer>20</integer>
  <key>StandardOutPath</key>
  <string>${xml(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
</dict>
</plist>
`
}

/** systemd's own quoting: double quotes, backslashes, and \`%\` and \`$\` doubled against what it would put there. @param {string} text */
export const quoted = (text) => `"${text.replace(/%/g, '%%').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

/** @param {What} what */
export function unit({ command, log, env }) {
  const [program, ...args] = command
  return `[Unit]
Description=Anser: opens the agents of this account again
StartLimitIntervalSec=0

[Service]
ExecStart=${[quoted(program), ...args.map((one) => quoted(one).replace(/\$/g, '$$$$'))].join(' ')}
${Object.entries(env).map(([key, value]) => `Environment=${quoted(`${key}=${value}`)}`).join('\n')}
StandardOutput=append:${log.replace(/%/g, '%%')}
StandardError=inherit
Restart=on-failure
RestartSec=10
TimeoutStopSec=20
KillMode=process
TasksMax=infinity

[Install]
WantedBy=default.target
`
}

/** A service manager that did not do what it was told: its own words, for the user. */
export class ServiceError extends Error {}

/** @param {string} program @param {string[]} args */
async function must(program, args) {
  const { code, out, err } = await ask(program, args, { timeout: 40_000 })
  if (code !== 0) throw new ServiceError(`${[program, ...args].join(' ')}: ${(err || out).trim().slice(0, 300) || `exit ${code}`}`)
  return out
}

/** @typedef {{file: string, isThere: () => Promise<boolean>, install: () => Promise<void>, start: () => Promise<void>, stop: () => Promise<void>, remove: () => Promise<void>}} Service
 * `install`: from the next sign-in on; `start`: now. `stop` and `remove` close no agent. */

/** @param {What} what @returns {Service} */
function launchd(what) {
  const domain = `gui/${userInfo().uid}`
  const file = join(homedir(), 'Library', 'LaunchAgents', `${what.name}.plist`)
  const isLoaded = async () => (await ask('/bin/launchctl', ['print', `${domain}/${what.name}`])).code === 0
  const stop = async () => {
    if (!(await isLoaded())) return
    await ask('/bin/launchctl', ['bootout', `${domain}/${what.name}`], { timeout: 40_000 })
    for (let round = 0; (await isLoaded()) && round < 100; round += 1) await sleep(250)
    if (await isLoaded()) throw new ServiceError(`launchctl bootout ${domain}/${what.name}: it is still there`)
  }
  return {
    file,
    isThere: async () => existsSync(file),
    install: async () => writeText(file, launchAgent(what)),
    start: async () => {
      if (await isLoaded()) await must('/bin/launchctl', ['kickstart', `${domain}/${what.name}`])
      else await must('/bin/launchctl', ['bootstrap', domain, file])
    },
    stop,
    remove: async () => {
      await stop()
      rmSync(file, { force: true })
    }
  }
}

/** @param {What} what @returns {Service} */
function systemd(what) {
  const name = `${what.name}.service`
  const file = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd', 'user', name)
  return {
    file,
    isThere: async () => existsSync(file),
    install: async () => {
      writeText(file, unit(what))
      await must('systemctl', ['--user', 'daemon-reload'])
      await must('systemctl', ['--user', 'enable', name])
    },
    start: async () => void (await must('systemctl', ['--user', 'start', name])),
    stop: async () => void (await must('systemctl', ['--user', 'stop', name])),
    remove: async () => {
      if (!existsSync(file)) return
      await ask('systemctl', ['--user', 'disable', '--now', name], { timeout: 40_000 })
      rmSync(file, { force: true })
      await ask('systemctl', ['--user', 'daemon-reload'])
      await ask('systemctl', ['--user', 'reset-failed', name])
    }
  }
}

const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'

/** One argument as Windows programs take a command line apart. @param {string} text */
export const forWindows = (text) => `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`

/** Started at the sign-in, without a window; after a crash not before the next one. @param {What} what @returns {Service} */
function runKey(what) {
  const reg = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe')
  const isThere = async () => (await ask(reg, ['query', RUN, '/v', what.name])).code === 0
  return {
    file: `${RUN}\\${what.name}`,
    isThere,
    install: async () => void (await must(reg, ['add', RUN, '/v', what.name, '/t', 'REG_SZ', '/f', '/d', `conhost.exe --headless ${what.command.map(forWindows).join(' ')}`])),
    start: () => startDetached(what),
    stop: async () => {},
    remove: async () => {
      if (await isThere()) await must(reg, ['delete', RUN, '/v', what.name, '/f'])
    }
  }
}

/** What starts it on this system, null where nothing is known that could. @param {What} what @returns {Promise<Service | null>} */
export async function serviceFor(what) {
  if (process.platform === 'darwin') return launchd(what)
  if (process.platform === 'win32') return runKey(what)
  // A container or an older WSL has no manager for a user.
  if (process.platform === 'linux' && (await ask('systemctl', ['--user', 'show-environment'])).code === 0) return systemd(what)
  return null
}

/** Linux: do this account's services run when nobody is signed in? @returns {Promise<boolean | null>} null: not a question here */
export async function lingers() {
  const { code, out } = await ask('loginctl', ['show-user', String(userInfo().uid), '--property=Linger', '--value'])
  return process.platform !== 'linux' || code !== 0 ? null : out.trim() === 'yes'
}

export const linger = () => must('loginctl', ['enable-linger'])

/** Without a service: once, until the computer goes. @param {What} what @returns {Promise<void>} */
export function startDetached({ command: [program, ...args], log, env }) {
  const file = openSync(log, 'a', 0o600)
  const child = spawn(program, args, { detached: true, windowsHide: true, stdio: ['ignore', file, file], env: { ...process.env, ...env } })
  child.unref()
  return new Promise((resolve, reject) => {
    child.once('spawn', resolve)
    child.once('error', reject)
  })
}
