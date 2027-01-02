/**
 * A launcher that falls over again and again stops trying, and says so: a service manager would go on for good.
 *
 * Adapted from Orca (https://github.com/stablyai/orca), src/cli/runtime/serve/supervision/serve-supervisor-brake.ts at
 * 3f7d0b97c36dc0dae3815ce3e64ed19836c8ed6b, MIT License, Copyright (c) 2026 Lovecast Inc. (licenses/orca.txt).
 */
import { rmSync } from 'node:fs'
import { readJson, writeJson } from './files.mjs'

const WINDOW_MS = 15 * 60_000
const LIMIT = 6

export class Brake {
  /** @param {string} path */
  constructor(path) {
    this.path = path
  }

  /** Noted at the start, for a hard end notes nothing any more. @param {number} now @returns {boolean} go on */
  begin(now) {
    /** @type {{starts: number[]}} */
    let { starts } = { starts: [] }
    try {
      starts = readJson(this.path, { starts: [] }).starts.filter((at) => at <= now && now - at < WINDOW_MS)
    } catch {
      // Not readable: only the count is lost.
    }
    writeJson(this.path, { starts: [...starts, now] })
    return starts.length < LIMIT
  }

  /** It ended in order, has run for a good while, or is started by hand. */
  release() {
    rmSync(this.path, { force: true })
  }
}
