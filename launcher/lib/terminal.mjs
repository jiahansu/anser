/** Questions to whoever sits at the terminal. Without one nobody is asked, and the answer is the careful one; with `--yes` the usual one. */
import { createInterface } from 'node:readline/promises'
import { t } from './language.mjs'

const atTerminal = () => Boolean(process.stdin.isTTY && process.stderr.isTTY)

/** In each language, whatever the question was asked in. */
export const YES = ['y', 'yes', '是', '好', '可以']
export const NO = ['n', 'no', '否', '不', '不要', '不可以']
/** An input method may give wide letters and digits. @param {string} word */
const plain = (word) => word.normalize('NFKC').trim().toLowerCase()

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
    if (atTerminal()) {
      // As its own: what is typed is drawn anew at each Backspace, and the question with it.
      this.#input.setPrompt(text)
      // Behind what was typed before it was asked.
      this.#input.prompt(true)
    } else process.stderr.write(text)
    const { value, done } = await Promise.race([this.#lines.next(), this.#leaves])
    return done ? '' : value.trim()
  }

  /** @param {string} text @param {boolean} usual what Enter means @param {boolean} [unasked] where nobody is asked @returns {Promise<boolean>} */
  async yes(text, usual, unasked = this.usual && usual) {
    if (!this.asks()) return unasked
    for (;;) {
      const word = plain(await this.line(`${text} ${t(usual ? 'ask.yes' : 'ask.no')} `))
      if (!word) return usual
      if (YES.includes(word)) return true
      if (NO.includes(word)) return false
      process.stderr.write(`${t(usual ? 'ask.yes_or_no.yes' : 'ask.yes_or_no.no')}\n`)
    }
  }

  /** By its number, or by how it begins. @param {string} text @param {string[]} choices @param {number} usual what Enter means
   * @param {string[][]} [words] for each, what else names it @returns {Promise<number>} */
  async pick(text, choices, usual, words = []) {
    if (text) process.stderr.write(`${text}\n`)
    process.stderr.write(`${choices.map((one, index) => `  ${index + 1}) ${one}`).join('\n')}\n`)
    for (;;) {
      const said = await this.line(t('ask.number', { usual: usual + 1 }))
      const word = plain(said)
      if (!word) return usual
      if (/^\d+$/.test(word) && choices[Number(word) - 1]) return Number(word) - 1
      const exact = choices.findIndex((_, index) => words[index]?.includes(word))
      if (exact >= 0) return exact
      const begun = choices.flatMap((one, index) => (plain(one).startsWith(word) ? [index] : []))
      if (begun.length === 1) return begun[0]
      process.stderr.write(`${t('ask.which', { word: said, count: choices.length, usual: usual + 1 })}\n`)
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
