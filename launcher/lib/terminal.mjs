/** Questions to whoever sits at the terminal. Without one nobody is asked, and the answer is the careful one; with `--yes` the usual one. */
import { createInterface } from 'node:readline/promises'

const atTerminal = () => Boolean(process.stdin.isTTY && process.stderr.isTTY)

export class Terminal {
  /** One reader for all: a second would lose what was typed or piped ahead. */
  #input = createInterface({ input: process.stdin, output: process.stderr, terminal: atTerminal() })
  #lines = this.#input[Symbol.asyncIterator]()

  /** @param {boolean} [usual] */
  constructor(usual = false) {
    this.usual = usual
  }

  /** @param {string} text @returns {Promise<string>} empty also at the end of what is piped */
  async line(text) {
    process.stderr.write(text)
    const { value, done } = await this.#lines.next()
    return done ? '' : value.trim()
  }

  /** @param {string} text @param {boolean} usual what Enter means @returns {Promise<boolean>} */
  async yes(text, usual) {
    if (!this.asks()) return this.usual && usual
    for (;;) {
      const word = (await this.line(`${text} [${usual ? 'Y/n' : 'y/N'}] `)).toLowerCase()
      if (!word) return usual
      if (['y', 'yes'].includes(word)) return true
      if (['n', 'no'].includes(word)) return false
    }
  }

  /** @param {string} text @param {string[]} choices the first is what Enter means @returns {Promise<number>} */
  async pick(text, choices) {
    if (!this.asks()) return 0
    process.stderr.write(`${text}\n${choices.map((one, index) => `  ${index + 1}) ${one}`).join('\n')}\n`)
    for (;;) {
      const word = await this.line(`Number [1]: `)
      if (!word) return 0
      if (/^\d+$/.test(word) && choices[Number(word) - 1]) return Number(word) - 1
    }
  }

  asks() {
    return atTerminal() && !this.usual
  }

  close() {
    this.#input.close()
  }
}
