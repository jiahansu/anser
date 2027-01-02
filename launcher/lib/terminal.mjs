/** Questions to whoever sits at the terminal. Without one nobody is asked, and the answer is the careful one; with `--yes` the usual one. */
import { createInterface } from 'node:readline/promises'

const atTerminal = () => Boolean(process.stdin.isTTY && process.stderr.isTTY)

/** Ctrl-C, or the end of the input: no answer, and never to be taken for one. */
export class BrokenOff extends Error {}

export class Terminal {
  /** One reader for all: a second would lose what was typed or piped ahead. */
  #input = createInterface({ input: process.stdin, output: process.stderr, terminal: atTerminal() })
  #lines = this.#input[Symbol.asyncIterator]()
  #broken = new AbortController()
  #closed = false
  /** @type {Promise<never>} */
  #leaves

  /** @param {boolean} [usual] */
  constructor(usual = false) {
    this.usual = usual
    const { signal } = this.#broken
    this.#leaves = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    this.#leaves.catch(() => {})
    const leave = () => this.#closed || this.#broken.abort(new BrokenOff())
    // Only at a terminal: what is piped may end when all is said.
    if (atTerminal()) this.#input.once('SIGINT', leave).once('close', leave)
  }

  /** Aborted when its user breaks off, also while nothing is asked. */
  get broken() {
    return this.#broken.signal
  }

  /** @param {string} text @returns {Promise<string>} empty also at the end of what is piped */
  async line(text) {
    this.broken.throwIfAborted()
    process.stderr.write(text)
    const { value, done } = await Promise.race([this.#lines.next(), this.#leaves])
    return done ? '' : value.trim()
  }

  /** @param {string} text @param {boolean} usual what Enter means @param {boolean} [unasked] where nobody is asked @returns {Promise<boolean>} */
  async yes(text, usual, unasked = this.usual && usual) {
    if (!this.asks()) return unasked
    for (;;) {
      const word = (await this.line(`${text} [${usual ? 'Y/n' : 'y/N'}] `)).toLowerCase()
      if (!word) return usual
      if (['y', 'yes'].includes(word)) return true
      if (['n', 'no'].includes(word)) return false
    }
  }

  /** @param {string} text @param {string[]} choices @param {number} usual what Enter means @returns {Promise<number>} */
  async pick(text, choices, usual) {
    process.stderr.write(`${text}\n${choices.map((one, index) => `  ${index + 1}) ${one}`).join('\n')}\n`)
    for (;;) {
      const word = await this.line(`Number [${usual + 1}]: `)
      if (!word) return usual
      if (/^\d+$/.test(word) && choices[Number(word) - 1]) return Number(word) - 1
    }
  }

  asks() {
    return atTerminal() && !this.usual
  }

  /** From here on Ctrl-C ends the program, as everywhere. */
  close() {
    this.#closed = true
    this.#input.close()
  }
}
