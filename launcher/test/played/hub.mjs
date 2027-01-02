/** Plays the hub after section 17 of the contract: one account, one launcher. */
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { tagOf } from '../../lib/key.mjs'

const WAITS = [null, 'trust', 'permission', 'question', 'resume', 'sign_in', 'other']
const ERRORS = ['NOT_SEEN_HERE', 'FOLDER_GONE', 'FOLDER_UNKNOWN', 'FOLDER_NOT_ALLOWED', 'FOLDER_NOT_TRUSTED', 'CONVERSATION_GONE', 'CLI_MISSING', 'TMUX_MISSING', 'SKIPS_PERMISSIONS', 'NOT_ALLOWED_HERE',
  'NOT_SUPPORTED', 'LIMIT', 'EXPIRED', 'ALREADY_OPEN', 'CANNOT_TELL', 'FAILED']

/** The words of the contract (section 17), and nothing but them. @param {any} body @returns {string[]} */
function wrong({ clis, folders, settings, agents, runs, gave_up }) {
  /** @type {[string, boolean][]} */
  const rules = [
    ...agents.flatMap((one) => [[`waits_for ${one.waits_for}`, WAITS.includes(one.waits_for)], [`state ${one.state}`, ['open', 'cut', 'crashed', 'closed', 'seen'].includes(one.state)],
      [`folder ${one.folder}`, one.folder === null ? ('why' in one || one.state === 'open') && one.folder_id === null : typeof one.folder === 'string' && !/^[/\\]/.test(one.folder)],
      [`why ${one.why}`, !('why' in one) || (one.state !== 'open' && ['CONVERSATION_GONE', 'FOLDER_GONE', 'FOLDER_UNKNOWN', 'OLD_SERVICE', 'NOT_SUPPORTED'].includes(one.why))], ['since', Number.isFinite(Date.parse(one.since))], ['run', !('run' in one) || typeof one.run === 'string'],
      ['cleared', !('cleared' in one) || (one.cleared === true && one.state === 'closed' && !('run' in one))], 
      ['returned', !('returned' in one) || (one.returned === true && one.state === 'open')], ['tag', ('tag' in one) === ('cleared' in one || 'returned' in one)]]),
    ...runs.flatMap((one) => [[`waits_for ${one.waits_for}`, WAITS.includes(one.waits_for)], [`state ${one.state}`, ['starting', 'open', 'closed', 'failed', 'unknown'].includes(one.state)],
      [`error ${one.error}`, !('error' in one) || ERRORS.includes(one.error)]]),
    ...clis.flatMap((one) => [[`new_why ${one.new_why}`, one.new ? !('new_why' in one) : ['skips_permissions', 'not_supported', 'no_hub', 'off'].includes(one.new_why)],
      ['booleans of a CLI', typeof one.new === 'boolean' && typeof one.resume === 'boolean'], [`skips_permissions ${one.skips_permissions}`, ['no', 'refused', 'allowed'].includes(one.skips_permissions)],
      ['models', one.models.length <= 50 && one.models.every(({ id, label, efforts }) => /^[a-z0-9.\-_[\]]{1,60}$/.test(id) && label && Array.isArray(efforts))], ['default_efforts', Array.isArray(one.default_efforts)]]),
    ...folders.map(({ id, label }) => [`folder ${label}`, /^[0-9A-Za-z._-]{1,60}$/.test(id) && !/^[/\\]/.test(label)]),
    ['settings', typeof settings.remote_control === 'boolean' && ['seen', 'folders', 'no'].includes(settings.resume) && ['no', 'same-folder', 'folders'].includes(settings.new)],
    ['gave_up', typeof gave_up === 'boolean']
  ]
  return rules.filter(([, good]) => !good).map(([what]) => what)
}

export class PlayedHub {
  agents = []
  commands = []
  /** Every body that was sent, as it came: nothing in it may be what nobody asked for. */
  bodies = []
  reports = []
  polls = 0
  pairing = { status: 'active', account: 'someone@example.com' }
  /** How long it holds a poll with nothing new. */
  holds = 1000
  /** It leaves the launcher itself without any answer. */
  silent = false
  /** An answer instead of every other one: {status, error, headers}. */
  instead = null
  /** The folder with the files of a release that it gives; null: it is older than the launcher. @type {string | null} */
  files = null
  /** What it says of the letters of an installer; empty: nothing, as GitHub. */
  letters = '; charset=utf-8'
  /** What was asked for beside the web API. @type {string[]} */
  fetched = []
  #held = new Set()
  #round = 0

