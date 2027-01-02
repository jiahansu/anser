/** For a while only: how long Windows takes to tell of a process, by each way of asking. */
import { execFile, spawn } from 'node:child_process'

const ids = [process.pid, process.ppid]
const cim = `Get-CimInstance Win32_Process -Filter "${ids.map((id) => `ProcessId=${id}`).join(' or ')}" | ForEach-Object { "$($_.ProcessId) $(([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds())" }`
const net = `foreach ($i in ${ids.join(',')}) { try { $p = [Diagnostics.Process]::GetProcessById($i); [Console]::Out.WriteLine("$i $(([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds())") } catch {} }`
/** @type {[string, string, number, boolean][]} name, script, times, its input closed */
const WAYS = [
  ['nothing at all', 'exit 0', 3, false],
  ['.NET, GetProcessById', net, 12, false],
  ['WMI, as the launcher asks', cim, 12, false],
  ['WMI, input closed', cim, 3, true],
  ['.NET, once more', net, 12, false],
  ['cmdlet Get-Process', `(Get-Process -Id ${ids.join(',')}).Id`, 3, false]
]

/** @param {string} script @param {boolean} closed @returns {Promise<{ms: number, bad: string, out: string}>} */
const asked = (script, closed) => new Promise((done) => {
  const begin = Date.now()
  const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 20_000, windowsHide: true, killSignal: 'SIGKILL' }, (error, out, err) =>
    done({ ms: Date.now() - begin, bad: error ? (error.killed ? 'not in time' : `exit ${error.code}`) + String(err).trim().slice(0, 200) : '', out: String(out).trim().replace(/\s+/g, ' ') }))
  if (closed) child.stdin?.end()
})
const median = (/** @type {number[]} */ list) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)]

console.log(`--- ${process.argv[2]}; this one began ${Math.round(performance.timeOrigin)}`)
for (const [name, script, times, closed] of WAYS) {
  const all = []
  for (let round = 0; round < times; round += 1) {
    all.push(await asked(script, closed))
    if (all.filter((one) => one.bad).length === 4) break
  }
  const bad = all.filter((one) => one.bad)
  const times_ = all.map((one) => one.ms)
  console.log(`${name.padEnd(28)} first ${times_[0]}  median ${median([...times_])}  longest ${Math.max(...times_)} ms  failed ${bad.length} of ${all.length}  ${bad[0]?.bad ?? ''}  [${all.at(-1)?.out.slice(0, 60)}]`)
}
for (const [name, script] of [['.NET', net], ['WMI', cim]]) {
  const six = await Promise.all([1, 2, 3, 4, 5, 6].map(() => asked(script, false)))
  console.log(`${`six at once, ${name}`.padEnd(28)} ${six.map((one) => one.bad || one.ms).join('  ')}`)
}
let list = ''
const tasks = spawn('tasklist', ['/fo', 'csv', '/nh'], { stdio: ['ignore', 'pipe', 'ignore'] })
tasks.stdout.on('data', (part) => (list += part))
await new Promise((done) => tasks.once('close', done))
console.log('running:', list.split('\n').filter((line) => /^"(node|powershell|pwsh|wmiprvse|MsMpEng)/i.test(line)).map((line) => line.split('","').slice(0, 2).join(' ').replace('"', '')).join(', '))
