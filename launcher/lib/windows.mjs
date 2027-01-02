/**
 * What only Windows itself can tell, by one PowerShell that answers line by line and goes when nobody has asked for a while: to start one for each
 * question takes longer than all its answers.
 *
 * Nothing but .NET in it: a cmdlet is first looked for in all modules, which took longer than 20 s on some computers, and finds those of
 * PowerShell 7 where that one has started us. Its answers are ASCII; text comes in base64.
 *
 * When a process began is refused to us for those of other accounts, and a number of before a reboot is often one of theirs by now: WMI tells it,
 * but takes longer. It is asked for single processes only: asked for all, by several at once, it refuses everything for minutes ("Quota violation").
 */
import { spawn } from 'node:child_process'
import { join } from 'node:path'

/** Longer than from one look to the next. It goes with whoever started it. */
const IDLE_MS = 45_000
/** For the second time that it is asked; the first has half of it, for somebody may wait. Shorter only in tests. */
export const limit = { ms: 20_000 }
const system = () => process.env.SystemRoot ?? 'C:\\Windows'
/** Whole paths: by its name alone one that lies in the current folder would be taken. */
export const inSystem = (/** @type {string[]} */ ...names) => join(system(), 'System32', ...names)
export const powershell = () => inSystem('WindowsPowerShell', 'v1.0', 'powershell.exe')

/** Without the modules of PowerShell 7. @param {NodeJS.ProcessEnv} [env] */
export const plain = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'))

/** How far up from a process its parents are looked at. */
export const STEPS = 6
const TEXT = '[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$t))'
const SCRIPT = `
$o = [Console]::Out
while ($null -ne ($l = [Console]::In.ReadLine())) {
  $a = $l.Split(' ')
  try {
    switch ($a[0]) {
      'starts' { foreach ($i in $a[1].Split(',')) {
        $s = $null; $w = $false
        $q = ''; try { $s = [Diagnostics.Process]::GetProcessById([int]$i).StartTime } catch { $q = $_.Exception.Message -replace '\\s+', '_' }
        if (-not $s) { try { foreach ($p in ([wmisearcher]"select CreationDate from Win32_Process where ProcessId = $([int]$i)").Get()) { $w = $true; if ($p.CreationDate) { $s = [Management.ManagementDateTimeConverter]::ToDateTime($p.CreationDate) } } } catch { $w = $false } }
        if ($s) { $o.WriteLine("$i $(([DateTimeOffset]$s).ToUnixTimeMilliseconds())") } elseif ($w) { $o.WriteLine("$i - $q") }
      } }
      'above' { $h = @{}; foreach ($i in $a[1].Split(',')) { $n = [int]$i; for ($j = 0; $j -lt ${STEPS} -and $n -gt 0; $j++) {
        if ($h.Contains($n)) { $n = $h[$n]; continue }
        $u = 0
        foreach ($p in ([wmisearcher]"select ProcessId, ParentProcessId, CreationDate from Win32_Process where ProcessId = $n").Get()) { if ($p.CreationDate) { $u = [int]$p.ParentProcessId; $o.WriteLine("$n $u $(([DateTimeOffset][Management.ManagementDateTimeConverter]::ToDateTime($p.CreationDate)).ToUnixTimeMilliseconds())") } }
        $h[$n] = $u; $n = $u
      } } }
      'with' { foreach ($p in ([wmisearcher]"select ProcessId, CommandLine from Win32_Process where CommandLine like '%$($a[1])%'").Get()) { $t = $p.CommandLine; if ($t) { $o.WriteLine("$($p.ProcessId) $(${TEXT})") } } }
      'value' { $n = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($a[2])); $k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($a[1]))); if ($k) { $t = $k.GetValue($n, $null, 'DoNotExpandEnvironmentNames'); if ($t -is [byte[]]) { $t = $t[0] }; if ($null -ne $t) { $o.WriteLine(${TEXT}) } } }
      'path' { $k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment'); $k.SetValue('Path', [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($a[1])), 'ExpandString'); [Environment]::SetEnvironmentVariable('ANSER_LAUNCHER_TOLD', $null, 'User') }
    }
    $o.WriteLine('.')
  } catch { $t = $_.Exception.Message; $o.WriteLine("! $(${TEXT})") }
  $o.Flush()
}`

