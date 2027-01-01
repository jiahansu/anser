/** People who write to each other in private, and the dialog after an update: the stores, the panes against a fake server, and
    the rules the mock keeps. */
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, type App, type Component } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { seed } from '../../mock/seed.ts'
import type { Refusal } from '../../mock/world.ts'
import type { Hint, MeOut, UserRef } from '../../src/api/types.ts'
import NewsDialog from '../../src/components/NewsDialog.vue'
import { i18n, LOCALES, setLocale, t } from '../../src/i18n/index.ts'
import { personNotices } from '../../src/lib/format.ts'
import { MOST } from '../../src/lib/people.ts'
import { dialogs } from '../../src/lib/dialogs.ts'
import { isLater, since, VERSIONS } from '../../src/lib/versions.ts'
import ChatListPane from '../../src/panes/ChatListPane.vue'
import PeopleListPane from '../../src/panes/PeopleListPane.vue'
import { useChats } from '../../src/stores/chats.ts'
import { useDirectory } from '../../src/stores/directory.ts'
import { useLive } from '../../src/stores/live.ts'
import { useSession } from '../../src/stores/session.ts'
import { useThreads } from '../../src/stores/threads.ts'
import { fakeFetch, group, message, person, Reply, todo, user, type Route } from './samples.ts'

