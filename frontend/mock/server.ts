/**
 * The mock as a Vite plugin (`--mode mock`), for `vite` and `vite preview`.
 * Cookie `mock_world` picks the World, so parallel tests do not see each other. Test controls:
 *   POST /__mock/new {seed?, options?, microsoft?, google?, ...}      a fresh World for this cookie
 *   POST /__mock/do {method, args}                                    calls a World method
 *   POST /__mock/set {down?, microsoft?, loseReply?, ...}             sets World fields
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFileSync } from 'node:fs'
import type { Connect, Plugin } from 'vite'
import type { Brand, ConnectOut, FormAnswer, InviteChange, List, OpOut, SignInWay, Stay, UserOut } from '../src/api/types.ts'
import answer from './connect.json' with { type: 'json' }
import { seed } from './seed.ts'
import { pictureType, Refusal, type Stream, type World } from './world.ts'

const worlds = new Map<string, World>()

const cookies = (request: IncomingMessage): Record<string, string> =>
  Object.fromEntries((request.headers.cookie ?? '').split(/;\s*/).filter(Boolean).map((pair) => [pair.slice(0, pair.indexOf('=')), decodeURIComponent(pair.slice(pair.indexOf('=') + 1))]))

async function readBytes(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}
async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const text = (await readBytes(request)).toString()
  return text ? (JSON.parse(text) as Record<string, unknown>) : {}
}

/** Newest first, `before` = id of the last item of the previous page. */
function page<T extends { id: string }>(newestFirst: T[], query: URLSearchParams, limit = 50): List<T> {
  const before = query.get('before')
  const size = Math.min(Number(query.get('limit') ?? limit), 100)
  const start = before ? newestFirst.findIndex((item) => item.id === before) + 1 : 0
  const items = newestFirst.slice(start, start + size)
  return { items, next: start + size < newestFirst.length ? items.at(-1)!.id : null }
}

interface Call {
  world: World
  me: UserOut
  query: URLSearchParams
  body: Record<string, unknown>
  id: string
  sub: string
}
type Handler = (call: Call) => unknown

/** The bytes of an upload. With a stall set, no more than so many are taken until it is lifted. */
async function readUpload(request: IncomingMessage, world: () => World): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    chunks.push(chunk as Buffer)
    size += (chunk as Buffer).length
    while (size >= (world().uploadStall ?? Infinity) && !request.destroyed) await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return Buffer.concat(chunks)
}

/** A handler's answer that is sent as 201. */
class Created {
  readonly body: unknown
  constructor(body: unknown) {
    this.body = body
  }
}

/** Taken, and done by somebody else later: 202 without a body. */
const ACCEPTED = Symbol('202')

const text = (value: unknown) => (typeof value === 'string' ? value : '')
/** What answers a question: a text, or the answers of a form; never both. */
function given({ text, answers }: Record<string, unknown>): string | FormAnswer[] {
  if ((text ?? null) === null ? !answers : answers || typeof text !== 'string') throw new Refusal(422, 'INVALID_INPUT', 'Send either `text` or `answers`.', { field: 'text' })
  if (typeof text === 'string') return text
  const list = answers as FormAnswer[]
  const whole = (one: FormAnswer | null) => Array.isArray(one?.picked) && one.picked.every((label) => typeof label === 'string') && (one.own_words === null || typeof one.own_words === 'string')
  if (!Array.isArray(list) || !list.every(whole)) throw new Refusal(422, 'INVALID_INPUT', '`answers` is not in the shape of types.ts.', { field: 'answers' })
  return list
}
const admin = (run: Handler): Handler => (call) => {
  if (!call.me.is_admin) throw new Refusal(403, 'FORBIDDEN', 'Only an administrator can do this.')
  return run(call)
}
const own = ({ world, me, id }: Call) => {
  const agent = world.partnerOf(me.id, id)
  // What was written while it was public, or led a group of this user's, stays readable.
  if (!agent.public && agent.owner !== me.id && !world.leadsFor(agent.id, me.id) && !world.privateChat(agent.id, me.id).length) throw new Refusal(403, 'FORBIDDEN', "Only the agent's own user can read its private chat.")
  return agent
}

