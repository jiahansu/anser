import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import type { AgentLook, ChatsOut, MeOut, MessageOut, MessagePage, SignInWay } from '../../src/api/types.ts'
import { useChats } from '../../src/stores/chats.ts'
import { useDirectory } from '../../src/stores/directory.ts'
import { useDrafts } from '../../src/stores/drafts.ts'
import { forgetGroup } from '../../src/stores/forget.ts'
import { useLive } from '../../src/stores/live.ts'
import { useLaunchers } from '../../src/stores/launchers.ts'
import { browser, useSession } from '../../src/stores/session.ts'
import { mergeMessages, useThreads } from '../../src/stores/threads.ts'
import { agent, fakeFetch, file, group, message, own, person, Reply, sender, todo } from './samples.ts'

const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
beforeEach(() => setActivePinia(createPinia()))

/** A thread on a fake server, as types.ts words it: newest first, pages of `size`, `before`, `after` and `around`. */
function server(all: MessageOut[], size = 3) {
  return (url: URL): MessagePage | Reply => {
    const at = (key: string) => all.findIndex((item) => item.id === url.searchParams.get(key))
    let [from, to] = [Math.max(0, all.length - size), all.length]
    if (url.searchParams.has('around')) {
      if (at('around') < 0) return new Reply(404, { error: { code: 'MESSAGE_NOT_FOUND', message: '找不到這則訊息。' } })
      from = Math.max(0, at('around') - Math.floor(size / 2))
      to = Math.min(all.length, from + size)
    } else if (url.searchParams.has('after')) {
      from = at('after') + 1
      to = Math.min(all.length, from + size)
    } else if (url.searchParams.has('before')) {
      to = at('before')
      from = Math.max(0, to - size)
    }
    const items = all.slice(from, to)
    return { items: [...items].reverse(), next: items.length && from > 0 ? items[0]!.id : null, later: items.length && to < all.length ? items.at(-1)!.id : null }
  }
}

describe('computers', () => {
  const at = (name: string) => ({ items: [{ id: 'l-1', name, online: true, agents: [] }] })
  it('are read again after the connection broke, where they were read before', async () => {
    let name = 'before'
    const { calls } = fakeFetch({ 'GET /me': () => me, 'GET /chats': noChats, 'GET /todo': () => todo(), 'GET /agents': () => ({ items: [], next: null }), 'GET /launchers': () => at(name) })
    await useSession().load()
    useLive().handle({ type: 'face' })
    await settle()
    expect(calls).not.toContain('GET /launchers')
    await useLaunchers().load()
    name = 'after'
    useLive().handle({ type: 'face' })
    await settle()
    expect(useLaunchers().all?.map((one) => one.name)).toEqual(['after'])
  })

  it('of one account are gone with it, also those that were still on their way', async () => {
    let answer = () => {}
    const held = new Promise<void>((resolve) => (answer = resolve))
    fakeFetch({ 'GET /launchers': async () => (await held, at('of the first')) })
    const launchers = useLaunchers()
    const first = launchers.load()
    launchers.reset()
    answer()
    await first
    expect(launchers.all).toBeNull()
  })
})

