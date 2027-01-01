/** Where an agent runs, in its details: who sees what, every reason for "unknown", and when it is read again. */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import type { AgentDetail, AgentOut, Connection, MeOut } from '../../src/api/types.ts'
import AgentConnection from '../../src/components/AgentConnection.vue'
import { i18n, LOCALES, setLocale } from '../../src/i18n/index.ts'
import { useDirectory } from '../../src/stores/directory.ts'
import { useSession } from '../../src/stores/session.ts'
import { agent, fakeFetch, person } from './samples.ts'

const lin: MeOut = { ...person('u-1', 'lin'), display_name: 'lin', status: 'active', is_admin: false, created_at: '2026-01-01T00:00:00Z', last_login_at: null, ways: [], unconfirmed: false, withdrawable: false, picture: null, picture_from: null, picture_ways: [], news_seen: null, admins: null }
const KNOWN: Connection = { session_id: '0199b2c4-7d1e', session_linked: true, last_source: '203.0.113.7' }
const NOTHING: Connection = { session_id: null, session_linked: false, last_source: null }
const HOST = 'lin-mbp.local'

let app: App
let root: HTMLElement
let answer: AgentDetail
let asked: number
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
const settle = async () => {
  await vi.advanceTimersByTimeAsync(5)
  await nextTick()
}

/** Its page, which has read the agent. */
async function show(over: Partial<AgentOut>, connection: Connection | null, me: Partial<MeOut> = {}, host: string | null = HOST): Promise<void> {
  const shown = agent('a-1', { owner: person('u-1', 'lin'), ...over })
  answer = { ...shown, host_name: host, connection, leads_for_you: false, invited_by: null }
  asked = 0
  fakeFetch({ 'GET /agents/a-1': () => (asked++, answer) })
  useSession().me = { ...lin, ...me }
  app = createApp({ render: () => h(AgentConnection, { agent: shown }) }).use(i18n)
  root = document.body.appendChild(document.createElement('div'))
  app.mount(root)
  await useDirectory().loadAgent('a-1')
  asked = 0
  await nextTick()
}
async function toggle(open: boolean): Promise<void> {
  const details = root.querySelector('details')!
  details.open = open
  details.dispatchEvent(new Event('toggle'))
  await settle()
}
/** The row that stands open: label, value, why there is none. */
const host = () => [...(root.querySelector(':scope > div')?.children ?? [])].map(text)
const facts = () => [...root.querySelectorAll('.fact')].map((fact) => [text(fact.querySelector('bdi') ?? fact.querySelector('span')), text(fact.querySelector('.value + .tiny')), fact.querySelector('button')?.getAttribute('aria-label') ?? null])
/** Opened, with these facts. */
async function opened(over: Partial<AgentOut>, connection: Connection | null): Promise<ReturnType<typeof facts>> {
  await show(over, connection)
  await toggle(true)
  const found = facts()
  end()
  return found
}
function end(): void {
  app.unmount()
  root.remove()
  setActivePinia(createPinia())
}

beforeEach(async () => {
  vi.useFakeTimers()
  setActivePinia(createPinia())
  await setLocale('en')
})
afterEach(() => {
  app.unmount()
  root.remove()
  vi.useRealTimers()
})

describe('who sees what', () => {
  it('its own user: the name of its computer; the rest closed at first, and not asked for again until it is opened', async () => {
    await show({}, KNOWN)
    expect(host()).toEqual(['Host name, reported by its computer, not checked', HOST])
    expect([root.querySelector('details')!.open, asked, text(root.querySelector('summary'))]).toEqual([false, 0, 'Connection'])
    await toggle(true)
    expect(asked).toBe(1)
    expect([...root.querySelectorAll('.fact > .tiny:first-child')].map(text)).toEqual(['IP address of its last call', 'Session ID'])
    expect(facts()).toEqual([
      ['203.0.113.7', '', 'Copy IP address'],
      ['0199b2c4-7d1e', 'To continue this conversation elsewhere, close its terminal first.', 'Copy session ID'],
    ])
    expect(text(root.querySelector('.known > p'))).toBe('Only you and admins see this.')
  })
  it('an admin all of it; everybody else the name, or not a word when there is none', async () => {
    await show({ owner: person('u-2', 'chen') }, KNOWN, { is_admin: true })
    await toggle(true)
    expect([host()[1], text(root.querySelector('.known > p'))]).toEqual([HOST, 'Only its user and admins see this.'])
    end()
    for (const over of [{}, { public: true }, { kind: 'standing' as const, public: true }]) {
      await show({ owner: person('u-2', 'chen'), ...over }, null)
      expect([root.querySelector('details'), text(root), asked]).toEqual([null, `Host name, reported by its computer, not checked${HOST}`, 0])
      end()
      await show({ owner: person('u-2', 'chen'), ...over }, null, {}, null)
      expect(text(root)).toBe('')
      end()
    }
  })
  it('a name is text, whatever it looks like', async () => {
    await show({}, KNOWN, {}, '<img src=x>')
    expect([host()[1], root.querySelector('img')]).toEqual(['<img src=x>', null])
  })
  it('of an agent known from a list only, nothing yet', async () => {
    await show({}, KNOWN)
    useDirectory().single.clear()
    await nextTick()
    expect([host(), text(root)]).toEqual([[], 'ConnectionLoading…'])
  })
})

