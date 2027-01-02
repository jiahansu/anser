/** A CLI that is there and cannot be opened by this version: the page says so. */
import { call } from './command.mjs'

export class OtherCli {
  /** @param {{cli: string, program: string, env?: NodeJS.ProcessEnv}} options */
  constructor({ cli, program, env }) {
    this.cli = cli
    this.program = program
    // Antigravity replaces itself also when it is only asked for its version.
    this.env = { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }
  }

  /** @returns {Promise<string | null>} */
  async version() {
    const { code, out } = await call(this.program, ['--version'], { env: this.env })
    return code === 0 ? (/\d+\.\d+\.\d+/.exec(out)?.[0] ?? null) : null
  }
}