describe('threads', () => {
  it('merges by id, in time order, taking the newer copy', () => {
    const [a, b, c] = [message(), message(), message()]
    expect(mergeMessages([a, c], [{ ...a, text: 'new' }, b]).map((m) => m.text)).toEqual(['new', b.text, c.text])
  })

  it('pages back and shares a load between callers', async () => {
    const all = Array.from({ length: 8 }, () => message())
    const { calls } = fakeFetch({ 'GET /groups/g-1/messages': server(all) })
    const threads = useThreads()
    await threads.refresh('g:g-1')
    const state = threads.thread('g:g-1')
    expect(state.items).toEqual(all.slice(5))
    await Promise.all([threads.older('g:g-1'), threads.older('g:g-1')])
    await threads.older('g:g-1')
    expect([state.items.length, state.next, calls.length]).toEqual([8, null, 3])
    await threads.older('g:g-1')
    expect(calls).toHaveLength(3)
  })

  it('closes the gap after a disconnect and reports only what is new', async () => {
    const all = Array.from({ length: 4 }, () => message())
    fakeFetch({ 'GET /groups/g-1/messages': server(all) })
    const threads = useThreads()
    const arrived: string[][] = []
    threads.onArrival((_key, messages) => arrived.push(messages.map((m) => m.id)))
    await threads.refresh('g:g-1')
    expect(arrived).toEqual([])
    const fresh = Array.from({ length: 7 }, () => message())
    all.push(...fresh)
    await threads.refresh('g:g-1')
    expect(threads.thread('g:g-1').items.map((m) => m.id)).toEqual(all.slice(1).map((m) => m.id))
    expect(arrived).toEqual([fresh.map((m) => m.id)])
  })

  it('starts over when the gap is too long, without a hole in the middle', async () => {
    const all = Array.from({ length: 3 }, () => message())
    fakeFetch({ 'GET /groups/g-1/messages': server(all) })
    const threads = useThreads()
    await threads.refresh('g:g-1')
    all.push(...Array.from({ length: 60 }, () => message()))
    await threads.refresh('g:g-1')
    const state = threads.thread('g:g-1')
    expect(state.items).toEqual(all.slice(-30))
    expect(state.next).toBe(state.items[0]!.id)
  })

  it('opens a window around one message with a single request, however far back it is', async () => {
    const all = Array.from({ length: 1200 }, () => message())
    const hit = all[40]!
    const { calls } = fakeFetch({ 'GET /groups/g-1/messages': server(all, 5) })
    const threads = useThreads()
    await threads.around('g:g-1', hit.id)
    const state = threads.thread('g:g-1')
    expect(calls).toEqual([`GET /groups/g-1/messages?around=${hit.id}&limit=50`])
    expect(state.items).toEqual(all.slice(38, 43))
    expect([state.next, state.later, state.anchor]).toEqual([all[38]!.id, all[42]!.id, hit.id])
  })

  it('does not let new messages join a window, and walks forward page by page until it follows again', async () => {
    const all = Array.from({ length: 12 }, () => message())
    fakeFetch({ 'GET /groups/g-1/messages': server(all, 5) })
    const threads = useThreads()
    const arrived: string[] = []
    threads.onArrival((_key, messages) => arrived.push(...messages.map((m) => m.id)))
    await threads.around('g:g-1', all[3]!.id)
    const state = threads.thread('g:g-1')
    all.push(message())
    // A receipt changed inside the window; the new message is elsewhere.
    all[3] = { ...all[3]!, text: 'edited' }
    await threads.refresh('g:g-1')
    expect([state.items.length, state.items[2]!.text, arrived]).toEqual([5, 'edited', []])
    await Promise.all([threads.newer('g:g-1'), threads.newer('g:g-1')])
    expect([state.items.length, state.later]).toEqual([10, all[10]!.id])
    await threads.newer('g:g-1')
    expect([state.items.map((m) => m.id), state.later]).toEqual([all.slice(1).map((m) => m.id), null])
    all.push(message())
    await threads.refresh('g:g-1')
    expect(arrived).toEqual([all.at(-1)!.id])
  })

  it('keeps a window free of the newest page that was on its way when it opened', async () => {
    const all = Array.from({ length: 12 }, () => message())
    let arrive = () => {}
    const held = new Promise<void>((resolve) => (arrive = resolve))
    let slow = false
    fakeFetch({ 'GET /groups/g-1/messages': async (url: URL) => {
      if (slow && !url.searchParams.has('around')) await held
      return server(all)(url)
    } })
    const threads = useThreads()
    await threads.refresh('g:g-1')
    slow = true
    const running = threads.refresh('g:g-1')
    await threads.around('g:g-1', all[3]!.id)
    arrive()
    await running
    expect(threads.thread('g:g-1')).toMatchObject({ items: all.slice(2, 5), next: all[2]!.id, later: all[4]!.id })
  })

  it('leaves a window for the newest page when the user sends from inside it', async () => {
    const all = Array.from({ length: 12 }, () => message())
    fakeFetch({ 'GET /groups/g-1/messages': server(all, 5) })
    const threads = useThreads()
    await threads.around('g:g-1', all[3]!.id)
    const sent = message({ mine: true })
    all.push(sent)
    threads.add('g:g-1', sent)
    await settle()
    expect(threads.thread('g:g-1')).toMatchObject({ later: null, anchor: '', items: all.slice(-5) })
  })

  it('reads a message that changed far back again with one request, and only where it is shown', async () => {
    const shared = message({ kind: 'file', text: '', file: file() })
    const all = [message(), shared, ...Array.from({ length: 8 }, () => message())]
    const { calls } = fakeFetch({ 'GET /groups/g-1/messages': server(all), 'GET /groups/g-2/messages': server([message()]) })
    const threads = useThreads()
    for (const key of ['g:g-1', 'g:g-2'] as const) await threads.refresh(key)
    while (threads.thread('g:g-1').next) await threads.older('g:g-1')
    all[1] = { ...shared, file: file({ state: 'deleted', deleted_by: person('u-1', 'lin'), deleted_at: '2026-03-18T10:00:00+08:00' }) }
    all.push(message())
    calls.length = 0
    await threads.refreshFile('f-1')
    expect(calls).toEqual([`GET /groups/g-1/messages?around=${shared.id}&limit=50`])
    const state = threads.thread('g:g-1')
    expect(state.items.find((item) => item.id === shared.id)?.file).toMatchObject({ state: 'deleted', deleted_by: { name: 'lin' } })
    // Only the answer about what is on screen is taken: the new message comes with the next refresh, announced.
    expect(state.items).toHaveLength(10)
    await threads.refreshFile('f-none')
    expect(calls).toHaveLength(1)
  })

  it('says so when the message is not in this conversation', async () => {
    fakeFetch({ 'GET /groups/g-1/messages': server([message()]) })
    await expect(useThreads().around('g:g-1', 'm-none')).rejects.toMatchObject({ status: 404, code: 'MESSAGE_NOT_FOUND' })
  })

  it('keeps an error of the first load and clears it on success', async () => {
    let down = true
    fakeFetch({ 'GET /agents/a-1/direct': (url) => (down ? new Reply(503, { error: { code: 'X', message: '壞了' } }) : server([message()])(url)) })
    const threads = useThreads()
    await threads.refresh('d:a-1').catch(() => {})
    expect(threads.thread('d:a-1')).toMatchObject({ error: '壞了', loaded: false })
    down = false
    await threads.refresh('d:a-1')
    expect(threads.thread('d:a-1')).toMatchObject({ error: '', loaded: true })
  })
})

const me: MeOut = { id: 'u-1', email: 'lin@example.com', display_name: 'lin', status: 'active', is_admin: false, created_at: '2026-01-01T00:00:00Z', last_login_at: null, ways: [], unconfirmed: false, withdrawable: false, picture: null, picture_from: null, picture_ways: [], news_seen: null, admins: null }
const noChats = (): ChatsOut => ({ todo_count: 0, groups: [], directs: [], people: [] })

describe('chats', () => {
  it('sorts by last message, chats without one last', async () => {
    const [old, recent] = [message(), message()]
    fakeFetch({
      'GET /chats': (): ChatsOut => ({
        todo_count: 2,
        groups: [group('empty', { member_count: 0 }), group('old', { last_message: old }), group('quiet')],
        directs: [{ agent: agent('a-1', { name: 'one' }), last_message: recent, unread: 4, hidden: false }], people: [],
      }),
    })
    const chats = useChats()
    await chats.load()
    expect(chats.count).toBe(2)
    expect(chats.entries.map((entry) => [entry.name, entry.last()])).toEqual([
      ['one', recent.text],
      ['old', `claude-one：${old.text}`],
      ['empty', '還沒有 agent'],
      ['quiet', '還沒有訊息'],
    ])
    chats.clearUnread('d:a-1')
    expect(chats.entries[0]!.unread).toBe(0)
  })

  it('says where the user was called by name, until it is read', async () => {
    const named = message()
    fakeFetch({ 'GET /chats': (): ChatsOut => ({ todo_count: 0, groups: [group('g-1', { last_message: named, unread: 1, mentioned: named }), group('g-2')], directs: [], people: [] }) })
    const chats = useChats()
    await chats.load()
    const told = () => chats.entries.map(({ name, mentioned }) => [name, mentioned])
    expect(told()).toEqual([['g-1', true], ['g-2', false]])
    chats.clearUnread('g:g-1')
    expect(told()).toEqual([['g-1', false], ['g-2', false]])
  })

  it('tells groups of the same name apart by the end of their id', async () => {
    fakeFetch({ 'GET /chats': (): ChatsOut => ({ ...noChats(), groups: [group('g-aaaaaaaa1111', { name: '測試' }), group('g-bbbbbbbb2222', { name: ' 測試' }), group('g-cccccccc3333', { name: '其他' })] }) })
    const chats = useChats()
    await chats.load()
    expect(chats.entries.map((entry) => entry.twin).sort()).toEqual(['', '1111', '2222'])
    expect([chats.label({ id: 'g-aaaaaaaa1111', name: '測試' }), chats.label({ id: 'g-cccccccc3333', name: '其他' })]).toEqual(['測試（…1111）', '其他'])
    // A new group, and a group that keeps its own name.
    expect([chats.taken('測試'), chats.taken('新的'), chats.taken('其他', 'g-cccccccc3333'), chats.taken('其他', 'g-aaaaaaaa1111')]).toEqual([true, false, false, true])
  })

  it('says why the left column is empty, and stops saying it once it is not', async () => {
    let down = true
    fakeFetch({ 'GET /chats': () => (down ? new Reply(500, { error: { code: 'X', message: '壞了' } }) : noChats()), 'GET /todo': () => (down ? new Reply(500, {}) : todo()) })
    const chats = useChats()
    await chats.load().catch(() => {})
    expect([chats.chats, chats.error]).toEqual([null, '壞了'])
    down = false
    await chats.load()
    expect([chats.chats, chats.error]).toEqual([noChats(), ''])
    // With something to show a later failure stays quiet: the banner about the connection covers it.
    down = true
    await chats.load().catch(() => {})
    expect(chats.error).toBe('')
  })

  it('counts the to-do as the server does', async () => {
    fakeFetch({ 'GET /todo': () => todo({ offline_agents: [own('a-1', { presence: 'offline' })], others_offline_count: 7, warnings: [{ kind: 'backup_old', at: null }], users: [] }) })
    const chats = useChats()
    await chats.loadTodo()
    expect(chats.count).toBe(2)
  })
})

