/**
 * Is this still the process that it was? A number alone is no proof: after a reboot another program has it.
 *
 * Adapted from Orca (https://github.com/stablyai/orca), src/main/runtime/agent-session/ownership/agent-session-process-identity-probe.ts at
 * 3f7d0b97c36dc0dae3815ce3e64ed19836c8ed6b, MIT License, Copyright (c) 2026 Lovecast Inc. (licenses/orca.txt).
 */
import { execFile } from 'node:child_process'
import { appendFileSync, readdirSync, readFileSync } from 'node:fs'
import { uptime } from 'node:os'
import { mustTell, STEPS, unpacked } from './windows.mjs'

/** @typedef {{start: number | null, ticks?: string, ended: boolean}} Seen `start` null: the system answers, and keeps that to itself */

const TOLERANCE_MS = 2000
/** Not for a release: what Windows said, and what was made of it. @param {any[]} what */
export const dump = (...what) => process.env.ANSER_DUMP_PROCESSES && appendFileSync(process.env.ANSER_DUMP_PROCESSES, `${Date.now()} ${process.pid} ${what.map((one) => (typeof one === 'string' ? one : JSON.stringify(one))).join(' ')}\n`)
/** The clock may have been set since. */
const CLOCK_MS = 60_000

/** @param {string} program @param {string[]} args @param {{timeout?: number, env?: NodeJS.ProcessEnv, cwd?: string}} [options]
 * @returns {Promise<{code: number | null, out: string, err: string}>} never rejects: null is "did not run or not in time" */
export const ask = (program, args, { timeout = 10_000, env, cwd } = {}) =>
  new Promise((resolve) => {
    // What npm installs on Windows is a script, which only the shell there can start; words that it could take for its own are not given to it.
    const shell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(program)
    if (shell && !args.every((one) => /^[\w-]+$/.test(one))) return resolve({ code: null, out: '', err: '' })
    execFile(shell ? `"${program}"` : program, args, { timeout, env, cwd, shell, windowsHide: true, maxBuffer: 16 * 1024 * 1024, killSignal: 'SIGKILL' }, (error, out, err) => {
      const code = error ? (typeof error.code === 'number' ? error.code : null) : 0
      resolve({ code, out: String(out), err: String(err) })
    })
  })

/** False only when the system says that there is no such process. @param {number} pid */
export function isThere(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code !== 'ESRCH'
  }
}

/** @param {number} pid @returns {Seen | null} */
function readLinux(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    // The name may hold spaces and brackets: the fields begin after its last one.
    const fields = stat.slice(stat.lastIndexOf(') ') + 2).split(' ')
    const boot = /^btime\s+(\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))?.[1]
    if (!boot || !/^\d+$/.test(fields[19] ?? '')) return null
    return { start: Number(boot) * 1000 + Number(fields[19]) * 10, ticks: fields[19], ended: /^[ZXx]$/.test(fields[0]) }
  } catch {
    return null
  }
}

/** @param {number[]} pids @returns {Promise<Map<number, Seen>>} */
async function readMac(pids) {
  /** @type {Map<number, Seen>} */
  const found = new Map()
  // In UTC and English, whatever the user's: read as local time every living session looked dead.
  const { out } = await ask('/bin/ps', ['-o', 'pid=,stat=,lstart=', '-p', pids.join(',')], { env: { TZ: 'UTC', LC_ALL: 'C' } })
  for (const line of out.split('\n')) {
    const match = /^\s*(\d+)\s+([A-Z?][A-Za-z<+]*)\s+(\w{3} \w{3}\s+\d+ [\d:]+ \d{4})\s*$/.exec(line)
    const start = match && Date.parse(`${match[3]} UTC`)
    if (match && start) found.set(Number(match[1]), { start, ended: match[2].startsWith('Z') || match[2].includes('E') })
  }
  return found
}

/** @param {number[]} pids @returns {Promise<Map<number, Seen>>} */
async function readWindows(pids) {
  const there = pids.filter(isThere)
  const asked = Date.now()
  const lines = there.length ? await mustTell('starts', there.join(',')).catch((error) => (dump('starts refused', error.message), [])) : []
  dump('starts', there, lines, `${Date.now() - asked}ms`, 'there after it:', there.filter(isThere))
  return new Map(lines.map((line) => line.split(' ')).map(([pid, start]) => [Number(pid), { start: start === '-' ? null : Number(start), ended: false }]))
}

/** @param {number[]} pids @returns {Promise<Map<number, Seen>>} what the system tells of them; one that is missing here is not known */
export async function read(pids) {
  const wanted = [...new Set(pids)].filter((pid) => Number.isSafeInteger(pid) && pid > 0)
  if (!wanted.length) return new Map()
  if (process.platform === 'darwin') return readMac(wanted)
  if (process.platform === 'win32') return readWindows(wanted)
  return new Map(wanted.flatMap((pid) => {
    const seen = readLinux(pid)
    return seen ? [[pid, seen]] : []
  }))
}

/**
 * @typedef {{pid: number, start: number | null, ticks?: string, by?: number}} Process `start` in milliseconds; null: not known. `by`: at that
 *   time it ran already, so whoever has its number and began later is another one
 * @param {Process[]} list
 * @returns {Promise<('alive' | 'gone' | 'unknown')[]>} "unknown" is never to be read as "gone"
 */
