/** Before browsers start on a Mac. Each page test leaves ports behind in WindowServer, and macOS ends the whole desktop session at
    about 300,000 of them; only signing out sets them back. A Linux container (`e2e-linux.sh`) costs none. */
import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const WARN = 150_000
export const STOP = 220_000
const LOCK = join(tmpdir(), 'anser-browser-tests.lock')

/** From the output of `top -l 1 -stats pid,command,ports`; null when it cannot be read there. */
export function portsIn(top: string): number | null {
  const found = /^\s*\d+[*+-]?\s+WindowServer\s+(\d+)/m.exec(top)
  return found ? Number(found[1]) : null
}

export function verdict(ports: number | null): { stop: boolean; say: string } {
  const count = ports?.toLocaleString('en-US')
  const remedy = 'Sign out of macOS and in again when it suits you: that sets them back.'
  if (ports === null) return { stop: false, say: 'The ports of WindowServer could not be read.' }
  if (ports > STOP) return { stop: true, say: `Not started: WindowServer holds ${count} ports, and macOS ends the desktop session at about 300,000. ${remedy}` }
  return { stop: false, say: ports > WARN ? `Careful: WindowServer holds ${count} ports; above ${STOP.toLocaleString('en-US')} no browser test starts. ${remedy}` : '' }
}

const TAKES_VALUE = /^(-[cjx]|--(config|workers|reporter|timeout|global-timeout|retries|repeat-each|max-failures|output|trace|project|shard|tsconfig))$/
const NARROWS = /^(-g|--(grep|last-failed|only-changed|test-list|list|help|ui|debug))(=|$)/

/** Whether `playwright test <args>` runs every spec: no file and no pattern named. One language or one width is still a whole run. */
export function isWhole(args: string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (NARROWS.test(arg) || !arg.startsWith('-')) return false
    if (TAKES_VALUE.test(arg)) i += 1
  }
  return true
}

function alive(pid: number): boolean {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

/** One whole run at a time on this Mac, whichever checkout it is of: the process that has it, or null when it is ours now. */
export function takeLock(file = LOCK): number | null {
  for (;;) {
    try {
      writeFileSync(file, String(process.pid), { flag: 'wx' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const holder = Number(readFileSync(file, 'utf8'))
      if (holder && alive(holder)) return holder
      rmSync(file, { force: true }) // of a run that broke off
      continue
    }
    process.on('exit', () => rmSync(file, { force: true }))
    return null
  }
}

function refuse(why: string): never {
  console.error(why)
  process.exit(1)
}

/** Ends the process when browsers must not start. `inLinux`: what does a whole run without a Mac's browsers, where there is such a thing. */
export function beforeBrowsers(whole: boolean, inLinux?: string): void {
  // The workers read the same configuration.
  if (process.platform !== 'darwin' || process.env.ANSER_MAC_ASKED) return
  process.env.ANSER_MAC_ASKED = '1'
  if (whole && inLinux && !process.env.E2E_ON_MAC) refuse(`All page tests belong in Linux: ${inLinux}. On this Mac name the files you need (E2E_ON_MAC=1 runs all here).`)
  let top = ''
  try {
    top = execFileSync('top', ['-l', '1', '-stats', 'pid,command,ports'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  } catch {
    // `verdict` says so.
  }
  const { stop, say } = verdict(portsIn(top))
  if (stop) refuse(say)
  if (say) console.warn(say)
  const holder = whole ? takeLock() : null
  if (holder) refuse(`Another whole browser test runs on this Mac (process ${holder}): one at a time.`)
}
