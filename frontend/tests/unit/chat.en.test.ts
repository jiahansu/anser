/**
 * Conversations in English (doc/architecture.md section 15): the chat list, a group and its info pane, the composer, a
 * message, a file card and the agent list, drawn from the English catalogue. What `lib/format.ts`, the badges and the
 * dialogs word themselves is not read here: their own tests do that.
 */
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type Component } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { GroupDetail, MemberOut, MeOut } from '../../src/api/types.ts'
import FileCard from '../../src/components/FileCard.vue'
import MessageBubble from '../../src/components/MessageBubble.vue'
import MessageComposer from '../../src/components/MessageComposer.vue'
import MessageList from '../../src/components/MessageList.vue'
import { i18n, LOCALES, setLocale, t, type MessageKey } from '../../src/i18n/index.ts'
import { dateTime, fileNote, fileSize } from '../../src/lib/format.ts'
import AgentListPane from '../../src/panes/AgentListPane.vue'
import ChatListPane from '../../src/panes/ChatListPane.vue'
import GroupInfoPane from '../../src/panes/GroupInfoPane.vue'
import { useChats } from '../../src/stores/chats.ts'
import { useDirectory } from '../../src/stores/directory.ts'
import { useDrafts } from '../../src/stores/drafts.ts'
import { useSession } from '../../src/stores/session.ts'
import { useThreads } from '../../src/stores/threads.ts'
import { agent, fakeFetch, file, formQuestion, group, message, person, question, Reply, user } from './samples.ts'

const ME: MeOut = { id: 'u-1', email: 'lin@example.com', display_name: 'lin', status: 'active', is_admin: true, created_at: '2026-01-01T00:00:00Z', last_login_at: null, ways: [], unconfirmed: false, withdrawable: false, picture: null, picture_from: null, picture_ways: [], news_seen: null, admins: null }
const member = (id: string, over: Partial<MemberOut> = {}): MemberOut => ({ ...agent(id), is_lead: false, brought_in: false, joined_at: '2026-01-01T00:00:00Z', ...over })
const detail = (members: MemberOut[], over: Partial<GroupDetail> = {}): GroupDetail => ({ ...group('g-1', { name: 'Release', member_count: members.length, online_count: members.length }), members, owner_writable: false, announcement: null, people: [{ ...person('u-1', 'lin'), is_owner: true, writable: false, since: '2026-01-01T00:00:00Z' }], guests: null, invited: [], ...over })

let pinia: Pinia
const shown: (() => void)[] = []
beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  useSession().me = ME
})
afterEach(() => {
  for (const close of shown.splice(0)) close()
})

/** A component on the page, with the stores, a router that goes nowhere, and the catalogues. */
function show(component: Component, props: Record<string, unknown> = {}): HTMLElement {
  const root = document.createElement('div')
  document.body.append(root)
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:rest(.*)*', component: { render: () => null } }] })
  const app = createApp(component, props).use(pinia).use(router).use(i18n)
  app.mount(root)
  shown.push(() => {
    app.unmount()
    root.remove()
  })
  return root
}
const words = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
const all = (root: Element, selector: string) => [...root.querySelectorAll(selector)].map(words)
/** The names of buttons that show an icon alone, or a word. */
const names = (root: Element, selector: string) => [...root.querySelectorAll(selector)].map((el) => el.getAttribute('aria-label') ?? words(el))
/** The words of a label itself, without the field it holds. */
const own = (el: Element | null) => [...(el?.childNodes ?? [])].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join(' ').replace(/\s+/g, ' ').trim()
/** Requests that were answered have reached the page. */
const settled = () => new Promise((resolve) => setTimeout(resolve))