/** @typedef {{line: string, done: (lines: string[] | null, why?: string) => void, again?: boolean, timer?: NodeJS.Timeout}} Question `again`: one PowerShell has gone over it */
/** @typedef {{child: import('node:child_process').ChildProcessWithoutNullStreams, open: Question | null, waiting: Question[], idle?: NodeJS.Timeout, end: () => void}} Shell */
/** @type {Shell | null} */
let shell = null

/** @returns {Shell} */
function opened() {
  if (shell) return shell
  const child = spawn(powershell(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT], { env: plain(), cwd: system(), windowsHide: true, stdio: 'pipe' })
  /** @type {Shell} */
  const own = {
    child, open: null, waiting: [],
    // Now and then one hangs: what it has not answered is asked once more, of another one.
    end: () => {
      if (shell === own) shell = null
      const left = [own.open, ...own.waiting.splice(0)].flatMap((one) => one ?? [])
      own.open = null
      for (const one of left) {
        clearTimeout(one.timer)
        if (one.again) one.done(null, 'PowerShell does not answer')
        else put({ ...one, again: true })
      }
    }
  }
  shell = own
  let text = ''
  /** @type {string[]} */
  let lines = []
  const answered = (/** @type {string[] | null} */ what, /** @type {string} */ why = '') => {
    const { open } = own
    own.open = null
    clearTimeout(open?.timer)
    open?.done(what, why)
    next(own)
  }
  child.stdout.setEncoding('latin1').on('data', (part) => {
    text += part
    for (let end; (end = text.indexOf('\n')) >= 0; text = text.slice(end + 1)) {
      const line = text.slice(0, end).trim()
      if (line !== '.' && !line.startsWith('!')) lines.push(line)
      else if (line === '.') answered(lines.splice(0))
      else answered((lines.splice(0), null), unpacked(line.slice(2)).replace(/\s+/g, ' ').trim())
    }
  })
  child.stderr.resume()
  child.stdin.on('error', () => {})
  child.once('error', own.end).once('exit', own.end)
  // It keeps nobody from ending.
  child.unref()
  for (const stream of [child.stdin, child.stdout, child.stderr]) /** @type {any} */ (stream).unref?.()
  return own
}

/** @param {Shell} own */
function next(own) {
  clearTimeout(own.idle)
  if (own.open) return
  const question = own.waiting.shift()
  if (!question) {
    own.idle = setTimeout(() => {
      // The next question is for another one.
      if (shell === own) shell = null
      own.child.stdin.end()
    }, IDLE_MS).unref()
    return
  }
  own.open = question
  // Not only ended: until its end is told nothing would keep this program from ending.
  question.timer = setTimeout(() => {
    own.child.kill()
    own.end()
  }, question.again ? limit.ms : limit.ms / 2)
  own.child.stdin.write(`${question.line}\n`)
}

/** Not told: asked a little later it may be. */
export class Untold extends Error {}

/** Throws with what Windows said against it. @param {string[]} words without spaces @returns {Promise<string[]>} */
export const mustTell = (...words) => new Promise((done, fail) => put({ line: words.join(' '), done: (lines, why) => (lines ? done(lines) : fail(new Untold(why))) }))

/** @param {string[]} words @returns {Promise<string[] | null>} null: no answer, which is never "none" */
export const tell = (...words) => mustTell(...words).catch(() => null)

/** @param {Question} question */
function put(question) {
  const own = opened()
  own.waiting.push(question)
  next(own)
}

export const packed = (/** @type {string} */ text) => Buffer.from(text, 'utf8').toString('base64')
export const unpacked = (/** @type {string} */ text) => Buffer.from(text, 'base64').toString('utf8')

/** A value below HKEY_CURRENT_USER, variables in it as they are written. @param {string} key @param {string} name
 * @returns {Promise<string | null | undefined>} null: there is none; undefined: no answer */
export async function registry(key, name) {
  const lines = await tell('value', packed(key), packed(name))
  return lines ? (lines[0] === undefined ? null : unpacked(lines[0])) : undefined
}