export async function identify(list) {
  const seen = await read(list.map((one) => one.pid))
  const boot = Date.now() - uptime() * 1000 - CLOCK_MS
  const states = list.map(({ pid, start, ticks, by }) => {
    // 0 and less mean whole groups to the system.
    if (!Number.isSafeInteger(pid) || pid <= 0) return 'unknown'
    if (!isThere(pid)) return 'gone'
    const now = seen.get(pid)
    if (now?.ended) return 'gone'
    if (!now || now.start === null) {
      // Once it was told, and now it is refused: another account's. Else, whatever has that number: what ran before the computer came up does not
      // run. Windows counts on from before a shutdown with its "fast startup".
      return (now && start !== null) || (start ?? by ?? Infinity) < boot ? 'gone' : 'unknown'
    }
    if (ticks !== undefined && now.ticks !== undefined) return ticks === now.ticks ? 'alive' : 'gone'
    if (start === null) return by === undefined ? 'unknown' : now.start <= by + TOLERANCE_MS ? 'alive' : 'gone'
    return Math.abs(now.start - start) <= TOLERANCE_MS ? 'alive' : 'gone'
  })
  for (const [index, one] of list.entries()) if (states[index] === 'gone') dump('gone', one, 'seen', seen.get(one.pid) ?? 'nothing', 'there now:', isThere(one.pid))
  return /** @type {('alive' | 'gone' | 'unknown')[]} */ (states)
}

/** What it is known by later. On Linux also the ticks: the start as a time moves when the clock is set. @param {number} [pid] @returns {Promise<Process>} */
export async function self(pid = process.pid) {
  const now = (await read([pid])).get(pid)
  return { pid, start: now?.start ?? null, ...(now?.ticks !== undefined && { ticks: now.ticks }), ...(!now && { by: Date.now() }) }
}

/** Who started whom, for these and those above them at least. Throws when nobody says it. @param {number[]} pids @returns {Promise<Map<number, number>>} */
export async function parents(pids) {
  if (!pids.length) return new Map()
  if (process.platform === 'linux') {
    return new Map(readdirSync('/proc').filter((name) => /^\d+$/.test(name)).flatMap((name) => {
      try {
        const stat = readFileSync(`/proc/${name}/stat`, 'utf8')
        return [[Number(name), Number(stat.slice(stat.lastIndexOf(') ') + 2).split(' ')[1])]]
      } catch {
        return []
      }
    }))
  }
  if (process.platform === 'win32') {
    const all = (await mustTell('above', pids.join(','))).map((line) => line.split(' ').map(Number))
    const starts = new Map(all.map(([pid, , start]) => [pid, start]))
    // The number of one that has ended stays with its children, and may be another's by now: that one is younger.
    return new Map(all.filter(([, parent, start]) => (starts.get(parent) ?? Infinity) <= start).map(([pid, parent]) => [pid, parent]))
  }
  const { out } = await ask('/bin/ps', ['-A', '-o', 'pid=,ppid='])
  return new Map(out.trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number)).map(([pid, parent]) => [pid, parent]))
}

/** How many steps it is below this one, 0 when it is the same; null: not below it. For a `claude` that is a script around the real one.
 * @param {number} pid @param {number} by @param {Map<number, number>} all @returns {number | null} */
export function below(pid, by, all) {
  for (let step = 0; step < STEPS && pid > 1; step += 1) {
    if (pid === by) return step
    pid = all.get(pid) ?? 0
  }
  return null
}

/** Processes that were started for this conversation: one that still asks something has told nobody else. Not tmux, nor a shell with a line of
 * commands: their arguments name what they started once. @param {string} session @returns {Promise<number[]>} */
export async function startedFor(session) {
  /** @type {[number, string[]][]} */
  let all = []
  if (process.platform === 'linux') {
    all = readdirSync('/proc').filter((name) => /^\d+$/.test(name)).map((name) => {
      try {
        return [Number(name), readFileSync(`/proc/${name}/cmdline`, 'utf8').split('\0')]
      } catch {
        return [Number(name), []]
      }
    })
  } else {
    // Nothing else may get into what Windows is asked.
    if (process.platform === 'win32' && !/^[0-9a-f-]{36}$/.test(session)) throw new Error('no id of a conversation')
    const told = process.platform === 'win32' ? await mustTell('with', session) : (await ask('/bin/ps', ['axww', '-o', 'pid=,command='])).out.split('\n')
    const lines = process.platform === 'win32' ? told.map((line) => line.replace(/ .*/, (text) => ` ${unpacked(text.trim()).replaceAll('"', '')}`)) : told
    all = lines.map((line) => /^\s*(\d+) (.*)$/.exec(line)).flatMap((match) => (match ? [[Number(match[1]), match[2].split(' ')]] : []))
  }
  return all.filter(([, words]) => {
    const at = words.findIndex((one, index) => one === session && /^(--resume|-r|--session-id|--conversation)$/.test(words[index - 1]) || /^--(resume|session-id|conversation)=/.test(one) && one.endsWith(`=${session}`))
    return at > 0 && !/(^|\/)tmux/.test(words[0]) && !words.slice(1, at).includes('-c')
  }).map(([pid]) => pid)
}