describe('a message in English', () => {
  beforeEach(() => setLocale('en'))
  /** The marks beside the sender's name that this component words itself. */
  const marks = (root: Element) => all(root, 'header .sub').filter((text) => !/agent$/.test(text))

  it('says who a message to one agent is for, and never in a private chat', () => {
    const one = { audience: 'direct' as const, to: { id: 'a-9', name: 'codex-test', brand: 'codex' as const, look: null } }
    expect(marks(show(MessageBubble, { message: message(one), context: 'group' }))).toEqual(['Only to codex-test'])
    expect(marks(show(MessageBubble, { message: message({ ...one, to: person('u-1', 'lin') }), context: 'group' }))).toEqual(['Only to you'])
    expect(marks(show(MessageBubble, { message: message(one), context: 'direct' }))).toEqual([])
    expect(marks(show(MessageBubble, { message: message(), context: 'group' }))).toEqual([])
  })

  it('names a progress report, a question by whom it asks and the question an answer belongs to; a file says itself what it is', () => {
    const lead = { id: 'a-2', name: 'claude-lead', brand: 'claude-code' as const, look: null }
    expect(marks(show(MessageBubble, { message: message({ kind: 'progress', to: lead }), context: 'group' }))).toEqual(['Progress report to the lead'])
    expect(marks(show(MessageBubble, { message: message({ kind: 'progress' }), context: 'group' }))).toEqual(['Progress report'])
    // From the lead to a person.
    expect(marks(show(MessageBubble, { message: message({ kind: 'progress', to: person('u-1', 'lin') }), context: 'direct' }))).toEqual(['Progress report'])
    const asks = (to: MessageOutTo) => marks(show(MessageBubble, { message: message({ kind: 'question', to, question: question() }), context: 'group' }))
    expect([asks(null), asks(person('u-1', 'lin')), asks(person('u-3', 'wang'))]).toEqual([['Asks its user'], ['Asks you'], ['Asks wang']])
    expect(marks(show(MessageBubble, { message: message({ kind: 'file', file: file() }), context: 'group' }))).toEqual([])
    const answer = show(MessageBubble, { message: message({ kind: 'answer', question: question({ text: 'Which\n one?' }), text: 'The first.' }), context: 'group' })
    expect([words(answer.querySelector('.quote')), words(answer.querySelector('.text'))]).toEqual(['Answer to: Which one?', 'The first.'])
  })

  it('draws the answers to a form from the question, never from the codes of its text', () => {
    const form = [formQuestion({ question: 'May I?', template: 'agree_disagree', options: ['agree', 'disagree'] }), formQuestion({ question: 'Which port?', optional: true })]
    const answers = [{ picked: ['disagree'], own_words: 'not yet' }, { picked: [], own_words: null }]
    const shown = (count: number) => show(MessageBubble, { message: message({ kind: 'answer', mine: true, text: '1. May I?\ndisagree', question: question({ text: 'Before I go', form: form.slice(0, count), answers: answers.slice(0, count) }) }), context: 'direct' })
    const several = shown(2)
    expect([words(several.querySelector('.quote')), all(several, '.pair'), several.querySelector('.text')]).toEqual(['Answer to: Before I go', ['1. May I?Disagree not yet', '2. Which port?Skipped'], null])
    // One short answer needs no wide bubble.
    expect([several, shown(1)].map((root) => root.querySelector('.bubble')!.classList.contains('wide'))).toEqual([true, false])
  })

  it('says where a message of an agent’s history was written', () => {
    const place = (over: Parameters<typeof message>[0]) => words(show(MessageBubble, { message: message(over), context: 'history' }).querySelector('footer .grow'))
    expect([place({ group: { id: 'g-1', name: 'Release' } }), place({ group: null })]).toEqual(['In “Release”', 'Private chat'])
  })

  it('follows a change of language without being drawn anew', async () => {
    const root = show(MessageBubble, { message: message({ audience: 'direct', to: { id: 'a-9', name: 'codex-test', brand: 'codex', look: null } }), context: 'group' })
    const mark = root.querySelector('.only-to')!
    expect(words(mark)).toBe('Only to codex-test')
    await setLocale('zh-TW')
    await nextTick()
    expect([words(mark), mark.isConnected]).toEqual(['只傳給 codex-test', true])
  })
})
type MessageOutTo = ReturnType<typeof message>['to']

