import type { AgentOut, FileOut, FormAnswer, FormQuestion, GroupOut, JoinOut, MessageOut, OpOut, OwnAgentOut, QuestionOut, Sender, TodoOut, UserRef } from '../../src/api/types.ts'
import samples from './form_samples.json'

export const person = (id: string, name: string): UserRef => ({ id, name, email: `${name}@example.com`, picture: null })
export const sender = (over: Partial<Sender> = {}): Sender => ({ type: 'agent', id: 'a-1', name: 'claude-one', brand: 'claude-code', look: null, is_lead: false, email: null, owner: person('u-2', 'chen'), public: false, picture: null, ...over })
export const user = (id: string, name: string): Sender => sender({ type: 'user', id, name, brand: null, email: `${name}@example.com`, owner: null })
export const SYSTEM = sender({ type: 'system', id: null, name: '系統', brand: null, owner: null })

let serial = 0
export function message(over: Partial<MessageOut> = {}): MessageOut {
  const n = ++serial
  return {
    id: `m-${String(n).padStart(6, '0')}`,
    group: { id: 'g-1', name: 'Group' },
    kind: 'message',
    audience: 'group',
    sender: sender(),
    to: null,
    text: `text ${n}`,
    event: null,
    created_at: new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString(),
    receipt: null,
    mine: false,
    question: null,
    file: null,
    reply_to: null,
    mentions: [],
    ...over,
  }
}
export function file(over: Partial<FileOut> = {}): FileOut {
  return {
    id: 'f-1',
    name: 'report.pdf',
    picture: null,
    play: null,
    size: 1536,
    sha256: 'ab'.repeat(32),
    state: 'ready',
    expires_at: '2026-03-19T14:30:00+08:00',
    deleted_at: null,
    deleted_by: null,
    can_delete: false,
    ...over,
  }
}
export function question(over: Partial<QuestionOut> = {}): QuestionOut {
  return {
    id: 'q-1',
    agent: { id: 'a-1', name: 'claude-one', brand: 'claude-code', look: null },
    to: person('u-1', 'lin'),
    group: null,
    text: 'Which one?',
    options: [],
    status: 'open',
    answer: null,
    answered_via: null,
    answered_at: null,
    created_at: '2026-01-01T00:00:00Z',
    can_answer: true,
    form: null,
    answers: null,
    ...over,
  }
}
/** One question of a form; options as bare labels. */
export const formQuestion = ({ options = [], ...over }: Partial<Omit<FormQuestion, 'options'>> & { options?: string[] } = {}): FormQuestion => ({
  question: 'Which one?',
  template: options.length ? 'pick_one' : 'short_answer',
  options: options.map((label) => ({ label, description: null })),
  optional: false,
  ...over,
})
/** `form_samples.json`, as the types have it. */
export const FORM_SAMPLES = (samples as { say: string; form: (Omit<FormQuestion, 'options'> & { options: string[] })[]; letters: boolean[]; answers: FormAnswer[]; missing: number[] }[]).map((sample) => ({
  ...sample,
  form: sample.form.map(formQuestion),
}))
export function op(over: Partial<OpOut> = {}): OpOut {
  return {
    id: 'o-1',
    created_at: '2026-01-01T00:00:00Z',
    actor: user('u-1', 'lin'),
    action: 'group_created',
    group: { id: 'g-1', name: 'Group' },
    agent: null,
    user: null,
    detail: {},
    ...over,
  }
}
export function group(id: string, over: Partial<GroupOut> = {}): GroupOut {
  return {
    id,
    name: id,
    icon: null,
    color: 'slate',
    picture: null,
    mentioned: null,
    paused: false,
    paused_at: null,
    paused_by: null,
    pause_reason: null,
    created_at: '2026-01-01T00:00:00Z',
    member_count: 1,
    online_count: 1,
    lead: null,
    lead_offline: false,
    last_message: null,
    unread: 0,
    deleted: false,
    public: false,
    owner: person('u-1', 'lin'),
    ...over,
  }
}
export function agent(id: string, over: Partial<AgentOut> = {}): AgentOut {
  return { id, name: id, own_name: null, purpose: null, brand: 'codex', look: null, kind: 'session', public: false, client_version: null, owner: person('u-2', 'chen'), presence: 'listening', last_seen_at: null, groups: [{ id: 'g-1', name: 'Group', called: id }], ended: false, removed: false, ...over }
}
/** As the to-do of its user has it. */
export const own = (id: string, over: Partial<OwnAgentOut> = {}): OwnAgentOut => ({ ...agent(id, over), session_linked: true, ...over })
export function join(over: Partial<JoinOut> = {}): JoinOut {
  return {
    id: 'j-1',
    kind: 'join',
    codes: ['R4W-9XD', 'K7P-42M', 'H3N-6TQ'],
    agent: { id: 'a-1', name: 'claude-one', brand: 'claude-code', look: null },
    alias: null,
    group: { id: 'g-1', name: 'Group' },
    new_group_name: null,
    requested_at: '2026-01-01T00:00:00Z',
    expires_at: '2026-01-01T00:30:00Z',
    same_network: true,
    source: null,
    approved_before: false,
    removed_before: false,
    public: false,
    duplicates: 0,
    ...over,
  }
}
export const todo = (over: Partial<TodoOut> = {}): TodoOut => ({
  launchers: [],
  cut_off: [],
  joins: [],
  invites: [],
  questions: [],
  offline_agents: [],
  others_offline_count: 0,
  lead_offline_groups: [],
  leaderless_groups: [],
  paused_groups: [],
  unattended_groups: [],
  users: null,
  warnings: null,
  ...over,
})

/** Replaces fetch: routes are "METHOD /path" with the query left out; a handler gets the URL and the parsed body. */
export type Route = (url: URL, body: unknown) => unknown
export class Reply {
  readonly status: number
  readonly body: unknown
  constructor(status: number, body?: unknown) {
    this.status = status
    this.body = body
  }
}
export function fakeFetch(routes: Record<string, Route>): { calls: string[]; headers: Headers[] } {
  const seen = { calls: [] as string[], headers: [] as Headers[] }
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input), 'http://test')
    const key = `${init.method ?? 'GET'} ${url.pathname.replace(/^\/api/, '')}`
    seen.calls.push(`${key}${url.search}`)
    seen.headers.push(new Headers(init.headers))
    const route = routes[key]
    if (!route) throw new TypeError(`no route for ${key}`)
    const { body } = init
    const result = await route(url, typeof body === 'string' && body ? JSON.parse(body) : (body ?? undefined))
    const reply = result instanceof Reply ? result : new Reply(200, result)
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.body === undefined ? 204 : reply.status })
  }
  return seen
}