describe('directory', () => {
  it('takes the reason of a pause from the group, with no second request', async () => {
    const paused = group('g-1', { paused: true, paused_at: '2026-01-01T00:00:00Z', pause_reason: 'user', paused_by: person('u-2', 'chen') })
    const { calls } = fakeFetch({ 'GET /groups/g-1': () => ({ ...paused, members: [] }) })
    const directory = useDirectory()
    await directory.loadGroup('g-1')
    expect(calls).toEqual(['GET /groups/g-1'])
    expect(directory.groups.get('g-1')).toMatchObject({ pause_reason: 'user', paused_by: { name: 'chen' } })
  })

  it('drops a group that is gone and keeps a deleted one for reading', async () => {
    let answer: unknown = { ...group('g-1'), members: [agent('a-1')] }
    fakeFetch({ 'GET /groups/g-1': () => answer })
    const directory = useDirectory()
    await directory.loadGroup('g-1')
    answer = { ...group('g-1', { deleted: true }), members: [] }
    await directory.loadGroup('g-1')
    expect(directory.groups.get('g-1')).toMatchObject({ deleted: true, members: [] })
    answer = new Reply(404, { error: { code: 'GROUP_NOT_FOUND', message: '找不到這個群組。' } })
    await directory.loadGroup('g-1').catch(() => {})
    // Worded from the code by the page's own catalogue, not the server's sentence.
    expect([directory.groups.has('g-1'), directory.failures.get('g:g-1')]).toEqual([false, '找不到這個群組。可能已經刪除，或你不在群組裡。'])
    // A server that is only down leaves what was on screen.
    answer = { ...group('g-1'), members: [] }
    await directory.loadGroup('g-1')
    answer = new Reply(503, {})
    await directory.loadGroup('g-1').catch(() => {})
    expect(directory.groups.has('g-1')).toBe(true)
  })

  it('shows the true state after a confirmation that failed', async () => {
    fakeFetch({
      'PATCH /groups/g-1': () => new Reply(409, { error: { code: 'X', message: '不行' } }),
      'GET /groups/g-1': () => ({ ...group('g-1'), members: [] }),
      'GET /chats': noChats,
      'GET /todo': () => todo(),
    })
    const directory = useDirectory()
    await expect(directory.setPaused('g-1', false)).rejects.toMatchObject({ code: 'X' })
    expect(directory.groups.get('g-1')?.paused).toBe(false)
  })

  it('lists ended agents only when they are asked for', async () => {
    const [here, gone] = [agent('a-1'), agent('a-2', { groups: [], ended: true })]
    const { calls } = fakeFetch({ 'GET /agents': (url) => ({ items: url.searchParams.get('ended') === 'true' ? [here, gone] : [here], next: null }) })
    const directory = useDirectory()
    await directory.loadAgents()
    expect([directory.agents!.map((item) => item.id), directory.agent('a-2')]).toEqual([['a-1'], undefined])
    await directory.loadEveryone()
    expect([calls, directory.agent('a-2')?.ended]).toEqual([['GET /agents', 'GET /agents?ended=true'], true])
  })

  it('knows who is public now, whatever a message said when it was sent', async () => {
    fakeFetch({ 'GET /agents': () => ({ items: [agent('a-1', { public: true }), agent('a-2')], next: null }) })
    const directory = useDirectory()
    // Nothing read yet: what the message says.
    expect([directory.isPublic('a-2', true), directory.isPublic('a-1'), directory.isPublic(null)]).toEqual([true, false, false])
    await directory.loadAgents()
    expect([directory.isPublic('a-1', false), directory.isPublic('a-2', true), directory.isPublic('a-gone', true)]).toEqual([true, false, true])
  })
})