describe('the composer in English', () => {
  beforeEach(() => setLocale('en'))
  const members = [member('a-1', { name: 'claude-docs' }), member('a-2', { name: 'codex-test' })]
  const box = (root: Element) => root.querySelector('textarea')!
  const options = (root: Element) => all(root, 'option')

  it('names the form, both fields and the whole group with its number of agents', () => {
    const root = show(MessageComposer, { threadKey: 'g:g-1', group: detail(members) })
    expect([root.querySelector('form')!.getAttribute('aria-label'), own(root.querySelector('.to')), words(root.querySelector('.text .sr-only'))]).toEqual(['Send a message', 'To', 'Message'])
    expect(options(root)[0]).toBe('Whole group (2 agents)')
    expect(options(show(MessageComposer, { threadKey: 'g:g-2', group: detail(members.slice(0, 1)) }))[0]).toBe('Whole group (1 agent)')
    expect(options(show(MessageComposer, { threadKey: 'g:g-3', group: detail([]) }))[0]).toBe('Whole group (0 agents)')
    expect([box(root).placeholder, root.querySelector('.send')!.getAttribute('aria-label')]).toEqual(['To the whole group', 'Broadcast'])
  })

  it('says that a message to one agent is no secret, and sends instead of broadcasting', async () => {
    const root = show(MessageComposer, { threadKey: 'g:g-1', group: detail(members) })
    expect(options(root).slice(1).map((text) => text.slice(0, 19))).toEqual(['Only to claude-docs', 'Only to codex-test'])
    Object.assign(useDrafts().message('g:g-1'), { to: 'a-2', toName: 'codex-test' })
    await nextTick()
    const hint = root.querySelector('.hint')!
    expect(words(hint)).toBe('Only codex-test receives this, but everyone who can see this group can read it. Use a private chat for what others should not see.')
    expect([box(root).placeholder, box(root).getAttribute('aria-describedby') === hint.id, root.querySelector('.send')!.getAttribute('aria-label')]).toEqual(['Only to codex-test', true, 'Send'])
  })

  it('keeps the name of an agent that left, and says that somebody else must be chosen', async () => {
    Object.assign(useDrafts().message('g:g-1'), { to: 'a-7', toName: 'claude-gone' })
    const root = show(MessageComposer, { threadKey: 'g:g-1', group: detail(members) })
    await nextTick()
    expect([options(root).at(-1), words(root.querySelector('[role=alert]'))]).toEqual(['Only to claude-gone (left)', 'claude-gone is no longer in this group. Choose a new recipient.'])
  })

  it('writes to the agent of a private chat by its name', () => {
    const root = show(MessageComposer, { threadKey: 'd:a-1', agent: { id: 'a-1', name: 'Helper' }, note: t('direct.ended', { name: 'Helper' }) })
    expect([box(root).placeholder, root.querySelector('.send')!.getAttribute('aria-label'), root.querySelector('select')]).toEqual(['Message Helper', 'Send', null])
    expect(words(root.querySelector('.hint'))).toBe('Helper is no longer in any group. If its session has ended or it was removed, nobody will read messages sent here.')
  })
})

describe('a file card in English', () => {
  beforeEach(() => setLocale('en'))
  const soon = () => new Date(Date.now() + 3 * 86_400_000).toISOString()

  it('names the file, its download and its deletion, which are icons', () => {
    const root = show(FileCard, { file: file({ name: 'plan.pdf', expires_at: soon(), can_delete: true }) })
    expect(root.querySelector('.file')!.getAttribute('aria-label')).toBe('File plan.pdf')
    expect([all(root, '.btn'), names(root, 'a.btn'), names(root, 'button.danger')]).toEqual([['', ''], ['Download plan.pdf'], ['Delete plan.pdf']])
  })

  it('sets size, state and time in the order of the language, the times as elements of their own', async () => {
    const deleted = file({ state: 'deleted', deleted_at: '2026-03-01T08:05:00+08:00', deleted_by: person('u-2', 'chen') })
    const until = soon()
    const [ready, gone] = [show(FileCard, { file: file({ expires_at: until }) }), show(FileCard, { file: deleted })]
    const facts = (root: Element) => root.querySelector('.about .sub')!
    const times = (root: Element) => [...facts(root).querySelectorAll('time')].map((time) => [time.getAttribute('datetime'), words(time)])
    // Size, note and date are worded by lib/format.ts; what joins them, and in which order, is this card's.
    const parts = () => [fileSize(deleted.size), fileNote(deleted, new Date()), dateTime(deleted.deleted_at!)]
    expect(words(facts(ready))).toMatch(/^1\.5 KB, \S/)
    expect(times(ready).map(([at]) => at)).toEqual([until])
    expect(words(facts(gone))).toBe(parts().join(', '))
    expect(times(gone)).toEqual([['2026-03-01T08:05:00+08:00', parts()[2]]])
    await setLocale('zh-TW')
    await nextTick()
    expect(words(facts(ready))).toMatch(/^1\.5 KB，\S/)
    expect(words(facts(gone))).toBe(parts().join('，'))
  })
})

