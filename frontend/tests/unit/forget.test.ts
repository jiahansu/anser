/** A group that this user may not see any more: `forgetGroup` and everything it reaches (`stores/forget.ts`). */
import { createPinia, disposePinia, getActivePinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { http, setGroupHandler } from '../../src/api/client.ts'
import type { ChatsOut, MessageOut } from '../../src/api/types.ts'
import { usePaged } from '../../src/lib/paged.ts'
import { useChats } from '../../src/stores/chats.ts'
import { useDirectory } from '../../src/stores/directory.ts'
import { useDrafts } from '../../src/stores/drafts.ts'
import { forgetGroup } from '../../src/stores/forget.ts'
import { useOutbox } from '../../src/stores/outbox.ts'
import { useThreads } from '../../src/stores/threads.ts'
import { agent, fakeFetch, group, join, message, question, Reply, todo, type Route } from './samples.ts'

const settle = async () => {
  for (let n = 0; n < 40; n++) await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve))
}
const there = { id: 'g-1', name: 'Secret' }
const other = { id: 'g-2', name: 'Other' }
const missing = () => new Reply(404, { error: { code: 'GROUP_NOT_FOUND', message: 'x' } })
const page = (items: MessageOut[]) => ({ items: [...items].reverse(), next: null, later: null })

/** `gone`: what the hub says from now on. */
function scene() {
  const state = { gone: false }
  const both = <T>(items: T[], of: (item: T) => string | undefined) => items.filter((item) => !state.gone || of(item) !== 'g-1')
  const asked = question({ id: 'q-1', group: there })
  const inside = [message({ group: there, text: 'secret 1' }), message({ group: there, kind: 'question', question: asked })]
  const elsewhere = message({ group: other, text: 'fine' })
  const routes: Record<string, Route> = {
    'GET /chats': (): ChatsOut => ({ todo_count: 0, groups: both([group('g-1', { name: 'Secret' }), group('g-2', { name: 'Other' })], ({ id }) => id), directs: [], people: [] }),
    'GET /todo': () => todo({ questions: both([asked], (one) => one.group?.id), paused_groups: both([group('g-1')], ({ id }) => id), joins: both([join({ group: there })], (one) => one.group?.id) }),
    'GET /groups/g-1': () => (state.gone ? missing() : { ...group('g-1', { name: 'Secret' }), members: [], announcement: null, people: [], invited: null }),
    'GET /groups/g-1/messages': () => (state.gone ? missing() : page(inside)),
    'GET /agents/a-1/messages': () => page(both([...inside, elsewhere], (one) => one.group?.id)),
    'GET /agents/a-1': () => ({ ...agent('a-1'), groups: both([{ ...there, called: 'a-1' }, { ...other, called: 'a-1' }], ({ id }) => id) }),
    'GET /agents': () => ({ items: [{ ...agent('a-1'), groups: both([{ ...there, called: 'a-1' }, { ...other, called: 'a-1' }], ({ id }) => id) }], next: null }),
    'GET /messages/search': () => page(both([...inside, elsewhere], (one) => one.group?.id)),
  }
  return { state, routes, seen: fakeFetch(routes), inside, elsewhere }
}
async function opened() {
  const made = scene()
  const [chats, directory, threads, drafts] = [useChats(), useDirectory(), useThreads(), useDrafts()]
  await Promise.all([chats.load(), chats.loadTodo(), directory.loadGroup('g-1'), directory.loadAgents(), directory.loadAgent('a-1'), threads.refresh('g:g-1'), threads.refresh('h:a-1')])
  return { ...made, chats, directory, threads, drafts }
}
const everything = () => JSON.stringify([useChats().$state, [...useDirectory().groups], [...useDirectory().single], useDirectory().agents, [...useThreads().threads], [...useOutbox().parcels]])

beforeEach(() => {
  sessionStorage.clear()
  setActivePinia(createPinia())
})
afterEach(() => {
  disposePinia(getActivePinia()!)
  vi.unstubAllGlobals()
})