/** A filter by something hidden is refused like one by something that is not there. */
const filters = (world: World, me: string, query: URLSearchParams) => {
  if (query.get('group')) world.groupFor(me, query.get('group')!, 'see', true)
  if (query.get('agent')) world.agentFor(me, query.get('agent')!)
}

const named = (body: Call['body']) => (Array.isArray(body.mentions) ? body.mentions.map(text) : [])
const answered = (body: Call['body']) => (body.reply_to ? text(body.reply_to) : null)
const sentFiles = ({ world, me, body }: Call, target: { group?: string; agent?: string; person?: string }) =>
  new Created({ items: world.sendFiles(me.id, target, body.file_ids as string[], text(body.text), answered(body), named(body)).map((message) => world.messageOut(message, me.id)), next: null })

const ROUTES: [method: string, path: RegExp, run: Handler][] = [
  ['GET', /^\/admin\/users$/, admin(({ world, query }) => page(world.users.map(world.userOut), query, 100))],
  [
    'POST',
    /^\/admin\/users$/,
    admin(({ world, me, body }) => {
      const email = text(body.email)
      const known = world.userByEmail(email)
      if (known?.unconfirmed && known.status !== 'active') throw new Refusal(409, 'REQUEST_UNCONFIRMED', 'Google does not confirm the address of that request.')
      if (known) throw new Refusal(409, 'USER_STATE', `This is not possible while the account is ${known.status}.`, { status: known.status })
      const user = world.addUser(email, text(body.display_name), 'active', body.is_admin === true)
      world.op(world.byUser(me.id), 'user_added', { user: user.id }, { email })
    }),
  ],
  ['POST', /^\/admin\/users\/([^/]+)\/(approve|reject|disable|enable)$/, admin(({ world, me, id, sub }) => world.decideUser(me.id, id, sub as 'approve'))],
  ['DELETE', /^\/admin\/users\/([^/]+)$/, admin(({ world, me, id }) => world.withdrawUser(me.id, id))],
  ['PATCH', /^\/admin\/users\/([^/]+)$/, admin(({ world, me, id, body }) => world.setAdmin(me.id, id, body.is_admin === true))],
  ['GET', /^\/admin\/domains$/, admin(({ world }) => ({ items: world.listDomains(), next: null }))],
  ['POST', /^\/admin\/domains$/, admin(({ world, me, body }) => new Created(world.addDomain(me.id, text(body.domain))))],
  ['DELETE', /^\/admin\/domains\/([^/]+)$/, admin(({ world, me, id }) => world.removeDomain(me.id, id))],

  ['GET', /^\/admin\/backup$/, admin(({ world }) => world.backupOut())],
  ['PATCH', /^\/admin\/backup$/, admin(({ world, me, body }) => world.updateBackup(me.id, body))],
  ['POST', /^\/admin\/backup\/run$/, admin(({ world, me }) => (world.backUpNow(me.id), ACCEPTED))],

  ['GET', /^\/standing-agents$/, ({ world, me }) => ({ items: world.standing(me.id).map((agent) => world.standingOut(agent, me.id)), next: null })],
  ['POST', /^\/admin\/standing-agents$/, admin(({ world, me, body }) => world.addStanding(me.id, text(body.name), text(body.brand) as Brand, body.public === true))],
  ['PATCH', /^\/admin\/standing-agents\/([^/]+)$/, admin(({ world, me, id, body }) => world.updateStanding(me.id, id, body))],
  ['POST', /^\/admin\/standing-agents\/([^/]+)\/rotate-key$/, admin(({ world, me, id }) => ({ agent_key: world.rotateKey(me.id, id) }))],

  ['GET', /^\/launchers$/, ({ world, me }) => ({ items: world.launchers.list(me.id), next: null })],
  ['PATCH', /^\/launchers\/([^/]+)$/, ({ world, me, id, body }) => world.launchers.rename(me.id, id, text(body.name))],
  ['DELETE', /^\/launchers\/([^/]+)$/, ({ world, me, id, query }) => world.launchers.revoke(me.id, id, query.get('close') === 'true')],
  ['POST', /^\/launchers\/([^/]+)\/approve$/, ({ world, me, id, body }) => world.launchers.approve(me.id, id, text(body.code))],
  ['POST', /^\/launchers\/([^/]+)\/reject$/, ({ world, me, id }) => world.launchers.reject(me.id, id)],
  ['POST', /^\/launchers\/([^/]+)\/restore$/, ({ world, me, id, body }) => world.launchers.restore(me.id, id, body.agent_ids as string[])],
  ['POST', /^\/launchers\/([^/]+)\/take-back$/, ({ world, me, id }) => world.launchers.takeBack(me.id, id)],
  ['POST', /^\/launchers\/([^/]+)\/start$/, ({ world, me, id, body }) => world.launchers.start(me.id, id, body)],
  ['POST', /^\/launchers\/([^/]+)\/dismiss$/, ({ world, me, id, body }) => world.launchers.dismiss(me.id, id, body.agent_ids as string[])],
  ['POST', /^\/runs\/([^/]+)\/stop$/, ({ world, me, id }) => world.launchers.stop(me.id, id)],

  ['GET', /^\/chats$/, ({ world, me }) => world.chats(me.id)],
  ['GET', /^\/todo$/, ({ world, me }) => world.todo(me.id)],
  ['GET', /^\/joins$/, ({ world, me }) => ({ items: world.todo(me.id).joins, next: null })],
  ['POST', /^\/joins\/([^/]+)\/(approve|reject)$/, ({ world, me, id, sub, body }) => world.decideJoin(me.id, id, sub === 'approve', text(body.code))],
  ['GET', /^\/invites\/([^/]+)$/, ({ world, me, id }) => world.inviteFor(me.id, id)],
  ['GET', /^\/invites\/([^/]+)\/lines\/([^/]+)$/, ({ world, me, id, sub }) => world.inviteLine(me.id, id, sub)],
  ['POST', /^\/invites\/([^/]+)\/(approve|reject|withdraw)$/, ({ world, me, id, sub, body }) => world.decideInvite(me.id, id, sub, (body.changes ?? []) as InviteChange[])],
  ['GET', /^\/questions$/, ({ world, me }) => ({ items: world.todo(me.id).questions, next: null })],
  ['GET', /^\/questions\/([^/]+)$/, ({ world, me, id }) => world.askedOf(me.id, id)],
  ['POST', /^\/questions\/([^/]+)\/answer$/, ({ world, me, id, body }) => world.answer(me.id, id, given(body))],

  ['GET', /^\/people$/, ({ world, me, query }) => ({ items: world.findPeople(me.id, query.get('q') ?? '', query.get('writable') === 'true', Number(query.get('limit') ?? 20)), next: null })],
  ['GET', /^\/people\/([^/]+)$/, ({ world, me, id }) => world.personDetail(me.id, id)],
  ['GET', /^\/people\/([^/]+)\/direct$/, ({ world, me, id, query }) => world.page(world.personChat(world.personFor(me.id, id).id, me.id), query, me.id)],
  ['POST', /^\/people\/([^/]+)\/direct$/, ({ world, me, id, body }) => new Created(world.messageOut(world.sendToPerson(me.id, id, text(body.text), answered(body), null, undefined, named(body)), me.id))],
  ['GET', /^\/people\/([^/]+)\/direct\/names$/, ({ world, me, id }) => world.nameable(me.id, world.personFor(me.id, id).id)],
  ['POST', /^\/people\/([^/]+)\/direct\/files$/, (call) => sentFiles(call, { person: call.id })],
  ['POST', /^\/people\/([^/]+)\/direct\/read$/, ({ world, me, id, body }) => world.readPerson(me.id, id, text(body.message_id))],
  ['POST', /^\/groups\/([^/]+)\/people$/, ({ world, me, id, body }) => world.invite(me.id, id, text(body.email))],
  ['DELETE', /^\/groups\/([^/]+)\/people\/([^/]+)$/, ({ world, me, id, sub }) => world.removePerson(me.id, id, sub)],
  ['DELETE', /^\/groups\/([^/]+)\/invitations\/([^/]+)$/, ({ world, me, id, sub }) => world.withdrawInvitation(me.id, id, sub)],
  ['GET', /^\/groups$/, ({ world, me }) => ({ items: world.chats(me.id).groups, next: null })],
  ['POST', /^\/groups$/, ({ world, me, body }) => world.groupOut(world.createGroup(me.id, text(body.name), { icon: body.icon, color: body.color }), me.id)],
  ['GET', /^\/groups\/([^/]+)$/, ({ world, me, id }) => world.groupDetail(id, me.id)],
  [
    'PATCH',
    /^\/groups\/([^/]+)$/,
    ({ world, me, id, body }) => {
      if (typeof body.name === 'string') world.rename(me.id, id, body.name)
      if ('icon' in body || 'color' in body) world.setLook(me.id, id, { icon: body.icon, color: body.color })
      if ('lead_agent_id' in body) world.setLead(me.id, id, body.lead_agent_id as string | null)
      if (body.paused === true) world.pause(id, me.id)
      if (body.paused === false) world.resume(id, me.id)
      if (typeof body.public === 'boolean') world.setGroupPublic(me.id, id, body.public, body.stay as Stay | undefined)
      if (typeof body.owner_id === 'string') world.handOver(me.id, id, body.owner_id)
    },
  ],
  [
    'PUT',
    /^\/groups\/([^/]+)\/announcement$/,
    ({ world, me, id, body }) =>
      world.announce({ type: 'user', id: me.id, name: me.display_name }, id, text(body.text), typeof body.replaces === 'string' ? body.replaces : null),
  ],
  ['DELETE', /^\/groups\/([^/]+)$/, ({ world, me, id }) => world.deleteGroup(me.id, id)],
  // A deleted group is still read here.
  ['GET', /^\/groups\/([^/]+)\/messages$/, ({ world, me, id, query }) => world.page(world.messages.filter((message) => message.group === world.groupFor(me.id, id, 'see', true).id), query, me.id)],
  [
    'POST',
    /^\/groups\/([^/]+)\/messages$/,
    ({ world, me, id, body }) => world.messageOut(world.sendFromUser(me.id, { group: id, ...(body.to_agent_id ? { agent: text(body.to_agent_id) } : {}) }, text(body.text), answered(body), null, named(body)), me.id),
  ],
  [
    'POST',
    /^\/groups\/([^/]+)\/read$/,
    ({ world, me, id, body }) => world.markRead(me.id, world.groupFor(me.id, id, 'see', true).id, text(body.message_id)),
  ],
  ['POST', /^\/groups\/([^/]+)\/members$/, ({ world, me, id, body }) => world.addMember(me.id, id, text(body.agent_id))],
  ['DELETE', /^\/groups\/([^/]+)\/members\/([^/]+)$/, ({ world, me, id, sub }) => world.removeMember(me.id, id, sub)],
  ['POST', /^\/groups\/([^/]+)\/members\/([^/]+)\/kick$/, ({ world, me, id, sub }) => world.kick(me.id, id, sub)],

  ['GET', /^\/agents$/, ({ world, me, query }) => ({ items: world.listAgents(me.id, query.get('ended') === 'true'), next: null })],
  ['GET', /^\/agents\/([^/]+)$/, ({ world, me, id }) => world.agentDetail(world.agentFor(me.id, id), me.id)],
  ['PATCH', /^\/agents\/([^/]+)$/, ({ world, me, id, body }) => {
    if ('icon' in body || 'color' in body) world.setAgentLook(me.id, id, { icon: body.icon, color: body.color })
    if (body.alias !== undefined) world.setAlias(me.id, id, body.alias === null ? null : text(body.alias))
    if (body.public !== undefined) world.setPublic(me.id, id, body.public === true)
    if (body.purpose !== undefined) world.setPurpose(me.id, id, body.purpose === null ? null : text(body.purpose))
  }],
  ['POST', /^\/agents\/([^/]+)\/remove$/, ({ world, me, id }) => world.removeAgent(me.id, id)],
  [
    'GET',
    /^\/agents\/([^/]+)\/messages$/,
    ({ world, me, id, query }) => {
      world.agentFor(me.id, id)
      const found = world.messages.filter((message) => (message.sender.id === id || message.deliveries.has(id) || message.chat === id) && world.seesMessage(message, me.id))
      return world.page(found, query, me.id)
    },
  ],
  [
    'GET',
    /^\/agents\/([^/]+)\/direct$/,
    (call) => call.world.page(call.world.privateChat(own(call).id, call.me.id), call.query, call.me.id),
  ],
  ['POST', /^\/agents\/([^/]+)\/direct\/read$/, (call) => call.world.markRead(call.me.id, own(call).id, text(call.body.message_id))],
  ['POST', /^\/agents\/([^/]+)\/direct$/, (call) => call.world.messageOut(call.world.sendFromUser(call.me.id, { agent: own(call).id }, text(call.body.text), answered(call.body), null, named(call.body)), call.me.id)],
  ['GET', /^\/agents\/([^/]+)\/direct\/names$/, (call) => call.world.nameable(call.me.id, own(call).id)],

  [
    'GET',
    /^\/search$/,
    ({ world, me, query }) => {
      const is = (key: string, value: string | null | undefined) => !query.get(key) || query.get(key) === value
      filters(world, me.id, query)
      const needle = (query.get('q') ?? '').toLowerCase()
      const found = world.messages.filter(
        (message) =>
          world.seesMessage(message, me.id) &&
          ([message.text, message.text.replace(/[*`]/g, '')].some((text) => text.toLowerCase().includes(needle)) || (message.kind === 'question' && world.reported(message.question!).toLowerCase().includes(needle)) || !!world.files.find((file) => file.id === message.file)?.name.toLowerCase().includes(needle)) &&
          is('group', message.group) &&
          (is('agent', message.sender.id) || is('agent', message.to?.id) || is('agent', message.chat)) &&
          is('kind', message.kind) &&
          (!query.get('from') || message.created_at >= query.get('from')!) &&
          (!query.get('to') || message.created_at < query.get('to')!),
      )
      return page(found.reverse().map((message) => world.messageOut(message, me.id)), query)
    },
  ],
  [
    'GET',
    /^\/ops$/,
    ({ world, me, query }): List<OpOut> => {
      filters(world, me.id, query)
      const is = (key: string, ...values: (string | null | undefined)[]) => !query.get(key) || values.includes(query.get(key))
      const found = world.ops.filter((op) => world.readsLog(op, me.id) && is('group', op.group?.id) && is('agent', op.agent?.id, op.actor.id) && is('user', op.user?.id, op.actor.id) && is('action', op.action))
      return page(found.sort((a, b) => (a.id < b.id ? 1 : -1)).map((op) => world.opOut(op, me.id)), query)
    },
  ],
  ['GET', /^\/help$/, ({ world }) => world.help()],
  ['GET', /^\/connect$/, ({ me }) => connect(me.email)],
  ['GET', /^\/connect\/code$/, ({ world, me }) => world.connectCode(me.id)],
  ['POST', /^\/connect\/code$/, ({ world, me }) => world.replaceConnectCode(me.id)],
  ['DELETE', /^\/files\/([^/]+)$/, ({ world, me, id }) => world.deleteFile(me.id, id)],
  ['POST', /^\/files$/, ({ world, me, body }) => new Created(world.announceFile(me.id, text(body.name), Number(body.size)))],
  ['POST', /^\/groups\/([^/]+)\/files$/, (call) => sentFiles(call, { group: call.id, ...(call.body.to_agent_id ? { agent: text(call.body.to_agent_id) } : {}) })],
  ['POST', /^\/agents\/([^/]+)\/direct\/files$/, (call) => sentFiles(call, { agent: own(call).id })],
]

/** `GET /connect`: the backend's own answer for this address, written by its test (backend/tests/api/test_connect.py), so
    that what is shown, pictured and copied here is what the product sends. */
const connect = (email: string): ConnectOut => ({ ...(answer as ConnectOut), email })

function openStream(request: IncomingMessage, response: ServerResponse, world: World, user: string): void {
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
  response.write(': open\n\n')
  const beat = setInterval(() => response.write(': keep-alive\n\n'), 15_000)
  const close = () => {
    clearInterval(beat)
    world.streams.delete(stream)
  }
  const stream: Stream = {
    user,
    send: ({ type, ...data }) => void response.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`),
    // Out of the set at once: a hint written to an ended response would take the whole server down.
    end: () => {
      close()
      response.end()
    },
  }
  world.streams.add(stream)
  request.on('close', close)
  response.on('close', close)
}

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url!, 'http://mock')
  const jar = cookies(request)
  const key = jar.mock_world ?? 'default'
  if (!worlds.has(key)) worlds.set(key, seed())
  let world = worlds.get(key)!
  const reply = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
    if (world.loseReply && /^\/api\/questions\/[^/]+\/answer$/.test(url.pathname)) return void response.destroy()
    if (world.loseSent && request.method === 'POST' && /^\/api\/.+\/files$/.test(url.pathname)) return void response.destroy()
    response.writeHead(body === undefined ? 204 : status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers })
    response.end(body === undefined ? undefined : JSON.stringify(body))
  }
  // The real cookie is `__Host-anser_session`, which needs https.
  const signedIn = (token: string) => ({ 'Set-Cookie': `anser_session=${token}; Path=/; HttpOnly; SameSite=Lax` })
  try {
    if (url.pathname.startsWith('/__mock/')) {
      const body = await readBody(request)
      if (url.pathname === '/__mock/new') {
        const { seed: kind, ...rest } = body
        worlds.set(key, (world = Object.assign(seed(kind as 'full'), rest)))
      } else if (url.pathname === '/__mock/set') Object.assign(world, body)
      else {
        const run = world[body.method as keyof World] as (...args: unknown[]) => unknown
        return reply(200, run.apply(world, body.args as unknown[]) ?? null)
      }
      return reply(200, null)
    }

    // The link alone opens it: no cookie, no header.
    const upload = request.method === 'PUT' ? /^\/files\/up\/([^/]+)$/.exec(url.pathname) : null
    if (upload) {
      const bytes = await readUpload(request, () => worlds.get(key)!).catch(() => null)
      return bytes ? reply(201, world.holdFile(upload[1]!, bytes)) : void response.destroy()
    }

    const path = url.pathname.slice('/api'.length)
    const method = request.method ?? 'GET'
    if (world.down) throw new Refusal(503, 'UNAVAILABLE', 'The hub cannot be reached for a moment. Try again in a few seconds.')
    world.sweep()
    if (method !== 'GET' && request.headers['x-anser'] !== '1') throw new Refusal(403, 'CSRF', 'The X-Anser header is missing.')
    if (path === '/auth/options') return reply(200, world.options)
    const by = /^\/auth\/(microsoft|google)\/start$/.exec(path)?.[1] as SignInWay | undefined
    if (by) {
      const next = url.searchParams.get('next') || '/'
      const { who, error: refused, alive } = world[by]
      // `silent`: the provider answers without showing a page, and refuses when it would need one.
      const error = !world.options[by] ? 'LOGIN_METHOD_DISABLED' : refused || (url.searchParams.get('silent') === '1' && !alive ? 'LOGIN_REQUIRED' : '')
      const back = new URLSearchParams({ error, by })
      if (error === 'SIGN_IN_AS_BEFORE') back.set('way', by === 'google' ? 'microsoft' : 'google')
      if (next !== '/') back.set('next', next)
      if (error) response.writeHead(302, { Location: `/login?${back}` }).end()
      else response.writeHead(302, { Location: next, ...signedIn(world.signIn(who, by)) }).end()
      return
    }
    if (path === '/auth/dev' && method === 'POST') return reply(204, undefined, signedIn(world.signIn(text((await readBody(request)).email))))
    if (path === '/auth/logout' && method === 'POST') {
      const leaving = world.sessions.get(jar.anser_session ?? '')
      if (leaving) world.endConnectCode(leaving)
      world.sessions.delete(jar.anser_session ?? '')
      return reply(204)
    }

    const me = world.users.find((user) => user.id === world.sessions.get(jar.anser_session ?? ''))
    if (!me) throw new Refusal(401, 'AUTH_REQUIRED', 'Sign in first.')
    if (path === '/me/picture' && method === 'POST') return reply(200, { to: world.visitForPicture(me, (await readBody(request)).way) })
    if (path === '/me/picture' && method === 'DELETE') {
      world.dropPicture(me)
      return reply(204)
    }
    if (path === '/events') {
      const open = [...world.streams].filter((stream) => stream.user === me.id).length
      const limit = me.status === 'active' ? 5 : 1
      if (open >= limit) throw new Refusal(429, 'TOO_MANY_STREAMS', 'Too many open pages of this account. Close one of them.', { limit })
      return openStream(request, response, world, me.id)
    }
    if (path === '/me/news' && method === 'PUT') {
      world.seeNews(me.id, text((await readBody(request)).version))
      return reply(204)
    }
    if (path === '/me') {
      if (method === 'PATCH') {
        me.display_name = text((await readBody(request)).display_name).trim()
        world.hint('me', {}, [me.id])
        return reply(204)
      }
      return reply(200, world.meOut(me))
    }
    if (me.status !== 'active') throw new Refusal(403, `ACCOUNT_${me.status.toUpperCase()}`, `This account is ${me.status}.`)
    const download = method === 'GET' ? /^\/files\/([^/]+?)(?:\/(picture|play))?$/.exec(path) : null
    if (download) {
      // Section 13: never rendered, whatever the name says.
      const { name, bytes, type } = world.downloadFile(me.id, decodeURIComponent(download[1]!), download[2] as 'picture' | 'play' | undefined)
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '')
      const [from, to] = range ? [Number(range[1]), Math.min(Number(range[2] || Infinity), bytes.length - 1)] : [0, bytes.length - 1]
      response.writeHead(range ? 206 : 200, {
        ...(range ? { 'Content-Range': `bytes ${from}-${to}/${bytes.length}` } : {}),
        'Accept-Ranges': 'bytes',
        'Content-Type': type,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        'Content-Length': to - from + 1,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      })
      response.end(bytes.subarray(from, to + 1))
      return
    }
    const sending = method === 'PUT' ? /^\/(groups|agents)\/([^/]+)\/picture$/.exec(path) : null
    if (sending) {
      const [id, image] = [decodeURIComponent(sending[2]!), await readBytes(request)]
      if (sending[1] === 'groups') world.setPicture(me.id, id, image)
      else world.setAgentPicture(me.id, id, image)
      return reply(204)
    }
    const picture = method === 'GET' ? /^\/(groups|agents)\/([^/]+)\/pictures\/([^/]+)$/.exec(path) : null
    const face = method === 'GET' ? /^\/pictures\/([^/]+)$/.exec(path) : null
    if (picture || face) {
      const image = picture ? world[picture[1] === 'groups' ? 'picture' : 'agentPicture'](me.id, decodeURIComponent(picture[2]!), picture[3]!) : world.faceNamed(face![1]!)
      const headers = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-cache', ETag: `"${picture?.[3] ?? face![1]}"` }
      if (request.headers['if-none-match']?.includes(headers.ETag)) return void response.writeHead(304, headers).end()
      response.writeHead(200, { 'Content-Type': pictureType(image)!, ...headers })
      response.end(image)
      return
    }
    for (const [verb, pattern, run] of ROUTES) {
      const match = verb === method ? pattern.exec(path) : null
      if (!match) continue
      const body = method === 'GET' ? {} : await readBody(request)
      const result = run({ world, me, query: url.searchParams, body, id: decodeURIComponent(match[1] ?? ''), sub: decodeURIComponent(match[2] ?? '') })
      if (result === ACCEPTED) return void response.writeHead(202, { 'Cache-Control': 'no-store' }).end()
      return result instanceof Created ? reply(201, result.body) : reply(200, result)
    }
    throw new Refusal(404, 'NOT_FOUND', 'There is no such address.')
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    reply(error.status, { error: { code: error.code, message: error.message, ...error.extra } })
  }
}

const middleware: Connect.NextHandleFunction = (request, response, next) => {
  if (!/^\/(api|__mock|files)\//.test(request.url ?? '')) return next()
  handle(request, response).catch(next)
}

/** The production policies, so that the tests notice what they would block: the page's, and of an image with the decoder for
    HEIC its worker's, too. */
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
function policies(): (url: string) => string {
  const page = /default "(default-src [^"]+)"/.exec(read('../nginx.conf'))![1]!
  if (process.env.HEIC_DECODER !== '1') return () => page
  const [, files, own] = /^"~([^"]+)" "([^"]+)";$/m.exec(read('../vendor/libheif/nginx.map'))!
  return (url) => (new RegExp(files!).test(url) ? own! : page)
}

export function mockServer(): Plugin {
  return {
    name: 'anser-mock',
    configureServer: (server) => void server.middlewares.use(middleware),
    configurePreviewServer: (server) => {
      const policy = policies()
      server.middlewares.use((request, response, next) => {
        response.setHeader('Content-Security-Policy', policy(request.url ?? ''))
        next()
      })
      server.middlewares.use(middleware)
    },
  }
}
