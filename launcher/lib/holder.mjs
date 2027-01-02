/**
 * Holds the terminal of one agent on Windows, as tmux does elsewhere: by itself, without a window, and on after the launcher has ended.
 *
 * What to open comes as its first message. From then on it is asked by a pipe, whose name and word stand in a file of its user's alone: every
 * account of the computer may open such a pipe to read, so nothing is said before the word. Only Node.js and two packages in it, for it runs from
 * a copy of its own: what runs cannot be replaced on Windows (lib/holders.mjs).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import headless from '@xterm/headless'
import { spawn } from 'node-pty'

const windows = process.platform === 'win32'
/** Windows gives a program 5 s after the end was announced to it. */
const END_MS = 7000
const HISTORY = 3000
/** What the other side writes as one line. */
const LINE = 1_000_000

/** @typedef {{file: string, name: string, run: string, cwd: string, command: string[], line?: string, env: Record<string, string>, cols: number, rows: number}} What
 *   `line`: the arguments as Windows takes them apart */

/** A line of the screen with its colours. @param {any} line @param {any} cell */
function drawn(line, cell) {
  let [text, before] = ['', '']
  let end = line.length
  while (end > 0 && !line.getCell(end - 1, cell).getChars().trim() && cell.isBgDefault() && !cell.isInverse()) end -= 1
  for (let x = 0; x < end; x += 1) {
    line.getCell(x, cell)
    if (!cell.getWidth()) continue
    const colour = (/** @type {number} */ base, /** @type {boolean} */ rgb, /** @type {boolean} */ palette, /** @type {number} */ value) =>
      rgb ? [`${base};2;${value >> 16};${(value >> 8) & 255};${value & 255}`] : palette ? [`${base};5;${value}`] : []
    const how = [
      0, ...[[1, cell.isBold()], [2, cell.isDim()], [3, cell.isItalic()], [4, cell.isUnderline()], [7, cell.isInverse()]].filter(([, is]) => is).map(([code]) => code),
      ...colour(38, cell.isFgRGB(), cell.isFgPalette(), cell.getFgColor()), ...colour(48, cell.isBgRGB(), cell.isBgPalette(), cell.getBgColor())
    ].join(';')
    text += (how === before ? '' : `\x1b[${how}m`) + (cell.getChars() || ' ')
    before = how
  }
  return `${text}\x1b[0m`
}

/** @param {What} what */
function hold({ file, name, run, cwd, command, line, env, cols, rows }) {
  const terminal = spawn(command[0], line ?? command.slice(1), { name: 'xterm-256color', cols, rows, cwd, env, ...(windows && { useConpty: true }) })
  // It would end all of them hard at once. That their terminal goes is told to them by Windows, and it ends those that stay.
  const agent = /** @type {any} */ (terminal)._agent
  if (agent) agent._getConsoleProcessList = async () => []
  const screen = new headless.Terminal({ cols, rows, scrollback: HISTORY, allowProposedApi: true })
  /** @type {Set<import('node:net').Socket>} */
  const viewers = new Set()
  terminal.onData((text) => {
    screen.write(text)
    for (const one of viewers) one.write(text)
  })
  // What a program asks its terminal is answered by the real one while somebody looks.
  screen.onData((text) => {
    if (!viewers.size) terminal.write(text)
  })
  const resize = (/** @type {unknown} */ x, /** @type {unknown} */ y) => {
    const [width, height] = [x, y].map(Number)
    if (!(width >= 20 && width <= 1000 && height >= 5 && height <= 500)) return
    // Once more also where nothing has changed: then a program draws all of its screen anew.
    for (const high of [height - 1, height]) {
      terminal.resize(width, high)
      screen.resize(width, high)
    }
  }

  const word = randomBytes(24).toString('hex')
  const digest = (/** @type {unknown} */ text) => createHash('sha256').update(String(text)).digest()
  const pipe = windows ? `\\\\.\\pipe\\anser-${randomBytes(16).toString('hex')}` : join(tmpdir(), `anser-${randomBytes(6).toString('hex')}.sock`)
  const text = async () => {
    await new Promise((done) => screen.write('', () => done(undefined)))
    const { active } = screen.buffer
    return Array.from({ length: screen.rows }, (_, row) => active.getLine(active.baseY + row)?.translateToString(true) ?? '').join('\n')
  }
  const end = () => {
    setTimeout(() => process.kill(terminal.pid, 'SIGKILL'), END_MS)
    try {
      terminal.kill()
    } catch {
      // It has just ended.
    }
  }
  const server = createServer((socket) => {
    let [known, showing, before] = [false, false, '']
    socket.setEncoding('utf8').on('error', () => {}).once('close', () => viewers.delete(socket))
    socket.on('data', async (/** @type {string} */ part) => {
      const lines = (before + part).split('\n')
      before = lines.pop() ?? ''
      if (before.length > LINE) return socket.destroy()
      for (const one of lines) {
        let asked
        try {
          asked = JSON.parse(one)
        } catch {
          return socket.destroy()
        }
        if (!known && !timingSafeEqual(digest(asked.word), digest(word))) return socket.destroy()
        known = true
        if (showing) {
          if (typeof asked.in === 'string') terminal.write(asked.in)
          if (asked.cols) resize(asked.cols, asked.rows)
        } else if (asked.do === 'screen') socket.end(await text())
        else if (asked.do === 'end') {
          socket.end('ends')
          end()
        } else if (asked.do === 'show') {
          showing = true
          const { active } = screen.buffer
          const cell = active.getNullCell()
          const all = Array.from({ length: active.length }, (_, row) => drawn(active.getLine(row), cell))
          while (all.length && all.at(-1) === '\x1b[0m') all.pop()
          socket.write(`\x1b[2J\x1b[H${all.join('\r\n')}`)
          viewers.add(socket)
          resize(asked.cols, asked.rows)
        } else socket.destroy()
      }
    })
  })
  let over = false
  const ended = () => {
    if (over) return
    over = true
    rmSync(file, { force: true })
    server.close()
    for (const one of viewers) one.end()
    setTimeout(() => process.exit(), 200)
  }
  terminal.onExit(ended)
  // On Windows that is never told of a program that ended before its terminal was connected.
  setInterval(() => {
    try {
      process.kill(terminal.pid, 0)
    } catch (error) {
      // Its last words may be on their way.
      if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ESRCH') setTimeout(ended, 3000)
    }
  }, 2000)
  server.listen(pipe, () => {
    if (!windows) chmodSync(pipe, 0o600)
    writeFileSync(`${file}.new`, JSON.stringify({ name, run, pid: terminal.pid, holder: { pid: process.pid, start: null, by: Date.now() }, pipe, word }), { mode: 0o600 })
    renameSync(`${file}.new`, file)
    process.send?.({ pid: terminal.pid })
  })
}

process.once('message', (/** @type {What} */ what) => {
  try {
    hold(what)
  } catch (error) {
    process.send?.({ error: /** @type {Error} */ (error).message }, undefined, undefined, () => process.exit(1))
  }
})
// Whoever started it has gone before it said anything.
const early = setTimeout(() => process.exit(1), 30_000)
process.once('message', () => clearTimeout(early))
for (const signal of /** @type {const} */ (['SIGHUP', 'SIGINT'])) process.on(signal, () => {})