  /** @param {number} [port] to come back where it was */
  async open(port = 0) {
    this.server = createServer((request, response) => this.#answer(request, response).catch((error) => response.destroy(error)))
    await new Promise((done) => this.server.listen(port, '127.0.0.1', done))
    this.address = `http://127.0.0.1:${this.server.address().port}`
    return this
  }

  async close() {
    this.server.closeAllConnections()
    await new Promise((done) => this.server.close(done))
  }

  get report() {
    return this.reports.at(-1)
  }

  /** @param {string} id */
  agent(id) {
    return this.report?.agents.find((one) => one.agent_id === id)
  }

  /** The last that was said of it, in whichever report. @param {string} id */
  run(id) {
    return this.reports.flatMap((one) => one.runs).findLast((one) => one.run === id)
  }

  /** Given out with every poll until a report names the run. */
  ask(command) {
    this.commands.push(command)
    this.#wake()
  }

  know(...agents) {
    this.agents = agents
    this.#round += 1
    this.#wake()
  }

  refuse(instead) {
    this.instead = instead
    this.#wake()
  }

  /** What the real hub would not have understood in a report. @type {string[]} */
  wrong = []

  #wake() {
    for (const end of this.#held) end()
  }

  /** The launcher, to anybody. A hub from before it answers with its page, whatever it is asked for. @param {string} url @param {import('node:http').ServerResponse} response */
  #give(url, response) {
    this.fetched.push(url)
    const name = { '/launcher/install.sh': 'anser-launcher-install.sh', '/launcher/install.ps1': 'anser-launcher-install.ps1', '/launcher/anser-launcher.tar.gz': 'anser-launcher.tar.gz', '/launcher/anser-launcher.sha256': 'anser-launcher.sha256' }[url]
    if (!this.files) return response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html>\n<title>Anser</title>\n')
    if (!name || !existsSync(join(this.files, name))) return response.writeHead(404, { 'Content-Type': 'text/html' }).end('<h1>404</h1>')
    response.writeHead(200, { 'Content-Type': name.includes('install') && this.letters ? `text/plain${this.letters}` : 'application/octet-stream', 'Cache-Control': 'no-store' }).end(readFileSync(join(this.files, name)))
  }

  /** What it says to this key alone, whatever it is asked. @type {Record<string, {status: number, error: {code: string}}>} */
  says = {}

  async #answer(request, response) {
    if (!request.url.startsWith('/api/')) return this.#give(request.url, response)
    let text = ''
    for await (const part of request) text += part
    const say = (status, body, headers = {}) => {
      response.writeHead(status, { 'Content-Type': 'application/json', ...headers })
      response.end(body === undefined ? undefined : JSON.stringify(body))
    }
    const key = /^Bearer (lk_[A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? '')?.[1]
    const route = `${request.method} ${request.url.replace('/api/agent/launcher/', '')}`
    this.bodies.push(text)
    const body = text ? JSON.parse(text) : undefined
    const refused = () => say(this.instead.status, this.instead.error && { error: this.instead.error }, this.instead.headers)
    if (!key) return say(401, { error: { code: 'LAUNCHER_UNKNOWN', message: '' } })
    if (this.says[key]) return say(this.says[key].status, { error: { message: '', ...this.says[key].error } })
    this.key = key
    if (route === 'POST pair') {
      this.paired = body
      this.keys = [...(this.keys ?? []), key]
      if (this.revokedKey === key) return say(401, { error: { code: 'LAUNCHER_REVOKED', message: '', close: false } })
      if (body.connect_code !== 'cc_right') return say(403, { error: { code: 'INVALID_CONNECT_CODE', message: '' } })
      return say(200, { status: 'pending', launcher_id: 'l-1', approval_code: 'ABC-DEF' })
    }
    if (this.instead) return refused()
    if (route === 'GET pair') return say(200, { launcher_id: 'l-1', ...(typeof this.pairing === 'function' ? this.pairing() : this.pairing) })
    if (route === 'DELETE pair') {
      this.left = true
      this.forgot = key
      return say(204)
    }
    if (this.silent && ['POST report', 'POST poll'].includes(route)) return
    if (route === 'POST report') {
      if (this.noReports) return say(400, { error: { code: 'BAD_STATE', message: '' } })
      this.wrong.push(...wrong(body))
      this.reports.push(body)
      this.commands = this.commands.filter((command) => !body.runs.some((one) => one.run === command.run && (command.do !== 'stop' || one.state === 'closed')))
      return say(200, {})
    }
    if (route !== 'POST poll') return say(404, { error: { code: 'NOT_FOUND', message: '' } })
    this.polls += 1
    const mark = `m${this.#round}`
    if (Object.keys(body).sort().join() !== 'list,protocol') this.wrong.push(`poll ${Object.keys(body)}`)
    if (body.list === mark && !this.commands.length) {
      await new Promise((done) => {
        const end = () => {
          clearTimeout(timer)
          this.#held.delete(end)
          done()
        }
        const timer = setTimeout(end, this.holds)
        this.#held.add(end)
        response.on('close', end)
      })
    }
    if (this.instead) return refused()
    const agents = this.agents.map(({ agent_id, cli = 'claude-code', session }) => ({ agent_id, cli, tag: tagOf(key, cli, session) }))
    return say(200, { ...(body.list !== mark && { list: { mark: this.oddMark ? 7 : mark, agents } }), commands: this.commands })
  }
}