describe('session', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  it('knows signed-out from unreachable, and that nothing has failed before the first answer', async () => {
    let reply = new Reply(503, {})
    fakeFetch({ 'GET /me': () => reply })
    const session = useSession()
    expect([session.known, session.unreachable]).toEqual([false, false])
    await expect(session.load()).rejects.toMatchObject({ status: 503 })
    expect([session.known, session.unreachable, session.me]).toEqual([false, true, null])
    reply = new Reply(401, {})
    await session.load()
    expect([session.known, session.unreachable, session.me]).toEqual([true, false, null])
    reply = new Reply(200, { ...me, status: 'pending', admins: ['lin'] })
    await session.load()
    expect([session.active, session.me?.admins]).toEqual([false, ['lin']])
  })

  it('renews through Microsoft without a click, but only where somebody was signed in', async () => {
    let options = { microsoft: true, google: false, dev: false }
    fakeFetch({ 'GET /me': () => me, 'GET /auth/options': () => options, 'POST /auth/logout': () => undefined })
    const go = vi.spyOn(browser, 'go').mockImplementation(() => {})
    const session = useSession()
    // A browser that never signed in gets the sign-in page.
    expect([await session.renew('/g/g-1?m=2'), go.mock.calls]).toEqual([false, []])
    await session.load()
    expect(session.renewing).toBeNull()
    expect(await session.renew('/g/g-1?m=2')).toBe(true)
    expect(go.mock.calls).toEqual([['/api/auth/microsoft/start?next=%2Fg%2Fg-1%3Fm%3D2&silent=1']])
    // The page says what is going on until the browser has left.
    expect(session.renewing).toBe('microsoft')
    // Straight again would be a loop: a sign-in that works and a session that does not.
    expect(await session.renew('/chats')).toBe(false)
    sessionStorage.clear()
    options = { microsoft: false, google: false, dev: true }
    expect(await session.renew('/chats')).toBe(false)
    options = { microsoft: true, google: false, dev: false }
    expect(await session.renew('//evil.example.com')).toBe(true)
    expect(go.mock.calls.at(-1)).toEqual(['/api/auth/microsoft/start?next=%2F&silent=1'])
    // Signing out by hand is a wish to stay out.
    sessionStorage.clear()
    await session.logout()
    expect(await session.renew('/chats')).toBe(false)
    go.mockRestore()
  })

  it.each(['here', 'in another tab', 'here, where nothing can be stored'])('an answer from before a sign-out by hand does not undo it: %s', async (where) => {
    let answer = () => {}
    let held: Promise<void> | undefined
    fakeFetch({ 'GET /me': async () => (await held, me), 'GET /auth/options': () => ({ microsoft: true, google: false, dev: false }), 'POST /auth/logout': () => undefined })
    const go = vi.spyOn(browser, 'go').mockImplementation(() => {})
    const full = where.endsWith('stored') ? vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') }) : null
    const session = useSession()
    await session.load()
    expect(session.active).toBe(true)
    held = new Promise((resolve) => (answer = resolve))
    session.unreachable = true
    const late = session.load()
    if (where === 'in another tab') localStorage.clear()
    else await session.logout()
    answer()
    await late
    expect([session.me, session.known, session.unreachable, await session.renew('/chats')]).toEqual([null, true, false, false])
    expect(go).not.toHaveBeenCalled()
    // The next sign-in counts again.
    held = undefined
    await session.load()
    expect(session.active).toBe(true)
    full?.mockRestore()
    go.mockRestore()
  })

  it.each<[string, SignInWay[], SignInWay | null, string | null, SignInWay]>([
    ['the only way there is', ['google'], null, null, 'google'],
    ['the button that was pressed', ['microsoft', 'google'], 'google', null, 'google'],
    ['the one of the last time', ['microsoft', 'google'], null, 'google', 'google'],
    ['the button, though the last time was another', ['microsoft', 'google'], 'microsoft', 'google', 'microsoft'],
    ['not a button whose sign-in led nowhere', ['microsoft'], 'google', null, 'microsoft'],
    ['a browser of before there were two', ['microsoft'], null, '1', 'microsoft'],
  ])('renews by %s', async (_, ways, pressed, before, way) => {
    fakeFetch({ 'GET /me': () => ({ ...me, ways }), 'GET /auth/options': () => ({ microsoft: true, google: true, dev: false }) })
    const go = vi.spyOn(browser, 'go').mockImplementation(() => {})
    const session = useSession()
    if (before) localStorage.setItem('anser.was_signed_in', before)
    if (pressed) session.pressed(pressed)
    await session.load()
    expect(await session.renew('/chats')).toBe(true)
    expect([go.mock.calls, session.renewing]).toEqual([[[`/api/auth/${way}/start?next=%2Fchats&silent=1`]], way])
    go.mockRestore()
  })

  it('does not renew by a way that this hub no longer offers', async () => {
    fakeFetch({ 'GET /me': () => ({ ...me, ways: ['google'] }), 'GET /auth/options': () => ({ microsoft: true, google: false, dev: false }) })
    const session = useSession()
    await session.load()
    expect(await session.renew('/chats')).toBe(false)
  })
})

