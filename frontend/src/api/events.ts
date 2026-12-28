/**
 * Live updates from GET /api/events.
 * fetch instead of EventSource: it shows the HTTP status (401 must sign out) and the keepalive comments, so a stream that died
 * without closing (sleep, proxy) is noticed and reopened.
 */
import { HINT_TYPES, type Hint, type HintType } from './types.ts'

export interface SseFrame {
  event: string
  data: string
}

/** Incremental server-sent-events parser. */
export class SseParser {
  #buffer = ''
  #event = ''
  #data: string[] = []

  push(chunk: string): SseFrame[] {
    this.#buffer += chunk
    const frames: SseFrame[] = []
    for (;;) {
      const match = /\r\n|\n|\r(?!$)/.exec(this.#buffer)
      if (!match) return frames
      const line = this.#buffer.slice(0, match.index)
      this.#buffer = this.#buffer.slice(match.index + match[0].length)
      if (line === '') {
        if (this.#data.length) frames.push({ event: this.#event || 'message', data: this.#data.join('\n') })
        this.#event = ''
        this.#data = []
        continue
      }
      if (line.startsWith(':')) continue
      const colon = line.indexOf(':')
      const field = colon < 0 ? line : line.slice(0, colon)
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '')
      if (field === 'event') this.#event = value
      else if (field === 'data') this.#data.push(value)
    }
  }
}

export function toHint(frame: SseFrame): Hint | null {
  if (!HINT_TYPES.includes(frame.event as HintType)) return null
  let data: unknown
  try {
    data = JSON.parse(frame.data || '{}')
  } catch {
    data = {}
  }
  const fields = data && typeof data === 'object' ? (data as Omit<Hint, 'type'>) : {}
  return { ...fields, type: frame.event as HintType }
}

export function backoff(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(30_000, 1000 * 2 ** attempt)
  return base / 2 + random() * (base / 2)
}

export interface LiveOptions {
  onHint(hint: Hint): void
  /** Called on every (re)connect: hints sent while disconnected are lost, so refetch. */
  onOpen(): void
  /** `false` only when the stream has been away for `graceMs`: a gap the next try closes is not worth telling. */
  onState(connected: boolean): void
  onUnauthorized(): void
  /** 429: this user has too many streams open (section 8). It keeps trying: a tab that closes makes room. */
  onCrowded?(): void
  url?: string
  silenceMs?: number
  /** Longer than the first retry takes: the server ends the stream itself when the account changes. */
  graceMs?: number
}

export class LiveConnection {
  readonly #options: LiveOptions
  #abort: AbortController | null = null
  #retry: ReturnType<typeof setTimeout> | undefined
  #watchdog: ReturnType<typeof setTimeout> | undefined
  #lost: ReturnType<typeof setTimeout> | undefined
  #attempt = 0
  #stopped = true

  constructor(options: LiveOptions) {
    this.#options = options
  }

  start(): void {
    if (!this.#stopped) return
    this.#stopped = false
    this.#attempt = 0
    void this.#connect()
  }

  stop(): void {
    this.#stopped = true
    clearTimeout(this.#retry)
    clearTimeout(this.#watchdog)
    clearTimeout(this.#lost)
    this.#lost = undefined
    this.#abort?.abort()
    this.#abort = null
  }

  /** Reconnect now, for example when the network or the tab comes back. */
  kick(): void {
    if (this.#stopped || this.#abort) return
    clearTimeout(this.#retry)
    this.#attempt = 0
    void this.#connect()
  }

  #heard(abort: AbortController): void {
    clearTimeout(this.#watchdog)
    this.#watchdog = setTimeout(() => abort.abort(), this.#options.silenceMs ?? 60_000)
  }

  async #connect(): Promise<void> {
    const abort = new AbortController()
    this.#abort = abort
    this.#heard(abort)
    let refused = false
    try {
      const response = await fetch(this.#options.url ?? '/api/events', {
        headers: { Accept: 'text/event-stream' },
        credentials: 'same-origin',
        cache: 'no-store',
        signal: abort.signal,
      })
      if (response.status === 401) {
        this.stop()
        this.#options.onUnauthorized()
        return
      }
      if (response.status === 429) {
        refused = true
        this.#options.onCrowded?.()
      }
      if (response.ok && response.body) {
        this.#attempt = 0
        clearTimeout(this.#lost)
        this.#lost = undefined
        this.#options.onState(true)
        this.#options.onOpen()
        const parser = new SseParser()
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          this.#heard(abort)
          for (const frame of parser.push(value)) {
            const hint = toHint(frame)
            if (hint) this.#options.onHint(hint)
          }
        }
      } else {
        // An answer that is no stream: its body is let go, or the browser keeps the request open for it.
        void response.body?.cancel().catch(() => {})
      }
    } catch {
      // Dropped or aborted: the retry below covers both.
    }
    clearTimeout(this.#watchdog)
    if (this.#stopped || this.#abort !== abort) return
    this.#abort = null
    if (refused) {
      // An answer, not a gap: said at once.
      clearTimeout(this.#lost)
      this.#lost = undefined
      this.#options.onState(false)
    } else {
      this.#lost ??= setTimeout(() => this.#options.onState(false), this.#options.graceMs ?? 2500)
    }
    this.#retry = setTimeout(() => void this.#connect(), backoff(this.#attempt++))
  }
}