describe('a group that is lost', () => {
  it('goes from every list, conversation and detail at the 404 of the group itself, and what is from elsewhere stays', async () => {
    const { state, chats, directory, threads, elsewhere } = await opened()
    chats.last = '/g/g-1'
    expect(everything()).toContain('secret 1')
    state.gone = true
    await expect(directory.loadGroup('g-1')).rejects.toMatchObject({ status: 404 })
    expect(everything()).not.toMatch(/ecret|g-1"/)
    expect(threads.threads.get('h:a-1')!.items.map(({ id }) => id)).toEqual([elsewhere.id])
    expect([chats.last, directory.lost.has('g-1'), chats.chats!.groups.map(({ id }) => id)]).toEqual(['', true, ['g-2']])
    await settle()
    expect(everything()).not.toMatch(/ecret|g-1"/)
  })

  it('is not put back by an answer that was on its way: it is asked for once more', async () => {
    const { state, routes, chats, directory, threads, seen } = await opened()
    const waiting: (() => void)[] = []
    /** As it was when the question arrived, delivered late. */
    const late = (key: string) => {
      const run = routes[key]!
      let first = true
      routes[key] = async (url, body) => {
        const answer = await run(url, body)
        if (!first) return answer
        first = false
        await new Promise<void>((resolve) => waiting.push(resolve))
        return answer
      }
    }
    const paths = ['GET /chats', 'GET /todo', 'GET /agents', 'GET /agents/a-1', 'GET /agents/a-1/messages', 'GET /groups/g-1', 'GET /groups/g-1/messages']
    paths.forEach(late)
    const started = [chats.load(), chats.loadTodo(), directory.loadAgents(), directory.loadAgent('a-1'), threads.refresh('h:a-1'), directory.loadGroup('g-1'), threads.refresh('g:g-1')]
    await settle()
    expect(waiting).toHaveLength(paths.length)
    seen.calls.length = 0
    // Left by the user: known here before any answer says so.
    state.gone = true
    forgetGroup('g-1')
    waiting.forEach((deliver) => deliver())
    await Promise.allSettled(started)
    await settle()
    expect(everything()).not.toMatch(/ecret|g-1"/)
    expect(paths.filter((path) => !seen.calls.some((call) => call.startsWith(path)))).toEqual([])
  })

  it('is not put back by the first of two pages, read before it was lost', async () => {
    const { state, routes, threads, elsewhere } = await opened()
    const old = routes['GET /agents/a-1/messages']!
    const added = [message({ group: there, text: 'secret 2' }), message({ group: other, text: 'fine too' })]
    let pages = 0
    routes['GET /agents/a-1/messages'] = async (url, body) => {
      if (!url.search.includes('before=')) return { ...page(added.filter((one) => !state.gone || one.group?.id !== 'g-1')), next: 'c' }
      if (++pages === 1) {
        state.gone = true
        forgetGroup('g-1')
      }
      return old(url, body)
    }
    await threads.refresh('h:a-1')
    await settle()
    // Once more for the page that was late, and once from scratch.
    expect([everything().includes('ecret'), pages]).toEqual([false, 3])
    expect(threads.threads.get('h:a-1')!.items.map(({ id }) => id)).toEqual([elsewhere.id, added[1]!.id])
  })

  it('leaves its hits in a search and its rows in the log, also of a page that comes late', async () => {
    const { state, routes, elsewhere } = scene()
    const search = effectScope().run(() => usePaged<MessageOut>(() => http.get('/messages/search'), (one) => one.group?.id))!
    await search.reload()
    expect(search.items.value).toHaveLength(3)
    let deliver = () => {}
    const run = routes['GET /messages/search']!
    routes['GET /messages/search'] = async (url, body) => {
      const answer = await run(url, body)
      routes['GET /messages/search'] = run
      await new Promise<void>((resolve) => (deliver = resolve))
      return answer
    }
    const second = search.reload()
    await settle()
    state.gone = true
    forgetGroup('g-1')
    expect(search.items.value.map(({ id }) => id)).toEqual([elsewhere.id])
    deliver()
    await second
    expect(search.items.value.map(({ id }) => id)).toEqual([elsewhere.id])
  })

  it('keeps what this user wrote and did not send, as one text to copy, and nothing of it under the group', async () => {
    const { state, directory, drafts } = await opened()
    Object.assign(drafts.message('g:g-1'), { text: 'half a sentence ', to: 'a-1', toName: 'claude-one' })
    drafts.begin({ id: 'q-1', group: there })
    drafts.answers.set('q-1', 'port 8443')
    drafts.message('announcement:g-1').text = 'Freeze'
    drafts.message('g:g-2').text = 'stays'
    drafts.keep('u-1')
    state.gone = true
    await directory.loadGroup('g-1').catch(() => {})
    expect([...drafts.messages]).toEqual([
      ['g:g-2', { text: 'stays', to: 'all', toName: '' }],
      ['lost:g-1', { text: 'half a sentence\n\nFreeze\n\nport 8443', to: 'all', toName: '' }],
    ])
    expect(drafts.answers.size).toBe(0)
    expect(sessionStorage.getItem('anser.drafts')).not.toContain('"q-1"')
  })

  it('finds an answer by the group it was written in: the question may be gone from everywhere', async () => {
    const { directory, drafts, state } = scene2()
    drafts.begin({ id: 'q-9', group: there })
    drafts.answers.set('q-9', 'port 8443')
    drafts.keep('u-1')
    drafts.reset()
    drafts.restore('u-1')
    state.gone = true
    await directory.loadGroup('g-1').catch(() => {})
    expect([drafts.answers.size, drafts.messages.get('lost:g-1')?.text]).toEqual([0, 'port 8443'])
  })

  it('leaves the forms of other groups in the tab, which may be dropped while it is out of sight', async () => {
    const { directory, drafts, state } = scene2()
    const half = () => ({ at: 0, reviewed: false, answers: [{ picked: ['staging'], none: false, own_words: '' }] })
    for (const [id, place] of [['q-1', there], ['q-2', other]] as const) {
      drafts.begin({ id, group: place })
      drafts.forms.set(id, half())
    }
    drafts.keep('u-1', false)
    state.gone = true
    await directory.loadGroup('g-1').catch(() => {})
    drafts.reset()
    drafts.restore('u-1')
    expect([...drafts.forms.keys()]).toEqual(['q-2'])
  })

  it('takes the cards of its questions that ended while the answer was written, and leaves the answer', async () => {
    const { state, directory, drafts } = await opened()
    drafts.ended.set('q-7', question({ id: 'q-7', group: there })).set('q-8', question({ id: 'q-8', group: other }))
    drafts.begin({ id: 'q-7', group: there })
    drafts.answers.set('q-7', 'port 8080')
    state.gone = true
    await directory.loadGroup('g-1').catch(() => {})
    expect([[...drafts.ended.keys()], drafts.answers.size, drafts.messages.get('lost:g-1')?.text]).toEqual([['q-8'], 0, 'port 8080'])
  })

  it('has nothing to keep where only the published announcement stands in the field', async () => {
    const { state, routes, directory, drafts } = scene2()
    routes['GET /groups/g-1'] = () => (state.gone ? missing() : { ...group('g-1'), members: [], announcement: message({ group: there, text: 'Freeze' }), people: [], invited: null })
    await directory.loadGroup('g-1')
    Object.assign(drafts.message('announcement:g-1'), { text: 'Freeze', began: 'Freeze' })
    // Also when the page was loaded again meanwhile, and the group was never read.
    drafts.keep('u-1')
    drafts.reset()
    directory.reset()
    drafts.restore('u-1')
    expect(drafts.messages.size).toBe(1)
    state.gone = true
    await directory.loadGroup('g-1').catch(() => {})
    expect(drafts.messages.size).toBe(0)
  })

  it('stops its uploads and gives back what the hub held for them', async () => {
    const { state, routes, seen, directory } = scene2()
    const outbox = useOutbox()
    Object.assign(routes, {
      'GET /help': () => ({ film_zh: null, film_en: null, file_max_mb: 50, files_per_message: 10, file_ttl_hours: 24 }),
      'DELETE /files/f-1': () => undefined,
    })
    await outbox.attach('g:g-1', [new File(['x'], 'a.txt')])
    Object.assign(outbox.parcel('g:g-1').items[0]!, { id: 'f-1', held: true })
    // Chosen, and not in the box yet.
    const coming = outbox.attach('g:g-1', [new File(['x'], 'b.txt')])
    state.gone = true
    forgetGroup('g-1')
    expect(await coming).toBe(0)
    await settle()
    expect(outbox.parcels.size).toBe(0)
    expect(seen.calls).toContain('DELETE /files/f-1')
    expect(directory.lost.has('g-1')).toBe(true)
  })

  it('is asked for itself when something in it is not there, or it left the list: deleted, it stays', async () => {
    const { state, routes, chats, directory, seen } = await opened()
    setGroupHandler((gid) => void directory.loadGroup(gid).catch(() => {}))
    // Deleted: writing answers 404, reading does not.
    routes['POST /groups/g-1/messages'] = missing
    routes['GET /chats'] = () => ({ todo_count: 0, groups: [], directs: [], people: [] })
    routes['GET /groups/g-1'] = () => (state.gone ? missing() : { ...group('g-1', { deleted: true }), members: [], announcement: null, people: [], invited: null })
    seen.calls.length = 0
    await http.post('/groups/g-1/messages', {}).catch(() => {})
    await chats.load()
    await settle()
    expect([directory.groups.get('g-1')?.deleted, directory.lost.size]).toEqual([true, 0])
    state.gone = true
    await http.post('/groups/g-1/messages', {}).catch(() => {})
    await settle()
    expect([directory.groups.has('g-1'), directory.lost.has('g-1')]).toEqual([false, true])
    setGroupHandler(() => {})
  })

  it('is there again once somebody lets this user in, with what they had not sent', async () => {
    const { state, directory, drafts } = await opened()
    drafts.message('g:g-1').text = 'half a sentence'
    state.gone = true
    await directory.loadGroup('g-1').catch(() => {})
    state.gone = false
    drafts.message('g:g-1').text = 'new'
    await directory.loadGroup('g-1')
    expect([directory.groups.has('g-1'), directory.lost.has('g-1')]).toEqual([true, false])
    expect([...drafts.messages]).toEqual([['g:g-1', { text: 'new\n\nhalf a sentence', to: 'all', toName: '' }]])
  })

  it('is asked for again with every load of the list until the hub has said what became of it', async () => {
    const { state, routes, chats, directory, threads } = await opened()
    // Never opened here: only its messages are, in the history of an agent.
    directory.groups.delete('g-1')
    const run = routes['GET /groups/g-1']!
    routes['GET /groups/g-1'] = () => new Reply(503, { error: { code: 'UNAVAILABLE', message: 'x' } })
    state.gone = true
    await chats.load()
    await settle()
    expect(directory.lost.has('g-1')).toBe(false)
    routes['GET /groups/g-1'] = run
    await chats.load()
    await settle()
    expect([directory.lost.has('g-1'), JSON.stringify([...threads.threads])]).toEqual([true, expect.not.stringContaining('secret')])
  })

  it('is forgotten once more when it was in sight in between and could itself not be read', async () => {
    const { state, routes, chats, directory, threads, elsewhere } = await opened()
    state.gone = true
    await directory.loadGroup('g-1').catch(() => {})
    await settle()
    state.gone = false
    const run = routes['GET /groups/g-1']!
    routes['GET /groups/g-1'] = () => new Reply(503, { error: { code: 'UNAVAILABLE', message: 'x' } })
    await chats.load()
    await settle()
    expect(everything()).toContain('secret 1')
    routes['GET /groups/g-1'] = run
    state.gone = true
    await directory.loadGroup('g-1').catch(() => {})
    await settle()
    expect(everything()).not.toMatch(/ecret|g-1"/)
    expect(threads.threads.get('h:a-1')!.items.map(({ id }) => id)).toEqual([elsewhere.id])
  })
})

describe('what mixes groups, when others come into sight or go out of it', () => {
  /** Pages of two, newest first, of what the hub shows now. */
  const paged = (all: () => MessageOut[]): Route => (url) => {
    const before = url.searchParams.get('before')
    const from = all().reverse()
    const start = before ? from.findIndex(({ id }) => id === before) + 1 : 0
    return { items: from.slice(start, start + 2), next: from.length > start + 2 ? from[start + 1]!.id : null, later: null }
  }
  function mixed() {
    const made = scene()
    const all = [other, there, other, there, other, there, other].map((place, n) => message({ group: place, text: `${place.name} ${n}` }))
    made.state.gone = true
    made.routes['GET /agents/a-1/messages'] = paged(() => all.filter(({ group }) => !made.state.gone || group?.id !== 'g-1'))
    return { ...made, all, chats: useChats(), threads: useThreads() }
  }
  const ids = (key: 'h:a-1' | 'd:a-1') => useThreads().threads.get(key)!.items.map(({ id }) => id)

  it('has no hole where the messages of a group belong that is seen for the first time', async () => {
    const { state, all, chats, threads } = mixed()
    const news: string[] = []
    threads.onArrival((_, items) => news.push(...items.map(({ id }) => id)))
    await chats.load()
    await threads.refresh('h:a-1')
    await threads.older('h:a-1')
    const shown = all.filter(({ group }) => group?.id === 'g-2').map(({ id }) => id)
    expect(ids('h:a-1')).toEqual(shown)
    state.gone = false
    await chats.load()
    await settle()
    expect(ids('h:a-1')).toEqual(all.map(({ id }) => id))
    // Not said as new: it is older than what was there.
    expect(news).toEqual([])
  })

  it('drops an older page that was asked for before', async () => {
    const { state, routes, all, chats, threads } = mixed()
    await chats.load()
    await threads.refresh('h:a-1')
    const run = routes['GET /agents/a-1/messages']!
    let deliver = () => {}
    routes['GET /agents/a-1/messages'] = async (url, body) => {
      const answer = await run(url, body)
      routes['GET /agents/a-1/messages'] = run
      await new Promise<void>((resolve) => (deliver = resolve))
      return answer
    }
    const late = threads.older('h:a-1')
    await settle()
    state.gone = false
    await chats.load()
    await settle()
    deliver()
    await late
    while (threads.threads.get('h:a-1')!.next) await threads.older('h:a-1')
    expect(ids('h:a-1')).toEqual(all.map(({ id }) => id))
  })

  it('says no name any more that the hub does not say: a private chat, the page around a search hit, the hits', async () => {
    const { state, routes } = scene()
    const line = (n: number) => message({ group: null, kind: 'system', text: '', event: { type: 'join_expired', group: state.gone ? null : 'Secret', agent: null, old_name: null, lead: null, by: null, reason: null, limit: null, days: null, person: null, inviter: null, names: null, by_picture: null, person_picture: null }, id: `m-${n}`, created_at: '2026-01-01T00:00:00Z' })
    routes['GET /agents/a-1/direct'] = (url) => ({ items: [line(1)], next: null, later: url.searchParams.has('around') ? 'c' : null })
    routes['GET /agents/a-2/direct'] = routes['GET /agents/a-1/direct']!
    routes['GET /messages/search'] = () => ({ items: [line(1)], next: null, later: null })
    const threads = useThreads()
    const search = effectScope().run(() => usePaged<MessageOut>(() => http.get('/messages/search'), (one) => one.group?.id))!
    await Promise.all([threads.refresh('d:a-1'), threads.around('d:a-2', 'm-1'), search.reload()])
    const names = () => JSON.stringify([[...threads.threads], search.items.value]).split('Secret').length - 1
    expect(names()).toBe(3)
    state.gone = true
    forgetGroup('g-1')
    await settle()
    expect([names(), threads.threads.get('d:a-2')!.later]).toEqual([0, 'c'])
  })

  it('tries again with the next load when it could not be read', async () => {
    const { state, routes, all, chats, threads } = mixed()
    await chats.load()
    await threads.refresh('h:a-1')
    const run = routes['GET /agents/a-1/messages']!
    routes['GET /agents/a-1/messages'] = () => new Reply(503, { error: { code: 'UNAVAILABLE', message: 'x' } })
    state.gone = false
    await chats.load()
    await settle()
    routes['GET /agents/a-1/messages'] = run
    await threads.refresh('h:a-1')
    expect(ids('h:a-1')).toEqual(all.slice(-ids('h:a-1').length).map(({ id }) => id))
    expect(ids('h:a-1')).toHaveLength(4)
  })
})

function scene2() {
  const made = scene()
  return { ...made, directory: useDirectory(), drafts: useDrafts() }
}