describe('the chat list in English', () => {
  beforeEach(() => setLocale('en'))
  function listOf(unread: number, count: number): HTMLElement {
    const chats = useChats()
    chats.chats = {
      todo_count: count,
      groups: [group('g-1111aaaa', { name: 'Release', unread, paused: true, last_message: message({ text: 'Done.', sender: user('u-2', 'chen') }) }), group('g-2222bbbb', { name: 'Release' })],
      directs: [], people: [],
    }
    return show(ChatListPane)
  }
  /** What a badge shows, and what it says. */
  const badge = (el: Element | null | undefined) => [words(el?.querySelector('[aria-hidden=true]')), words(el?.querySelector('.sr-only'))]

  it('names itself, the search and the way to a new group', () => {
    const root = listOf(0, 0)
    expect(root.querySelector('section')!.getAttribute('aria-label')).toBe('Chat list')
    const search = root.querySelector('input')!
    expect([search.placeholder, words(search.closest('label')!.querySelector('.sr-only')), root.querySelector('.title button')!.getAttribute('aria-label')]).toEqual(['Search names or messages', 'Search names or messages', 'Create a group'])
    expect(words(root.querySelector('a[href="/todo"] strong'))).toBe('To-do')
  })

  it('shows a count as a number and says it as a phrase, one message or several', () => {
    const entry = (root: Element) => root.querySelector('a[href="/g/g-1111aaaa"]')!
    expect(badge(entry(listOf(1, 1)).querySelector('.badge'))).toEqual(['1', '1 unread message'])
    const root = listOf(5, 3)
    expect(badge(entry(root).querySelector('.badge'))).toEqual(['5', '5 unread messages'])
    expect(badge(root.querySelector('a[href="/todo"] .badge'))).toEqual(['3', '3 items to do'])
    expect(badge(listOf(0, 1).querySelector('a[href="/todo"] .badge'))).toEqual(['1', '1 item to do'])
  })

  it('marks a paused group in front of its last line, and tells two groups of one name apart', () => {
    const root = listOf(0, 0)
    const entry = root.querySelector('a[href="/g/g-1111aaaa"]')!
    expect(words(entry.querySelector('.line.small .grow'))).toMatch(/^Paused\. \S/)
    expect(badge(entry.querySelector('.twin'))).toEqual(['…aaaa', 'group ID ending in aaaa'])
  })

  it('offers a search of the messages for what was typed', async () => {
    const root = listOf(0, 0)
    const search = root.querySelector('input')!
    search.value = ' refunds '
    search.dispatchEvent(new Event('input'))
    await nextTick()
    expect(words(root.querySelector('button.entry'))).toBe('Search messages for “refunds”')
  })

  it('says so when there is no group yet, and when the list could not be read', async () => {
    const chats = useChats()
    chats.chats = { todo_count: 0, groups: [], directs: [], people: [] }
    const root = show(ChatListPane)
    expect(words(root.querySelector('.empty'))).toBe('No groups yet. To create one, choose the “+” icon at the top right.')
    chats.chats = null
    chats.error = 'The server did not answer.'
    await nextTick()
    expect([words(root.querySelector('[role=alert]')), ...names(root, '.failed button')]).toEqual(['Could not load the chat list: The server did not answer.', 'Try again'])
  })
})