describe('what is said beside it', () => {
  it('of a session id: typed by the model in Claude Code, and in use while the agent is there', async () => {
    const note = async (over: Partial<AgentOut>) => (await opened(over, KNOWN))[1]![1]
    const [typed, running] = ['Typed by the agent, not checked. After /clear it may still be that of the earlier conversation.', 'To continue this conversation elsewhere, close its terminal first.']
    expect(await note({ brand: 'claude-code' })).toBe(`${typed} ${running}`)
    expect(await note({ brand: 'claude-code', presence: 'offline' })).toBe(typed)
    expect(await note({ brand: 'antigravity', presence: 'idle' })).toBe(running)
    expect(await note({ brand: 'codex', presence: 'offline' })).toBe('')
    await setLocale('zh-TW')
    expect(await note({ brand: 'claude-code' })).toBe('agent 自己填的，平台沒有查證。清除對話（/clear）之後，可能還是前一個對話的。要在別的地方接續這個對話，請先關掉它的終端機。')
  })

  const called = { ...NOTHING, last_source: '203.0.113.7' }
  it.each<[string, Partial<AgentOut>, Connection | null, string]>([
    ['removed', { removed: true }, called, 'The agent was removed, so the hub no longer keeps it.'],
    ['a CLI that tells none', { brand: 'cursor' }, called, 'This CLI does not tell the hub.'],
    ['known without an id to show', {}, { ...called, session_linked: true }, 'The hub has no ID to show yet; the agent’s next call may bring it.'],
    ['Codex, held by another agent', {}, called, 'The hub could not link a conversation to this agent.'],
    ['Antigravity', { brand: 'antigravity' }, called, 'The hub could not link a conversation to this agent.'],
    ['Claude Code', { brand: 'claude-code' }, called, 'It has not reported it yet.'],
  ])('no session id: %s', async (_, over, connection, reason) => {
    expect((await opened(over, connection))[1]).toEqual(['Unknown', reason, null])
  })
  it('one without a session has no line for its id, whatever its CLI', async () => {
    for (const brand of ['hermes', 'codex'] as const) {
      expect(await opened({ kind: 'standing', public: false, brand }, called)).toEqual([['203.0.113.7', '', 'Copy IP address']])
    }
  })
  it.each<[string, Partial<AgentOut>, Connection, string]>([
    ['a session', {}, called, 'Reported when the agent saves its key file.'],
    ['a public session', { public: true }, called, 'Reported when the agent saves its key file.'],
    ['without a session', { kind: 'standing' }, called, 'Reported when its computer checks for messages.'],
  ])('no host name: %s', async (_, over, connection, reason) => {
    await show(over, connection, {}, null)
    expect(host()).toEqual(['Host name', 'Unknown', reason])
  })
  it.each<[string, Partial<AgentOut>, Connection | null]>([
    ['silent for long', {}, { ...NOTHING, session_linked: true }],
    ['removed long ago', { removed: true }, NOTHING],
    ['without a session, and it never called', { kind: 'standing' }, NOTHING],
    ['a hub that is older than the page', {}, null],
  ])('nothing known: one reason and no rows: %s', async (_, over, connection) => {
    await show(over, connection, {}, null)
    await toggle(true)
    const reason = 'The hub keeps this from recent calls only, and this agent has made none lately.'
    expect([host()[2], facts(), text(root.querySelector('.inside'))]).toEqual([reason, [], reason])
  })
  it.each(LOCALES)('names what is copied in %s', async (language) => {
    await setLocale(language)
    const names = { 'zh-TW': ['複製 Session ID', '複製 IP'], 'zh-CN': ['复制 Session ID', '复制 IP'], en: ['Copy session ID', 'Copy IP address'] }
    const found = await opened({}, KNOWN)
    expect([found[1]![2], found[0]![2]]).toEqual(names[language])
  })
})

// The prompt promised that until its version 14: a merge must not bring it back.
it.each(LOCALES)('no text says that only a few see the name of a computer (%s)', (language) => {
  const said = JSON.stringify(i18n.global.getLocaleMessage(language)).match(/(hostname[)）]|computer[’']s name|host name|電腦的名稱|电脑的名称|主機名稱|主机名)[^。.;；"]*/g) ?? []
  expect(said.length).toBeGreaterThan(4)
  expect(said.filter((text) => /只有|\bonly\b/i.test(text))).toEqual([])
})

it('is read again every minute while somebody looks, and only then', async () => {
  await show({}, KNOWN)
  await toggle(true)
  expect(asked).toBe(1)
  answer = { ...answer, connection: { ...KNOWN, last_source: '198.51.100.7' } }
  await vi.advanceTimersByTimeAsync(60_000)
  expect([asked, facts()[0]![0]]).toEqual([2, '198.51.100.7'])
  const seen = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  await vi.advanceTimersByTimeAsync(180_000)
  expect(asked).toBe(2)
  seen.mockRestore()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(asked).toBe(3)
  await toggle(false)
  await vi.advanceTimersByTimeAsync(180_000)
  expect(asked).toBe(3)
  await toggle(true)
  app.unmount()
  await vi.advanceTimersByTimeAsync(180_000)
  expect(asked).toBe(4)
  expect(useDirectory().failures.size).toBe(0)
})