/** Ionic draws the frame of a dialog, jsdom does not: what it says, and its cross. */
vi.mock('../../src/components/AppDialog.vue', async () => {
  const vue = await import('vue')
  return {
    default: vue.defineComponent({
      props: { open: Boolean, title: String, firm: Boolean },
      emits: ['update:open', 'closed'],
      setup: (props, { slots, emit }) => {
        vue.watch(() => props.open, (now, before) => before && !now && emit('closed'))
        return () => (props.open ? vue.h('section', { role: 'dialog' }, [vue.h('h2', props.title), slots.default?.(), vue.h('button', { onClick: () => emit('update:open', false) })]) : null)
      },
    }),
  }
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
const me: MeOut = { id: 'u-1', email: 'lin@example.com', display_name: 'lin', status: 'active', is_admin: false, created_at: '2026-01-01T00:00:00Z', last_login_at: null, ways: [], unconfirmed: false, withdrawable: false, picture: null, picture_from: null, picture_ways: [], news_seen: null, admins: null }
const [hsu, chen] = [person('u-3', 'hsu'), person('u-2', 'chen')]
const between = (other: UserRef, over = {}) => message({ group: null, audience: 'direct', sender: user(other.id, other.name), to: person('u-1', 'lin'), ...over })

let pinia: Pinia
const mounted: { app: App; root: HTMLElement }[] = []
beforeEach(async () => {
  pinia = createPinia()
  setActivePinia(pinia)
  localStorage.clear()
  await setLocale('zh-TW')
})
afterEach(() => {
  for (const { app, root } of mounted.splice(0)) {
    app.unmount()
    root.remove()
  }
})
async function mount(component: Component, path = '/'): Promise<HTMLElement> {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/p/:uid', component: { render: () => null } }, { path: '/:rest(.*)*', component: { render: () => null } }] })
  await router.push(path)
  const root = document.createElement('div')
  document.body.append(root)
  const app = createApp({ render: () => h(component) })
    .use(pinia)
    .use(router)
    .use(i18n)
  app.mount(root)
  mounted.push({ app, root })
  await settle()
  return root
}

describe('the versions', () => {
  it('stand newest first, each once, and are compared by their numbers', () => {
    expect(VERSIONS.slice(1).every(({ version }, n) => isLater(VERSIONS[n]!.version, version))).toBe(true)
    expect([isLater('1.10.0', '1.9.9'), isLater('1.9.9', '1.10.0'), isLater('1.3.0', '1.3.0'), isLater('2.0.0', '1.9.9')]).toEqual([true, false, false, true])
    expect(since(VERSIONS[0].version)).toEqual([])
    expect(since('1.1.2').at(-1)!.version).toBe('1.2.0')
  })
})

describe('the dialog after an update', () => {
  const [current, before] = VERSIONS
  async function shown(news_seen: string | null, mark: string | null = null, path = '/') {
    const asked = fakeFetch({ 'PUT /me/news': () => null })
    useSession().me = { ...me, news_seen }
    if (mark) localStorage.setItem('anser.news.u-1', mark)
    return { root: await mount(NewsDialog, path), asked }
  }
  const versions = (root: Element) => [...root.querySelectorAll('[role=dialog] h3')].map((heading) => /[\d.]+/.exec(text(heading))![0])

  it('says what the one version brought, and never again once it is closed', async () => {
    const { root, asked } = await shown(before!.version)
    expect(text(root.querySelector('h2'))).toBe('更新內容')
    expect(versions(root)).toEqual([current.version])
    expect([...root.querySelectorAll('li li')].map(text)).toEqual(current.notes.map((key) => t(key)))
    expect(asked.calls).toEqual([])
    root.querySelector('button')!.click()
    await settle()
    expect(asked.calls).toEqual(['PUT /me/news'])
    expect(localStorage.getItem('anser.news.u-1')).toBe(current.version)
    expect(root.querySelector('[role=dialog]')).toBeNull()
  })
  it('lists every version that was missed', async () => {
    const { root } = await shown('1.1.2')
    expect(versions(root)).toEqual(since('1.1.2').map(({ version }) => version))
  })
  it('does not open for a new account, which has seen everything', async () => {
    const { root, asked } = await shown(null)
    expect(root.querySelector('[role=dialog]')).toBeNull()
    expect(asked.calls).toEqual(['PUT /me/news'])
  })
  it('does not open again when only this browser still knows that it was closed', async () => {
    const { root, asked } = await shown('1.0.0', current.version)
    expect(root.querySelector('[role=dialog]')).toBeNull()
    expect(asked.calls).toEqual(['PUT /me/news'])
  })
  it('waits for the next load after a visit for a picture', async () => {
    const { root, asked } = await shown(before!.version, null, '/profile?picture=ready')
    expect([root.querySelector('[role=dialog]'), asked.calls]).toEqual([null, []])
  })
  it('waits until another dialog is closed', async () => {
    dialogs.value = [Symbol()]
    const { root } = await shown(before!.version)
    expect(root.querySelector('[role=dialog]')).toBeNull()
    dialogs.value = []
    await settle()
    expect(versions(root)).toEqual([current.version])
  })
  it('does not come after another dialog when it was closed in another tab meanwhile', async () => {
    dialogs.value = [Symbol()]
    const { root } = await shown(before!.version)
    useSession().me = { ...me, news_seen: current.version }
    dialogs.value = []
    await settle()
    expect(root.querySelector('[role=dialog]')).toBeNull()
  })
  it('closes when it was closed in another tab', async () => {
    const { root } = await shown(before!.version)
    useSession().me = { ...me, news_seen: current.version }
    await settle()
    expect(root.querySelector('[role=dialog]')).toBeNull()
  })
})

describe('the stores', () => {
  const chats = (over = {}) => ({ todo_count: 0, groups: [group('g-1', { last_message: message() })], directs: [], people: [{ person: hsu, disabled: false, last_message: between(hsu, { text: '午餐吃什麼？' }), unread: 2 }], ...over })

  it('put a person among the chats by time, and count what is unread', async () => {
    fakeFetch({ 'GET /chats': () => chats() })
    const store = useChats()
    await store.load()
    expect(store.entries.map(({ key, to, name, unread }) => [key, to, name, unread])).toEqual([
      ['p:u-3', '/p/u-3', 'hsu', 2],
      ['g:g-1', '/g/g-1', 'g-1', 0],
    ])
    store.clearUnread('p:u-3')
    expect(store.entries[0]!.unread).toBe(0)
  })
  it('tell two people of one name apart by their addresses', async () => {
    const other = { ...person('u-4', 'Hsu '), email: 'somebody@example.org' }
    const both = [hsu, other].map((one) => ({ person: one, disabled: false, last_message: between(one), unread: 0 }))
    fakeFetch({ 'GET /chats': () => chats({ people: [...both, { ...both[0]!, person: chen }] }) })
    await useChats().load()
    const shown = useChats().entries.map(({ key, address }) => [key, address])
    expect(Object.fromEntries(shown)).toEqual({ 'g:g-1': '', 'p:u-2': '', 'p:u-3': hsu.email, 'p:u-4': other.email })
    expect([...personNotices(both).values()].map(({ title }) => title)).toEqual(['hsu（hsu@example.com）', 'Hsu （somebody@example.org）'].map((agent) => t('notices.raise.message', { agent })))
  })
  it('tell of what the other one wrote, never of one’s own', () => {
    const row = (last_message = between(hsu, { text: '午餐吃什麼？' })) => ({ person: hsu, disabled: false, last_message, unread: 0 })
    expect([...personNotices([row()]).values()]).toEqual([{ title: t('notices.raise.message', { agent: 'hsu' }), body: '午餐吃什麼？', to: '/p/u-3' }])
    expect(personNotices([row(between(hsu, { mine: true }))]).size).toBe(0)
  })
  it('read only the chat that a hint is about', async () => {
    const page = () => ({ items: [], next: null, later: null })
    const seen = fakeFetch({
      'GET /me': () => ({ ...me, news_seen: '1.0.0' }),
      'GET /chats': () => chats(),
      'GET /todo': () => todo(),
      'GET /groups/g-1/messages': page,
      'GET /people/u-2/direct': page,
      'GET /people/u-3/direct': page,
      'GET /people/u-3': () => ({ person: hsu, disabled: false, read_up_to: null }),
      'GET /people': () => ({ items: [hsu], next: null }),
    })
    const live = useLive()
    await useSession().load()
    await settle()
    for (const key of ['g:g-1', 'p:u-2', 'p:u-3'] as const) await useThreads().refresh(key)
    await useDirectory().loadPerson('u-3')
    const after = async (hint: Hint) => {
      seen.calls.length = 0
      live.handle(hint)
      await settle()
      return seen.calls.map((call) => call.replace('GET ', '').replace(/\?.*/, '')).sort()
    }
    expect(await after({ type: 'message', person_id: 'u-3' })).toEqual(['/chats', '/people/u-3/direct'])
    expect(await after({ type: 'message', group_id: 'g-1' })).toEqual(['/chats', '/groups/g-1/messages'])
    // Read by them: the chat is there. Somebody else who has nothing to do with this page: nothing.
    expect(await after({ type: 'person', person_id: 'u-3' })).toEqual(['/chats', '/people/u-3'])
    expect(await after({ type: 'person', person_id: 'u-9' })).toEqual([])
    await useDirectory().loadPeople()
    expect(await after({ type: 'person', person_id: 'u-9' })).toEqual(['/people'])
  })
  it('read a group again when its details say something else about who can be written to, not for a read mark', async () => {
    const row = (one: UserRef, writable: boolean) => ({ ...one, is_owner: false, writable, since: '2026-01-01T00:00:00Z' })
    let disabled = false
    const seen = fakeFetch({
      'GET /me': () => me,
      'GET /todo': () => todo(),
      'GET /chats': () => chats({ people: [{ person: hsu, disabled, last_message: between(hsu), unread: 0 }] }),
      'GET /groups/g-1': () => ({ ...group('g-1'), owner: person('u-9', 'dora'), owner_writable: false, members: [], people: [row(hsu, !disabled), row(chen, false)] }),
      'GET /groups/g-2': () => ({ ...group('g-2'), owner: null, owner_writable: false, members: [], people: null }),
    })
    await useSession().load()
    await useChats().load()
    for (const id of ['g-1', 'g-2']) await useDirectory().loadGroup(id)
    const after = async (person_id: string) => {
      seen.calls.length = 0
      useLive().handle({ type: 'person', person_id })
      await settle()
      return seen.calls.map((call) => call.replace('GET ', ''))
    }
    expect(await after('u-3')).toEqual(['/chats'])
    for (const id of ['u-2', 'u-9']) expect(await after(id)).toEqual(['/groups/g-1'])
    disabled = true
    expect(await after('u-3')).toEqual(['/chats', '/groups/g-1'])
    expect(await after('u-3')).toEqual(['/chats'])
  })
  it('read a person again whom the hub did not give the first time', async () => {
    let there = false
    fakeFetch({ 'GET /me': () => me, 'GET /todo': () => todo(), 'GET /chats': () => chats({ people: [] }), 'GET /people/u-3': () => (there ? { person: hsu, disabled: false, read_up_to: null } : new Reply(404, { error: { code: 'USER_NOT_FOUND', message: '' } })) })
    await useSession().load()
    const directory = useDirectory()
    await directory.loadPerson('u-3').catch(() => {})
    expect([directory.persons.size, directory.failures.size]).toEqual([0, 1])
    there = true
    useLive().handle({ type: 'person', person_id: 'u-3' })
    await settle()
    expect([directory.persons.size, directory.failures.size]).toEqual([1, 0])
  })
})

describe('the list of people', () => {
  const names = (root: Element) => [...root.querySelectorAll('li strong')].map(text)
  async function type(root: Element, value: string) {
    const field = root.querySelector('input')!
    field.value = value
    field.dispatchEvent(new Event('input'))
    await settle()
  }

  it('finds by name and by address, and leads into the chat', async () => {
    fakeFetch({ 'GET /people': () => ({ items: [hsu, chen], next: null }) })
    const root = await mount(PeopleListPane)
    expect(names(root)).toEqual(['chen', 'hsu'])
    expect(text(root.querySelector('[role=status]'))).toBe('2 位使用者')
    const link = root.querySelector('li a')!
    expect([link.getAttribute('href'), link.getAttribute('aria-label'), text(link)]).toEqual(['/p/u-2', '私訊 chen', '私訊'])
    await type(root, 'HSU@')
    expect(names(root)).toEqual(['hsu'])
    await type(root, 'nobody')
    expect(text(root.querySelector('ul + p'))).toBe('找不到符合的使用者。')
  })
  it('asks the hub for more only where the list is not everybody', async () => {
    const many = Array.from({ length: MOST }, (_, n) => person(`u-${n + 10}`, `person ${n}`))
    const asked: string[] = []
    fakeFetch({ 'GET /people': (url: URL) => (asked.push(url.searchParams.get('q') ?? ''), { items: url.searchParams.get('q') ? [hsu] : many, next: null }) } as Record<string, Route>)
    const root = await mount(PeopleListPane)
    expect(text(root.querySelector('[role=status]'))).toBe(`先列出 ${MOST} 位，其他人用搜尋找`)
    await type(root, 'hsu')
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect([names(root), asked]).toEqual([['hsu'], ['', 'hsu']])
  })
  it('never says that nobody was found while it does not know', async () => {
    const many = Array.from({ length: MOST }, (_, n) => person(`u-${n + 10}`, `person ${n}`))
    let answers: Route = () => new Reply(500, { error: { code: 'INTERNAL', message: '' } })
    fakeFetch({ 'GET /people': (url: URL, body) => (url.searchParams.get('q') ? answers(url, body) : { items: many, next: null }) })
    const root = await mount(PeopleListPane)
    const status = () => text(root.querySelector('[role=status]'))
    await type(root, 'hsu')
    expect([status(), root.querySelector('ul + p'), root.querySelector('ul + div')]).toEqual([t('common.loading'), null, null])
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect([status(), root.querySelector('ul + p')]).toEqual(['', null])
    answers = () => ({ items: many.map((one) => ({ ...one, name: `hsu ${one.id}` })), next: null })
    root.querySelector<HTMLElement>('ul + div button')!.click()
    await settle()
    expect([status(), names(root).length, root.querySelector('ul + div')]).toEqual([`先列出 ${MOST} 位，其他人用搜尋找`, MOST, null])
  })
  it('stands in the search of the chats too, each once', async () => {
    fakeFetch({
      'GET /chats': () => ({ todo_count: 0, groups: [], directs: [], people: [{ person: hsu, disabled: false, last_message: between(hsu), unread: 0 }] }),
      'GET /agents': () => ({ items: [], next: null }),
      'GET /people': () => ({ items: [hsu, chen], next: null }),
    })
    useSession().me = me
    await useChats().load()
    const root = await mount(ChatListPane)
    for (const [typed, found] of [['', ['/p/u-3']], ['hsu', ['/p/u-3']], ['example.com', ['/p/u-2', '/p/u-3']]] as const) {
      await type(root, typed)
      expect([...root.querySelectorAll('li a[href^="/p/"]')].map((link) => link.getAttribute('href'))).toEqual(found)
    }
  })
  it.each(LOCALES)('says who sees a private chat, in %s', async (language) => {
    await setLocale(language)
    expect(t('person.seen')).toMatch({ 'zh-TW': /你們兩人和能登入主機或拿到備份的人/, 'zh-CN': /你们两人和能登录主机或拿到备份的人/, en: /you two and people who can sign in to the server or have a backup/ }[language])
  })
})

describe('two people in the mock', () => {
  const refusal = (run: () => unknown) => {
    try {
      run()
      return null
    } catch (error) {
      return (error as Refusal).code
    }
  }
  const scene = () => {
    const world = seed()
    const [lin, chen, wang] = ['lin', 'chen', 'wang'].map((name) => world.userByEmail(`${name}@example.com`)!)
    const hints: [string, Hint][] = []
    for (const { id, display_name } of [lin!, chen!]) world.streams.add({ user: id, send: (hint) => hints.push([display_name, hint]), end: () => {} })
    return { world, lin: lin!, chen: chen!, wang: wang!, hints }
  }

  it('see what they write, nobody else does, and only they hear of it', () => {
    const { world, lin, chen, hints } = scene()
    const { id } = world.sendToPerson(lin.id, chen.id, '午餐吃什麼？')
    expect(hints).toEqual([['lin', { type: 'message', id, person_id: chen.id }], ['chen', { type: 'message', id, person_id: lin.id }]])
    expect(world.chats(chen.id).people).toMatchObject([{ person: { name: 'lin' }, disabled: false, unread: 1, last_message: { text: '午餐吃什麼？', mine: false, receipt: null, group: null } }])
    world.readPerson(chen.id, lin.id, id)
    expect(world.personDetail(lin.id, chen.id).read_up_to).toBe(id)
    expect(hints.at(-1)).toEqual(['lin', { type: 'person', person_id: chen.id }])
    const third = world.addUser('hsu@example.com', 'hsu', 'active')
    expect([world.seesMessage(world.messages.at(-1)!, third.id), world.chats(third.id).people]).toEqual([false, []])
  })
  it('have both signed in once, and may not be oneself', () => {
    const { world, lin, chen, wang } = scene()
    expect(world.findPeople(lin.id, '', true).map(({ name }) => name)).toEqual(['chen'])
    for (const id of [lin.id, wang.id, 'u-none']) expect(refusal(() => world.sendToPerson(lin.id, id, 'hello'))).toBe('USER_NOT_FOUND')
    world.sendToPerson(lin.id, chen.id, 'hello')
    world.decideUser(lin.id, chen.id, 'disable')
    expect(refusal(() => world.sendToPerson(lin.id, chen.id, 'hello'))).toBe('PERSON_DISABLED')
    expect(world.personDetail(lin.id, chen.id).disabled).toBe(true)
  })
  it('see the news once, and never an older version again', () => {
    const { world, lin, hints } = scene()
    world.setNewsSeen(lin.email, '1.0.0')
    world.seeNews(lin.id, '1.2.0')
    world.seeNews(lin.id, '1.1.0')
    expect([world.meOut(lin).news_seen, hints]).toEqual(['1.2.0', [['lin', { type: 'me' }]]])
  })
})