describe('the info pane of a group in English', () => {
  beforeEach(() => setLocale('en'))
  function pane(members: MemberOut[], over: Partial<GroupDetail> = {}): HTMLElement {
    useDirectory().groups.set('g-1', detail(members, over))
    return show(GroupInfoPane, { gid: 'g-1' })
  }
  const mine = member('a-1', { name: 'claude-docs', brand: 'claude-code', owner: person('u-1', 'lin') })
  const theirs = member('a-2', { name: 'codex-test', owner: person('u-2', 'chen'), presence: 'offline' })
  const helper = member('a-3', { name: 'Helper', brand: 'hermes', kind: 'standing', public: true, owner: person('u-9', 'wang') })

  it('counts the agents: none, one, several', () => {
    const heading = (members: MemberOut[]) => words(pane(members).querySelector('.bring h3'))
    expect([heading([]), heading([mine]), heading([mine, theirs])]).toEqual(['0 agents', '1 agent', '2 agents'])
  })

  it('names the pane, the ways out of it, and what stands under a member', () => {
    const root = pane([mine, theirs, helper])
    expect([root.querySelector('aside')!.getAttribute('aria-label'), words(root.querySelector('.pane-head h2'))]).toEqual(['Group details, people and agents', 'Group details'])
    // Who waits for messages comes first.
    expect(all(root, '.members .line')).toEqual(['Claude Code, lin (you)', 'Hermes, wang', 'Codex, chen'])
    expect(root.querySelector('.members .who')!.getAttribute('title')).toBe('See all of claude-docs’s messages')
    expect(all(root, '.facts .tiny')[0]).toBe('Group ID, never changes')
  })

  it('gives every button a name that holds the word it shows', () => {
    const root = pane([mine, theirs, helper])
    const named = [...root.querySelectorAll('button[aria-label]')].map((button) => [words(button), button.getAttribute('aria-label')!]).filter(([seen]) => seen)
    expect(named).toEqual([
      ['Release', 'Rename Release'],
      ['Message in the group', 'Message in the group: claude-docs'],
      ['Kick', 'Kick claude-docs'],
      ['Message in the group', 'Message in the group: Helper'],
      ['Take out', 'Take out Helper'],
      ['Kick', 'Kick codex-test'],
    ])
    expect([names(root, '.members a.btn'), all(root, '.members a.btn')]).toEqual([['Chat privately with claude-docs', 'Chat privately with Helper'], ['Chat', 'Chat']])
    // An icon alone says it by its name, and to the eye by its tooltip.
    const icons = [...root.querySelectorAll('.icon-only')].map((button) => [words(button), button.getAttribute('aria-label'), button.getAttribute('title')])
    expect(icons.filter(([seen, name, tip]) => seen || !name || name !== tip)).toEqual([])
    expect([...root.querySelectorAll('.facts .dress, .facts .icon-only')].map((button) => button.getAttribute('aria-label'))).toEqual(['Change icon', 'Copy group ID'])
    expect(names(root, '.members .icon-only')).toEqual(['More actions for claude-docs', 'More actions for Helper', 'More actions for codex-test'])
    expect(names(root, '.bring .icon-only')).toEqual(['Add an existing agent', 'Connect a new agent'])
  })

  it('names the owner of a deleted group, a person, and none where there is none', async () => {
    const owner = (root: Element) => all(root, '.facts > div').filter((text) => text.startsWith('Owner'))
    expect(owner(pane([mine], { deleted: true }))).toEqual(['Ownerlin (you) lin@example.com'])
    expect(owner(pane([mine], { deleted: true, owner: person('u-2', 'chen') }))).toEqual(['Ownerchen chen@example.com'])
    expect(owner(pane([], { deleted: true, owner: null }))).toEqual([])
  })

  it('explains the lead, the pause and the deletion', async () => {
    const root = pane([mine, theirs], { lead: { id: 'a-2', name: 'codex-test', brand: 'codex', look: null }, lead_offline: true })
    expect(own(root.querySelector('.lead label'))).toBe('Lead: coordinates for the owner; other agents report to it')
    expect([words(root.querySelector('.lead option')), words(root.querySelector('.lead .note'))]).toEqual([
      'No lead',
      'The lead, codex-test, is offline. If it stays offline too long, it stops being the lead automatically. You can choose another one now.',
    ])
    expect(names(root, '.foot .btn')).toEqual(['Pause group', 'Delete group'])
    expect([words(root.querySelector('#pause-hint')), words(root.querySelector('#delete-hint'))]).toEqual([
      'While the group is paused, agents cannot message each other; you can still write. The group is paused automatically when agents exchange too many messages within an hour and no user interacts with them.',
      'The group still has agents. It can be deleted once they are gone.',
    ])
    useDirectory().groups.set('g-1', detail([], { paused: true }))
    await nextTick()
    expect(names(root, '.foot .btn')).toEqual(['Confirm and resume', 'Delete group'])
    expect([words(root.querySelector('#pause-hint')), words(root.querySelector('#delete-hint'))]).toEqual(['The group is paused. Agents can message each other again once you confirm.', 'After deletion agents can no longer join; the messages are kept.'])
    expect(words(root.querySelector('.members .muted'))).toBe('No agents yet.')
  })

  it('says of a deleted group that it can only be read', () => {
    expect(words(pane([], { deleted: true }).querySelector('.gone'))).toBe('This group has been deleted and is read-only. Agents can no longer join it or send messages.')
  })
})