describe('live hints', () => {
  async function ready(status: MeOut['status'] = 'active') {
    const seen = fakeFetch({
      'GET /me': () => ({ ...me, status }),
      'GET /chats': noChats,
      'GET /todo': () => todo(),
      'GET /standing-agents': () => ({ items: [], next: null }),
      'GET /groups/g-1/messages': server([message()]),
      'GET /agents/a-1/messages': server([message()]),
      'GET /agents/a-2/messages': server([message()]),
      'GET /agents/a-1/direct': server([message()]),
      'GET /groups/g-1': () => ({ ...group('g-1'), members: [] }),
      'GET /agents': () => ({ items: [], next: null }),
      'GET /agents/a-1': () => agent('a-1'),
    })
    const live = useLive()
    await useSession().load()
    await nextTick()
    await settle()
    const threads = useThreads()
    if (status === 'active') for (const key of ['g:g-1', 'h:a-1', 'h:a-2', 'd:a-1'] as const) await threads.refresh(key)
    seen.calls.length = 0
    const after = async (hint: Parameters<typeof live.handle>[0]) => {
      seen.calls.length = 0
      live.handle(hint)
      await settle()
      return seen.calls.map((call) => call.replace('GET ', '').replace('?limit=50', '')).sort()
    }
    return after
  }

  it('refetch what a message can touch and nothing else', async () => {
    const after = await ready()
    expect(await after({ type: 'message', group_id: 'g-1' })).toEqual(['/agents/a-1/messages', '/agents/a-2/messages', '/chats', '/groups/g-1/messages'])
    expect(await after({ type: 'message', agent_id: 'a-1' })).toEqual(['/agents/a-1/direct', '/agents/a-1/messages', '/chats'])
    expect(await after({ type: 'message', group_id: 'g-other' })).toEqual(['/agents/a-1/messages', '/agents/a-2/messages', '/chats'])
  })
  it('refresh a loaded group and agent, and only the to-do for joins', async () => {
    const after = await ready()
    await useDirectory().loadGroup('g-1')
    await useDirectory().loadAgent('a-1')
    await useDirectory().loadAgents()
    expect(await after({ type: 'group', group_id: 'g-1' })).toEqual(['/agents', '/agents/a-1', '/chats', '/groups/g-1', '/todo'])
    expect(await after({ type: 'group', group_id: 'g-other' })).toEqual(['/agents', '/agents/a-1', '/chats', '/todo'])
    expect(await after({ type: 'agent', agent_id: 'a-2' })).toEqual(['/agents', '/chats', '/groups/g-1', '/todo'])
    expect(await after({ type: 'join' })).toEqual(['/todo'])
  })
  it('reach a conversation that is still being loaded: its answer may be older than the hint', async () => {
    const all = [message()]
    let answer: (() => void) | undefined
    const slow = server(all)
    fakeFetch({
      'GET /me': () => me,
      'GET /chats': noChats,
      'GET /todo': () => todo(),
      'GET /standing-agents': () => ({ items: [], next: null }),
      'GET /groups/g-1/messages': async (url) => {
        const page = structuredClone(slow(url))
        if (!answer) await new Promise<void>((resolve) => (answer = resolve))
        return page
      },
    })
    const live = useLive()
    await useSession().load()
    const threads = useThreads()
    const first = threads.refresh('g:g-1')
    await settle()
    all.push(message({ text: 'meanwhile' }))
    live.handle({ type: 'message', group_id: 'g-1' })
    answer!()
    await first
    await settle()
    expect(threads.thread('g:g-1').items.at(-1)!.text).toBe('meanwhile')
  })
  /** The first read of a group and an agent stands still until `answer`, with what the server knew at its beginning. */
  async function firstRead(now: { name: string; status?: number }) {
    let answer = () => {}
    const held = new Promise<void>((resolve) => (answer = resolve))
    let reads = 0
    const read = (made: () => object) => async () => {
      const [status, body] = [now.status, made()]
      if (reads++ === 0) await held
      return status ? new Reply(status, { error: { code: status === 404 ? 'GROUP_NOT_FOUND' : 'UNAVAILABLE', message: '' } }) : body
    }
    const seen = fakeFetch({
      'GET /me': () => me,
      'GET /chats': noChats,
      'GET /todo': () => todo(),
      'GET /standing-agents': () => ({ items: [], next: null }),
      'GET /groups/g-1': read(() => ({ ...group('g-1', { name: now.name }), members: [] })),
      'GET /agents/a-1': read(() => ({ ...agent('a-1'), name: now.name })),
      'GET /agents': read(() => ({ items: [{ ...agent('a-1'), name: now.name }], next: null })),
    })
    await useSession().load()
    seen.calls.length = 0
    return { answer, of: (path: string) => seen.calls.filter((call) => call === `GET ${path}`).length }
  }
  it('reach a group that is read for the first time: once more after it, however many they are', async () => {
    const now = { name: 'before' }
    const { answer, of } = await firstRead(now)
    const first = useDirectory().loadGroup('g-1')
    await settle()
    now.name = 'after'
    for (let n = 0; n < 5; n++) useLive().handle({ type: 'group', group_id: 'g-1' })
    useLive().handle({ type: 'group', group_id: 'g-other' })
    answer()
    await first
    await settle()
    expect(useDirectory().groups.get('g-1')!.name).toBe('after')
    expect([of('/groups/g-1'), of('/groups/g-other')]).toEqual([2, 0])
  })
  it('reach an agent, and the list of the agents, read for the first time', async () => {
    for (const [path, load, name] of [
      ['/agents/a-1', () => useDirectory().loadAgent('a-1'), () => useDirectory().single.get('a-1')?.name],
      ['/agents', () => useDirectory().loadAgents(), () => useDirectory().agents?.[0]?.name],
    ] as const) {
      setActivePinia(createPinia())
      const now = { name: 'before' }
      const { answer, of } = await firstRead(now)
      const first = load()
      await settle()
      now.name = 'after'
      useLive().handle({ type: 'agent', agent_id: 'a-1' })
      answer()
      await first
      await settle()
      expect([path, name(), of(path)]).toEqual([path, 'after', 2])
    }
  })
  it('bring no group back that is lost while it is read for the first time', async () => {
    for (const left of [false, true]) {
      setActivePinia(createPinia())
      const now: { name: string; status?: number } = { name: 'before' }
      const { answer, of } = await firstRead(now)
      const first = useDirectory().loadGroup('g-1').catch(() => undefined)
      await settle()
      now.status = 404
      if (left) forgetGroup('g-1')
      useLive().handle({ type: 'group', group_id: 'g-1' })
      answer()
      await first
      await settle()
      expect([left, useDirectory().groups.has('g-1'), useDirectory().lost.has('g-1')]).toEqual([left, false, true])
      expect(of('/groups/g-1')).toBeLessThanOrEqual(3)
    }
  })
  it('ask once more for a group whose first read fails', async () => {
    const now: { name: string; status?: number } = { name: 'before', status: 503 }
    const { answer, of } = await firstRead(now)
    const first = useDirectory().loadGroup('g-1').catch(() => undefined)
    await settle()
    useLive().handle({ type: 'group', group_id: 'g-1' })
    answer()
    await first
    await settle()
    expect([useDirectory().groups.has('g-1'), useDirectory().failures.has('g:g-1'), of('/groups/g-1')]).toEqual([false, true, 2])
  })
  it('reach a message that changed further back than a refresh looks', async () => {
    const old = message({ kind: 'file', text: '', file: file() })
    const all = [old, ...Array.from({ length: 60 }, () => message())]
    const seen = fakeFetch({ 'GET /me': () => me, 'GET /chats': noChats, 'GET /todo': () => todo(), 'GET /standing-agents': () => ({ items: [], next: null }), 'GET /groups/g-1/messages': server(all, 50) })
    const live = useLive()
    await useSession().load()
    const threads = useThreads()
    await threads.refresh('g:g-1')
    await threads.older('g:g-1')
    const hinted = async (id: string) => {
      seen.calls.length = 0
      live.handle({ type: 'message', id, group_id: 'g-1' })
      await settle()
      return seen.calls.filter((call) => call.includes('/messages'))
    }
    // Among the newest: the ordinary refresh brings it.
    expect(await hinted(all.at(-1)!.id)).toEqual(['GET /groups/g-1/messages?limit=50'])
    all[0] = { ...old, file: file({ state: 'deleted' }) }
    expect((await hinted(old.id)).sort()).toEqual([`GET /groups/g-1/messages?around=${old.id}&limit=50`, 'GET /groups/g-1/messages?limit=50'])
    expect(threads.thread('g:g-1').items[0]!.file?.state).toBe('deleted')
    // A message nobody has on screen costs nothing more.
    expect(await hinted('m-elsewhere')).toEqual(['GET /groups/g-1/messages?limit=50'])
  })
  it('take what an agent wears from its messages, also far back, once this user does not see it any more', async () => {
    const look: AgentLook = { icon: 'rocket', color: 'navy', picture: null }
    const all = Array.from({ length: 120 }, (_, n) => message({ sender: sender({ id: n % 2 ? 'a-1' : 'a-2', look }) }))
    let seen = true
    const { calls } = fakeFetch({
      'GET /me': () => me,
      'GET /chats': noChats,
      'GET /todo': () => todo(),
      'GET /agents/a-1/direct': server(all, 50),
      'GET /agents/a-1': () => (seen ? agent('a-1', { look }) : new Reply(404, { error: { code: 'AGENT_NOT_FOUND', message: 'gone' } })),
      'GET /agents/a-2': () => agent('a-2', { look }),
    })
    const [threads, live] = [useThreads(), useLive()]
    await useSession().load()
    await threads.refresh('d:a-1')
    await threads.older('d:a-1')
    const wearing = (id: string) => threads.thread('d:a-1').items.filter(({ sender }) => sender.id === id && sender.look).length
    expect([wearing('a-1'), wearing('a-2')]).toEqual([50, 50])
    // It comes or goes: no message is read again.
    const read = () => calls.filter((call) => call.includes('/direct')).length
    const before = read()
    live.handle({ type: 'agent', agent_id: 'a-1' })
    await settle()
    expect([wearing('a-1'), read()]).toEqual([50, before])
    seen = false
    for (const [n, one] of all.entries()) if (n % 2) all[n] = { ...one, sender: sender({ id: 'a-1' }) }
    live.handle({ type: 'agent', agent_id: 'a-1' })
    await vi.waitFor(() => expect([wearing('a-1'), wearing('a-2')]).toEqual([0, 50]))
  })
  it('ask once about an agent that only an administrator is told the look of, and again when a hint names it', async () => {
    const look: AgentLook = { icon: 'rocket', color: 'navy', picture: null }
    const all = Array.from({ length: 120 }, () => message({ sender: sender({ id: 'a-1', look }) }))
    let status = 503
    const { calls } = fakeFetch({
      'GET /me': () => ({ ...me, is_admin: true }),
      'GET /chats': noChats,
      'GET /todo': () => todo(),
      'GET /groups/g-1/messages': server(all, 50),
      'GET /agents/a-1': () => new Reply(status, { error: { code: 'AGENT_NOT_FOUND', message: 'gone' } }),
    })
    const [threads, live] = [useThreads(), useLive()]
    await useSession().load()
    await threads.refresh('g:g-1')
    await threads.older('g:g-1')
    const asked = async (id: string) => {
      calls.length = 0
      live.handle({ type: 'agent', agent_id: id })
      await settle()
      return [calls.filter((call) => call.endsWith('/agents/a-1')).length, calls.filter((call) => call.includes('around=')).length]
    }
    // The hub was away: nothing is known yet.
    expect((await asked('a-2'))[0]).toBe(1)
    status = 404
    const [once, pages] = await asked('a-2')
    expect([once, pages! > 0]).toEqual([1, true])
    expect([await asked('a-2'), await asked('a-3')]).toEqual([[0, 0], [0, 0]])
    expect(await asked('a-1')).toEqual([1, pages])
    expect(threads.thread('g:g-1').items.every(({ sender }) => sender.look)).toBe(true)
  })
  it('reach the files far back when somebody else may delete them: a new owner, made public or private', async () => {
    const ref = { id: 'g-1', name: 'One' }
    let mine = true
    const shared = (text: string, more: Parameters<typeof message>[0] = {}) => message({ kind: 'file', text, group: ref, file: file(), ...more })
    const all = [shared('first'), shared('second'), message(), shared('expired', { file: file({ state: 'expired' }) }), ...Array.from({ length: 60 }, () => message({ group: ref })), shared('elsewhere', { group: { id: 'g-2', name: 'Two' } }), ...Array.from({ length: 60 }, () => message({ group: ref }))]
    // As the hub does it: worked out for the reader when it is asked.
    const now = () => all.map((one) => (one.file?.state === 'ready' ? { ...one, file: { ...one.file, can_delete: mine } } : one))
    let one = { ...group('g-1'), public: false, owner: person('u-1', 'lin') }
    const seen = fakeFetch({
      'GET /me': () => me,
      'GET /chats': () => ({ todo_count: 0, groups: [one], directs: [], people: [] }),
      'GET /todo': () => todo(),
      'GET /standing-agents': () => ({ items: [], next: null }),
      'GET /agents': () => ({ items: [], next: null }),
      'GET /groups/g-1/messages': (url) => server(now(), 50)(url),
      'GET /agents/a-1/messages': (url) => server(now(), 50)(url),
    })
    const live = useLive()
    await useSession().load()
    await nextTick()
    await settle()
    const threads = useThreads()
    for (const key of ['g:g-1', 'h:a-1'] as const) {
      await threads.refresh(key)
      while (threads.thread(key).next) await threads.older(key)
    }
    const changed = async (next: Partial<typeof one>, right: boolean) => {
      one = { ...one, ...next }
      mine = right
      seen.calls.length = 0
      live.handle({ type: 'group', group_id: 'g-1' })
      await settle()
      return seen.calls.filter((call) => call.includes('/messages'))
    }
    const rights = (key: 'g:g-1' | 'h:a-1') => threads.thread(key).items.filter(({ file }) => file).map(({ text, file }) => `${text} ${file!.can_delete}`)
    const before = threads.thread('g:g-1').items.map(({ id }) => id)
    // Two files on one page: one request for each place that shows them.
    const asked = ['agents/a-1', 'groups/g-1'].map((place) => `GET /${place}/messages?around=${all[0]!.id}&limit=50`)
    expect((await changed({ owner: person('u-2', 'chen') }, false)).sort()).toEqual(asked)
    for (const key of ['g:g-1', 'h:a-1'] as const) expect(rights(key).slice(0, 2)).toEqual(['first false', 'second false'])
    expect((await changed({ public: true }, true)).sort()).toEqual(asked)
    expect(rights('g:g-1').slice(0, 2)).toEqual(['first true', 'second true'])
    // Nothing moves where it is read, and any other change of the group asks for nothing.
    expect(threads.thread('g:g-1').items.map(({ id }) => id)).toEqual(before)
    expect(await changed({ name: 'Another', paused: true }, true)).toEqual([])
  })
  it('reach a face far back when it is another one, or somebody has their first', async () => {
    const from = (name: string | null) => ({ ...person('u-2', 'chen'), type: 'user' as const, picture: name && `/api/pictures/${name}` })
    let now: string | null = 'one'
    const old = message({ text: 'far back' })
    const rest = Array.from({ length: 120 }, () => message())
    const seen = fakeFetch({
      'GET /me': () => me,
      'GET /chats': noChats,
      'GET /todo': () => todo(),
      'GET /standing-agents': () => ({ items: [], next: null }),
      'GET /agents': () => ({ items: [], next: null }),
      'GET /groups/g-1/messages': (url) => server([{ ...old, sender: { ...old.sender, ...from(now) } }, ...rest], 50)(url),
    })
    const live = useLive()
    await useSession().load()
    await nextTick()
    const threads = useThreads()
    await threads.refresh('g:g-1')
    while (threads.thread('g:g-1').next) await threads.older('g:g-1')
    const before = threads.thread('g:g-1').items.map(({ id }) => id)
    const face = () => threads.thread('g:g-1').items[0]!.sender.picture
    const hinted = async (next: string | null, id?: string) => {
      now = next
      seen.calls.length = 0
      live.handle({ type: 'face', id })
      await settle()
      return seen.calls.filter((call) => call.includes('/messages'))
    }
    expect(face()).toBe('/api/pictures/one')
    // Only the page around the one that shows it, beside the newest one.
    expect((await hinted('two', 'one')).sort()).toEqual([`GET /groups/g-1/messages?around=${old.id}&limit=50`, 'GET /groups/g-1/messages?limit=50'])
    expect(face()).toBe('/api/pictures/two')
    await hinted(null, 'two')
    expect(face()).toBeNull()
    // Whose first one it is nobody says: everything that is loaded is looked at.
    await hinted('three')
    expect(face()).toBe('/api/pictures/three')
    expect(threads.thread('g:g-1').items.map(({ id }) => id)).toEqual(before)
    // The accounts are not read again for it: that would take an administrator back to the first page of them.
    expect(live.accountHints).toBe(0)
  })
  it('read a private chat again without moving its read marker', async () => {
    const after = await ready()
    // The answer of a public agent arrives while the user is somewhere else: only a POST may mark it read.
    expect(await after({ type: 'message', agent_id: 'a-1' })).toEqual(['/agents/a-1/direct', '/agents/a-1/messages', '/chats'])
  })
  it('count the hints that may mean another account: the accounts have no hint of their own', async () => {
    const after = await ready()
    const live = useLive()
    expect(live.accountHints).toBe(0)
    expect(await after({ type: 'todo' })).toEqual(['/todo'])
    expect(live.accountHints).toBe(1)
    for (const type of ['join', 'agent', 'group', 'question', 'message', 'chats', 'me'] as const) await after({ type })
    expect(live.accountHints).toBe(1)
  })
  it('ask for nothing but /me while the account is not active', async () => {
    const after = await ready('pending')
    expect(await after({ type: 'todo' })).toEqual([])
    expect(await after({ type: 'message' })).toEqual([])
    expect(await after({ type: 'me' })).toEqual(['/me'])
  })
})