describe('the list of messages in English', () => {
  beforeEach(async () => {
    await setLocale('en')
    // jsdom lays nothing out: nothing to observe, nowhere to scroll.
    const Observer = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', Observer)
    vi.stubGlobal('IntersectionObserver', Observer)
    Element.prototype.scrollIntoView = () => {}
  })
  afterEach(() => vi.unstubAllGlobals())

  it('names its region after the conversation, and says when there is nothing yet', async () => {
    fakeFetch({ 'GET /groups/g-1/messages': () => ({ items: [], next: null, later: null }) })
    const root = show(MessageList, { threadKey: 'g:g-1', name: 'Release', context: 'group' })
    expect(all(root, '.chip')).toEqual(['Loading…'])
    await settled()
    expect([root.querySelector('[role=region]')!.getAttribute('aria-label'), root.querySelector('[role=log]')!.getAttribute('aria-label')]).toEqual(['Release: content', 'Messages'])
    expect(all(root, '.chip')).toEqual(['No messages yet'])
  })

  it('offers both ways on from a window around a search hit, and says when the hit is not in this conversation', async () => {
    const items = [message(), message()]
    Object.assign(useThreads().thread('g:g-2'), { loaded: true, items, next: 'older', later: 'newer' })
    const root = show(MessageList, { threadKey: 'g:g-2', name: 'Release', context: 'group', target: items[0]!.id })
    await settled()
    expect(all(root, '.older .btn')).toEqual(['Load earlier messages', 'Load newer messages', 'Jump to the latest message'])
    expect(all(root, '.older .chip')).toEqual(['These are earlier messages; newer ones follow.'])

    fakeFetch({ 'GET /groups/g-3/messages': (url) => (url.searchParams.has('around') ? new Reply(404, { error: { code: 'NOT_FOUND', message: '' } }) : { items: [], next: null, later: null }) })
    const lost = show(MessageList, { threadKey: 'g:g-3', name: 'Release', context: 'group', target: 'm-nowhere' })
    await nextTick()
    expect(all(lost, '[role=status]')).toContain('Looking for this message…')
    await settled()
    expect(all(lost, '[role=status]')).toEqual(['This message cannot be found: it is not in this chat.'])
  })

  it('counts what arrived while an older message was being read', async () => {
    const items = [message(), message()]
    Object.assign(useThreads().thread('g:g-4'), { loaded: true, items })
    fakeFetch({ 'GET /groups/g-4/messages': () => ({ items: [...items].reverse(), next: null, later: null }) })
    const root = show(MessageList, { threadKey: 'g:g-4', name: 'Release', context: 'group' })
    await settled()
    const jump = () => [words(root.querySelector('.jump')), ...names(root, '.jump')]
    // Scrolled up, away from the end.
    const scroller = root.querySelector<HTMLElement>('.scroller')!
    Object.defineProperties(scroller, { scrollHeight: { value: 2000 }, clientHeight: { value: 400 } })
    scroller.scrollTop = 900
    scroller.dispatchEvent(new Event('scroll'))
    scroller.scrollTop = 100
    scroller.dispatchEvent(new Event('scroll'))
    await nextTick()
    expect(jump()).toEqual(['', 'Latest message'])
    useThreads().add('g:g-4', message())
    await settled()
    expect(jump()).toEqual(['1', '1 new message'])
    useThreads().add('g:g-4', message())
    await settled()
    expect(jump()).toEqual(['2', '2 new messages'])
  })
})

describe('the agent list in English', () => {
  beforeEach(() => setLocale('en'))
  function listOf(): HTMLElement {
    const directory = useDirectory()
    directory.agents = [agent('a-1', { name: 'claude-docs', owner: person('u-1', 'lin'), groups: [{ id: 'g-1', name: 'Release', called: 'claude-docs' }, { id: 'g-2', name: 'Night run', called: 'claude-docs' }] }), agent('a-2', { name: 'codex-test', groups: [] })]
    directory.agents.push(agent('a-3', { name: 'Helper', kind: 'standing', public: true, owner: person('u-9', 'wang'), brand: 'hermes' }))
    // The pane reads the list again when it appears: the answer is what it has.
    fakeFetch({ 'GET /agents': () => ({ items: directory.agents, next: null }) })
    return show(AgentListPane)
  }

  it('names its parts, counts the agents and says whose each is and where', async () => {
    const root = listOf()
    await settled()
    expect([root.querySelector('section')!.getAttribute('aria-label'), words(root.querySelector('h1')), root.querySelector('input')!.placeholder]).toEqual(['Agent list', 'Agents', 'Search agents or group names'])
    expect([...root.querySelectorAll('.filters label')].map(own)).toEqual(['Status', 'CLI', 'User'])
    const states = all(root, '.filters label:first-child option')
    expect([states[0], states.at(-1), all(root, '.filters .owner option')]).toEqual(['In a group', 'Left all groups', ['All', 'chen', 'lin (you)', 'wang']])
    expect(words(root.querySelector('[role=status]'))).toBe('3 agents')
    expect(all(root, 'h2')).toEqual(['Public agents', 'Other agents'])
    expect(all(root, '.entry .tiny')).toEqual(['wang: Group', 'lin: Release, Night run', 'chen: No group that you can see'])
    expect(names(root, 'li a.btn')).toEqual(['Chat privately with Helper', 'Chat privately with claude-docs'])
    expect(root.querySelector('.head a.btn')!.getAttribute('aria-label')).toBe('Connect a new agent')
  })

  it('says why the list is empty', async () => {
    const root = listOf()
    await settled()
    const search = root.querySelector('input')!
    search.value = 'nobody'
    search.dispatchEvent(new Event('input'))
    await nextTick()
    expect([words(root.querySelector('[role=status]')), words(root.querySelector('p.pad'))]).toEqual(['0 agents', 'No agent matches these filters.'])
    useDirectory().agents = []
    useDirectory().standing = []
    search.value = ''
    search.dispatchEvent(new Event('input'))
    await nextTick()
    expect([words(root.querySelector('[role=status]')), words(root.querySelector('p.pad'))]).toEqual(['0 agents', 'No agent has joined yet.'])
  })
})

describe('the texts of conversations', () => {
  /** A button that is named otherwise than it reads: the name must hold the visible word unbroken (speech input). */
  const NAMED: [shown: MessageKey, name: MessageKey][] = [
    ['common.action.publish', 'groupInfo.lead.publishAria'],
    ['common.action.kick', 'common.action.kickOne'],
    // Named by the help page: an icon of the same name.
    ['file.download.action', 'file.download.aria'],
    ['common.action.chat', 'common.action.chatWith'],
    ['groupInfo.member.write', 'groupInfo.member.writeAria'],
  ]

  it.each(LOCALES)('name every such button by its visible word in %s', async (language) => {
    await setLocale(language)
    expect(NAMED.filter(([seen, name]) => !t(name, { name: 'X', group: 'X' }).includes(t(seen))).map(([, name]) => name)).toEqual([])
  })

})