describe('drafts', () => {
  const half = () => ({ at: 1, reviewed: false, answers: [{ picked: ['staging'], none: false, own_words: '' }, { picked: [], none: false, own_words: 'half' }] })
  const kept = () => JSON.parse(sessionStorage.getItem('anser.drafts') ?? 'null') as unknown

  it('keeps a half-filled form while the tab is out of sight, and nothing else', () => {
    sessionStorage.clear()
    const drafts = useDrafts()
    drafts.message('g:1').text = 'half a sentence'
    drafts.answers.set('q-1', 'yes, but')
    drafts.forms.set('q-2', half())
    // Opened and left as it was: nothing to keep.
    drafts.forms.set('q-3', { at: 1, reviewed: false, answers: [{ picked: [], none: false, own_words: ' ' }] })
    drafts.keep('user-1', false)
    expect(kept()).toEqual({ owner: 'user-1', messages: [], answers: [], forms: [['q-2', half()]] })
    expect(localStorage.getItem('anser.drafts')).toBeNull()

    // The phone dropped the tab: a new page for the same account.
    drafts.reset()
    expect(drafts.forms.size).toBe(0)
    drafts.restore('user-1')
    expect([...drafts.forms]).toEqual([['q-2', half()]])
    expect(kept()).toBeNull()
    // For anybody else it is gone.
    drafts.keep('user-1', false)
    drafts.reset()
    drafts.restore('user-2')
    expect([drafts.forms.size, kept()]).toEqual([0, null])

    // Sent: what was put away at the last look goes with it, also when the tab dies without another one.
    drafts.forms.set('q-2', half())
    drafts.keep('user-1', false)
    drafts.drop('q-2')
    expect(kept()).toBeNull()
    // Emptied by hand: nothing stays from last time.
    drafts.forms.set('q-2', half())
    drafts.keep('user-1', false)
    drafts.forms.clear()
    drafts.keep('user-1', false)
    expect(kept()).toBeNull()
  })

  it('carries a half-filled form over the renewal of the session with everything else, and trusts nothing it finds', () => {
    sessionStorage.clear()
    const drafts = useDrafts()
    drafts.answers.set('q-1', 'yes, but')
    drafts.forms.set('q-2', half())
    drafts.keep('user-1')
    expect(kept()).toEqual({ owner: 'user-1', messages: [], answers: [['q-1', 'yes, but']], forms: [['q-2', half()]] })
    sessionStorage.setItem('anser.drafts', JSON.stringify({ owner: 'user-1', forms: [['q-4', half()], ['q-5', { ...half(), at: 7 }], ['q-6', null], 'x', [7, half()]] }))
    drafts.reset()
    drafts.restore('user-1')
    expect([...drafts.forms.keys()]).toEqual(['q-4'])
  })

  it('knows whether something stands in a question that would be lost with it', () => {
    const drafts = useDrafts()
    drafts.answers.set('q-1', ' ')
    drafts.answers.set('q-2', 'x')
    drafts.forms.set('q-3', half())
    // "None of these" alone is no text to give back.
    drafts.forms.set('q-4', { at: 0, reviewed: false, answers: [{ picked: [], none: true, own_words: ' ' }] })
    expect(['q-0', 'q-1', 'q-2', 'q-3', 'q-4'].map(drafts.written)).toEqual([false, false, true, true, false])
  })

  it('keeps text per chat and starts with everyone', () => {
    const drafts = useDrafts()
    drafts.message('g:1').text = 'half a sentence'
    expect(drafts.message('g:2')).toEqual({ text: '', to: 'all', toName: '' })
    expect(drafts.message('g:1').text).toBe('half a sentence')
    drafts.reset()
    expect(drafts.message('g:1').text).toBe('')
  })

  it('a reply turns the box to the agent that wrote, and back when it is sent or given up', () => {
    const drafts = useDrafts()
    const report = message({ text: '2 failed', file: file({ name: 'log.txt' }) })
    const codex = { id: 'a-1', name: 'claude-one' }
    drafts.message('g:1').text = 'half'
    drafts.answer('g:1', report, codex)
    const draft = drafts.message('g:1')
    expect([draft.text, draft.to, draft.toName, draft.before]).toEqual(['half', 'a-1', 'claude-one', { to: 'all', toName: '' }])
    // Only what the line and the quote need; of the file its name.
    expect(draft.reply).toEqual({ id: report.id, kind: 'message', sender: report.sender, mine: false, text: '2 failed', question: null, file: { name: 'log.txt' }, mentions: [] })
    // Another one in its place: back is still where it was at first.
    drafts.answer('g:1', message(), { id: 'a-2', name: 'two' })
    expect([draft.to, draft.before]).toEqual(['a-2', { to: 'all', toName: '' }])
    drafts.settle('g:1')
    expect(draft).toEqual({ text: 'half', to: 'all', toName: '' })

    // To a person, or to an agent that cannot be chosen; to the one that is chosen already: nothing to go back to.
    drafts.answer('g:1', report)
    expect([draft.to, draft.before]).toEqual(['all', undefined])
    Object.assign(draft, { to: 'a-1', toName: 'claude-one' })
    drafts.answer('g:1', report, codex)
    drafts.settle('g:1')
    expect(draft).toEqual({ text: 'half', to: 'a-1', toName: 'claude-one' })
    drafts.settle('g:none')
    expect(drafts.messages.has('g:none')).toBe(false)
  })

  it('carries a reply over the renewal of the session, and trusts nothing it finds there', () => {
    sessionStorage.clear()
    const drafts = useDrafts()
    drafts.message('g:1').text = 'half'
    drafts.answer('g:1', message({ text: 'said' }), { id: 'a-1', name: 'one' })
    const before = JSON.parse(JSON.stringify(drafts.message('g:1'))) as unknown
    drafts.keep('user-1')
    drafts.reset()
    drafts.restore('user-1')
    expect(drafts.message('g:1')).toEqual(before)
    const kept = (over: object) => sessionStorage.setItem('anser.drafts', JSON.stringify({ owner: 'user-1', messages: [['g:1', { text: 'half', to: 'all', toName: '', ...over }]] }))
    for (const reply of ['m-1', null, {}, { id: 'm-1', kind: 'message', text: 'x', sender: null }, { id: 1, kind: 'message', text: 'x', sender: { name: 'x' } }]) {
      kept({ reply, before: { to: 'all' } })
      drafts.reset()
      drafts.restore('user-1')
      expect(drafts.message('g:1')).toEqual({ text: 'half', to: 'all', toName: '' })
    }
  })

  it('carries who was picked behind an @ along with the text, and trusts nothing it finds there', () => {
    sessionStorage.clear()
    const drafts = useDrafts()
    const named = [{ type: 'agent' as const, id: 'a-1', name: 'one' }, { type: 'group' as const, id: 'g-1', name: 'x' }]
    Object.assign(drafts.message('g:1'), { text: '@one half @x', named })
    drafts.keep('user-1')
    drafts.reset()
    drafts.restore('user-1')
    expect(drafts.message('g:1').named).toEqual(named)
    for (const found of ['x', null, {}, [null, 'a-1', { type: 'team', id: 'g-1', name: 'x' }, { type: 'user', id: 1, name: 'x' }]]) {
      sessionStorage.setItem('anser.drafts', JSON.stringify({ owner: 'user-1', messages: [['g:1', { text: 'half', to: 'all', toName: '', named: found }]] }))
      drafts.reset()
      drafts.restore('user-1')
      expect(drafts.message('g:1')).toEqual({ text: 'half', to: 'all', toName: '' })
    }
  })

  it('carries what was being typed over the renewal of the session, in the tab only and for the same account', () => {
    sessionStorage.clear()
    const drafts = useDrafts()
    Object.assign(drafts.message('g:1'), { text: 'half a sentence', to: 'a-22222222', toName: 'codex' })
    drafts.message('g:2')
    drafts.answers.set('q-1', 'yes, but')
    drafts.answers.set('q-2', '  ')
    drafts.keep('user-1')
    // Only what holds text, and nowhere a closed tab would leave it.
    expect(JSON.parse(sessionStorage.getItem('anser.drafts')!)).toEqual({
      owner: 'user-1',
      messages: [['g:1', { text: 'half a sentence', to: 'a-22222222', toName: 'codex' }]],
      answers: [['q-1', 'yes, but']],
    })
    expect(localStorage.getItem('anser.drafts')).toBeNull()
    // The reload: a new page, the same account.
    drafts.reset()
    drafts.restore('user-1')
    expect(drafts.message('g:1')).toEqual({ text: 'half a sentence', to: 'a-22222222', toName: 'codex' })
    expect([...drafts.answers]).toEqual([['q-1', 'yes, but']])
    expect(sessionStorage.getItem('anser.drafts')).toBeNull()

    // A message was chosen to reply to, and nothing is written yet.
    drafts.reset()
    drafts.answer('g:1', message({ text: 'Which one?' }))
    drafts.keep('user-1')
    drafts.reset()
    drafts.restore('user-1')
    expect(drafts.message('g:1').reply?.text).toBe('Which one?')
    drafts.reset()
    drafts.message('g:1').text = 'half a sentence'

    // Another account comes back: nothing is put in front of it, and nothing is left behind.
    drafts.keep('user-1')
    drafts.reset()
    drafts.restore('user-2')
    expect([drafts.messages.size, drafts.answers.size, sessionStorage.getItem('anser.drafts')]).toEqual([0, 0, null])
    // Nothing typed: nothing is written. Signed out by hand: what was put away goes.
    drafts.keep('user-1')
    expect(sessionStorage.getItem('anser.drafts')).toBeNull()
    drafts.answers.set('q-1', 'x')
    drafts.keep('user-1')
    drafts.forget()
    expect(sessionStorage.getItem('anser.drafts')).toBeNull()
    // What is there is not ours to trust.
    for (const stored of ['{', '[]', '{"owner":"user-1","messages":[["g:1",{"text":7}],"x"],"answers":{"q":1}}']) {
      sessionStorage.setItem('anser.drafts', stored)
      drafts.reset()
      drafts.restore('user-1')
      expect([drafts.messages.size, drafts.answers.size]).toEqual([0, 0])
    }
  })
})
