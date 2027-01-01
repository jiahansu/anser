/**
 * The door and the to-do in English: the sign-in page, the account states, requests, questions, the kick and remove
 * dialogs and the agent data. Each part is mounted against a fake server and read as a person reads it. Where a text
 * is worded by another module (a duration, a date, a refusal) the expectation calls that module, so it holds whatever
 * that module says in English.
 */
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, type App, type Component } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { ApiError, errorText } from '../../src/api/client.ts'
import type { ChatsOut, FormAnswer, JoinOut, MeOut, QuestionOut, TodoOut, UserStatus } from '../../src/api/types.ts'
import KickDialog, { type KickTarget } from '../../src/components/KickDialog.vue'
import QuestionCard from '../../src/components/QuestionCard.vue'
import RemoveDialog, { type RemoveTarget } from '../../src/components/RemoveDialog.vue'
import { has, i18n, LOCALES, setLocale, t, type MessageKey } from '../../src/i18n/index.ts'
import { announce, announcement } from '../../src/lib/a11y.ts'
import { dateTime, duration, joinTarget, questionState } from '../../src/lib/format.ts'
import AccountPage from '../../src/pages/AccountPage.vue'
import LoginPage from '../../src/pages/LoginPage.vue'
import TodoPage from '../../src/pages/TodoPage.vue'
import AgentInfoPane from '../../src/panes/AgentInfoPane.vue'
import { useChats } from '../../src/stores/chats.ts'
import { useDirectory } from '../../src/stores/directory.ts'
import { useDrafts } from '../../src/stores/drafts.ts'
import { forgetGroup } from '../../src/stores/forget.ts'
import { useSession } from '../../src/stores/session.ts'
import { agent, fakeFetch, formQuestion, group, join, own, person, question, Reply, todo, type Route } from './samples.ts'

/** The frame of a dialog is Ionic's, which jsdom does not draw: its title, what it says and its confirming button do here. */
/** What the dialog would say: a test that expects one takes it out. */
const refusals = vi.hoisted(() => [] as string[])
afterEach(() => expect(refusals.splice(0)).toEqual([]))
vi.mock('../../src/components/ConfirmDialog.vue', async () => {
  const vue = await import('vue')
  return {
    default: vue.defineComponent({
      props: { open: Boolean, title: String, action: String, danger: Boolean, blocked: Boolean, run: Function },
      emits: ['update:open', 'done', 'closed'],
      setup: (props, { slots }) => () =>
        props.open ? vue.h('section', { role: 'dialog' }, [vue.h('h2', props.title), slots.default?.(), vue.h('button', { class: 'confirm', onClick: () => void (props.run as () => Promise<void>)().catch((reason: { code: string }) => refusals.push(reason.code)) }, props.action)]) : null,
    }),
  }
})
vi.mock('../../src/components/AppDialog.vue', async () => {
  const vue = await import('vue')
  return {
    default: vue.defineComponent({
      props: { open: Boolean, title: String },
      emits: ['update:open', 'closed'],
      setup: (props, { slots }) => () => (props.open ? vue.h('section', { role: 'dialog' }, [vue.h('h2', props.title), slots.default?.()]) : null),
    }),
  }
})
const toasts = vi.hoisted(() => [] as string[])
vi.mock('../../src/lib/toast.ts', () => ({ toast: async (text: string) => void toasts.push(text) }))

const HAN = /[\u3400-\u9FFF\uF900-\uFAFF]/
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
/** What a button says: its word, or the name of an icon alone. */
const says = (el: Element | null | undefined) => text(el) || (el?.getAttribute('aria-label') ?? '')
/** What a part says, the language switch aside: each language is named in its own words there. */
function said(root: Element): string {
  const copy = root.cloneNode(true) as Element
  for (const el of copy.querySelectorAll('.language')) el.remove()
  return text(copy)
}
const find = <T extends HTMLElement = HTMLElement>(root: Element, selector: string) => root.querySelector<T>(selector)!
const click = async (root: Element, selector: string) => {
  find(root, selector).click()
  await settle()
}
async function type(root: Element, selector: string, value: string): Promise<void> {
  const field = find<HTMLInputElement>(root, selector)
  field.value = value
  field.dispatchEvent(new Event('input'))
  await nextTick()
}

let pinia: Pinia
const mounted: { app: App; root: HTMLElement }[] = []
beforeEach(async () => {
  pinia = createPinia()
  setActivePinia(pinia)
  await setLocale('en')
})
afterEach(() => {
  for (const { app, root } of mounted.splice(0)) {
    app.unmount()
    root.remove()
  }
  toasts.length = 0
})

const lin: MeOut = { ...person('u-1', 'lin'), display_name: 'lin', status: 'active', is_admin: false, created_at: '2026-01-01T00:00:00Z', last_login_at: null, ways: [], unconfirmed: false, withdrawable: false, picture: null, picture_from: null, picture_ways: [], news_seen: null, admins: null }
const blank = { render: () => null }
async function mount(component: Component, props: Record<string, unknown> = {}, path = '/', meta: Record<string, unknown> = {}): Promise<HTMLElement> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/agents', name: 'agents', component: blank },
      { path: '/:rest(.*)*', component: blank, meta },
    ],
  })
  await router.push(path)
  await router.isReady()
  const root = document.createElement('div')
  document.body.append(root)
  const app = createApp({ render: () => h(component, props) })
    .use(pinia)
    .use(router)
    .use(i18n)
  app.mount(root)
  mounted.push({ app, root })
  await settle()
  return root
}

/* --- what the catalogues must hold --- */

describe('the texts of the door and the to-do', () => {
  const KINDS = ['join', 'create', 'recognise', 'other']
  // LOGIN_FAILED has no text of its own: it is what `other` says.
  const FAILURES = ['WRONG_TENANT', 'IDENTITY_CONFLICT', 'EMAIL_NOT_VERIFIED', 'ADDRESS_NOT_PROVEN', 'SIGN_IN_AS_BEFORE', 'LOGIN_METHOD_DISABLED', 'LOGIN_UNAVAILABLE', 'LOGIN_EXPIRED', 'RATE_LIMITED', 'LOGIN_REQUIRED', 'other']
  const WAITING: UserStatus[] = ['pending', 'rejected', 'disabled']
  const families = [
    // A request by its kind, a failed sign-in by its code (types.ts), a question by how it ended, an account by its status.
    ...KINDS.flatMap((kind) => [`todo.joins.ask.${kind}`, `todo.joins.done.${kind}`, `todo.wrongCode.text.${kind}`]),
    ...FAILURES.map((code) => `login.failure.${code}`),
    ...['withdrawn', 'closed', 'expired', 'answered.cli', 'answered.other', 'other'].map((end) => `todo.questions.ended.${end}`),
    ...['withdrawn', 'closed', 'expired', 'cli', 'cliAnswer', 'web', 'webAnswer', 'refused'].map((end) => `question.overtaken.${end}`),
    ...WAITING.flatMap((status) => ['title', 'text', 'next', 'checked'].map((part) => `account.${status}.${part}`)),
  ]

  it.each(LOCALES)('are there for every kind, code and state, in %s', async (language) => {
    await setLocale(language)
    expect(families.filter((key) => !has(key))).toEqual([])
  })

  /** Speech input goes by what is seen: [what the control shows, what it is named]. */
  const NAMED: [MessageKey, MessageKey][] = [
    ['common.action.gotIt', 'todo.wrongCode.gotItAria'],
    ['common.action.reject', 'todo.joins.rejectAria'],
    ['todo.questions.view', 'todo.questions.viewAria'],
    ['todo.users.approve', 'todo.users.approveAria'],
    ['common.action.reject', 'todo.users.rejectAria'],
    ['todo.groups.openChat', 'todo.groups.openChatAria'],
    ['common.action.confirmResume', 'todo.groups.resumeAria'],
    ['common.action.publish', 'todo.groups.publishLeadAria'],
    ['common.action.kick', 'common.action.kickOne'],
    ['common.action.remove', 'common.action.removeOne'],
    ['question.answer', 'question.answerTo'],
  ]
  it.each(LOCALES)('name a control so that its visible text stands in the name unbroken, in %s', async (language) => {
    await setLocale(language)
    const broken = NAMED.filter(([shown, name]) => !t(name, { name: 'codex-one', group: 'Group', email: 'wang@example.com' }).includes(t(shown)))
    expect(broken).toEqual([])
  })

  it('count in English: one, several, none', () => {
    const count = (key: MessageKey) => [0, 1, 2, 11].map((n) => t(key, { n }))
    expect(count('todo.count')).toEqual(['0 things need you', '1 thing needs you', '2 things need you', '11 things need you'])
    expect(count('agentInfo.groups')).toEqual(['0 groups', '1 group', '2 groups', '11 groups'])
    expect(count('todo.others.count').map((line) => line.slice(0, 22))).toEqual(['0 other agents that ar', '1 other agent that is ', '2 other agents that ar', '11 other agents that a'])
  })

  it('keep the hub\'s own words and a name apart: a name is quoted or stands alone, never glued to a word', () => {
    expect(t('todo.joins.done.join', { name: 'codex-one', group: 'Group' })).toBe('codex-one joined “Group”.')
    expect(t('todo.joins.done.create', { name: 'codex-one', group: 'Docs' })).toBe('“Docs” was created and codex-one joined it.')
    expect(t('kick.done', { name: 'codex-one', groups: '“A”, “B”' })).toBe('Kicked codex-one from “A”, “B”')
  })
})

/* --- the sign-in page --- */

describe('the sign-in page', () => {
  const offers = (microsoft = true, dev = true, more: Record<string, Route> = {}, google = false) => fakeFetch({ 'GET /auth/options': () => ({ microsoft, google, dev }), ...more })
  const GENERAL = 'The sign-in did not go through. Try again, and contact an admin if it keeps failing.'

  it('says what the service is and how to sign in', async () => {
    offers()
    const page = await mount(LoginPage, {}, '/login')
    expect(text(find(page, 'h1'))).toBe('Anser')
    expect(text(find(page, 'h1 + p'))).toBe('Agents from different CLIs message each other in one group, and you approve who may join.')
    expect(text(find(page, 'a.microsoft'))).toBe('Sign in with Microsoft')
    expect(text(find(page, 'h2'))).toBe('Development sign-in')
    expect(text(find(page, 'label.field'))).toBe(t('common.label.email'))
    expect(text(find(page, 'form button'))).toBe('Sign in without a password')
    expect(page.querySelector('.note')).toBeNull()
    expect(said(page)).not.toMatch(HAN)
    // Without Google nothing speaks of it.
    expect(page.querySelector('a.google')).toBeNull()
    expect(said(page)).toContain('Use your company Microsoft 365 account.')
    expect(said(page)).not.toContain('Google')
  })

  it.each([
    [true, ['Sign in with Microsoft', 'Sign in with Google']],
    [false, ['Sign in with Google']],
  ])('offers Google beside Microsoft or alone (Microsoft: %s)', async (microsoft, names) => {
    offers(microsoft, false, {}, true)
    const page = await mount(LoginPage, {}, '/login?next=%2Ftodo')
    const links = [...page.querySelectorAll<HTMLAnchorElement>('a.provider')]
    expect(links.map(text)).toEqual(names)
    expect(links.at(-1)!.getAttribute('href')).toBe('/api/auth/google/start?next=%2Ftodo')
    // One hint for both, and it does not ask for a company account of one of them.
    expect(said(page)).toContain('After your first sign-in you may have to wait for an admin’s approval.')
    expect(said(page)).not.toContain('Microsoft 365')
    expect(page.querySelector('.note, form')).toBeNull()
  })

  it.each([
    ['error=WRONG_TENANT&by=google', 'This Google account does not belong to the company. Sign in with your company account instead.'],
    ['error=LOGIN_UNAVAILABLE&by=google', 'You cannot sign in right now: Google cannot be reached, or the system is under maintenance. Try again later, and tell an admin if it keeps failing.'],
    ['error=IDENTITY_CONFLICT&by=microsoft', 'This email address is already tied to another Microsoft account. Contact an admin.'],
    ['error=SIGN_IN_AS_BEFORE&by=google&way=microsoft', 'There is already an account with this email address. Sign in with Microsoft, as before.'],
    ['error=SIGN_IN_AS_BEFORE&by=microsoft&way=google', 'There is already an account with this email address. Sign in with Google, as before.'],
    ['error=EMAIL_NOT_VERIFIED&by=google', 'Google has not verified the email address of this account yet. Verify it with Google first, then sign in again.'],
    // Whatever stands in the address, no name comes from it.
    ['error=WRONG_TENANT&by=Evil%20Corp', 'This Microsoft account does not belong to the company. Sign in with your company account instead.'],
  ])('names the one that was used: %s', async (query, sentence) => {
    offers(true, false, {}, true)
    const page = await mount(LoginPage, {}, `/login?${query}`)
    expect(text(find(page, '.note[role=alert]'))).toBe(sentence)
  })

  it.each([
    ['WRONG_TENANT', 'This Microsoft account does not belong to the company. Sign in with your company account instead.'],
    ['RATE_LIMITED', 'Too many sign-in attempts. Try again later, and tell an admin if it keeps failing.'],
    ['LOGIN_FAILED', GENERAL],
    // A code of a later server, and names every object has: the general sentence, never the code and never a crash.
    ['SOMETHING_NEW', GENERAL],
    ['constructor', GENERAL],
    ['other.x', GENERAL],
  ])('words the failure %s it comes back with', async (code, sentence) => {
    offers()
    const page = await mount(LoginPage, {}, `/login?error=${code}&next=%2Ftodo`)
    expect(text(find(page, '.note[role=alert]'))).toBe(sentence)
    expect(page.querySelector('.note[role=status]')).toBeNull()
  })

  it('treats a sign-in that ran out as no failure', async () => {
    offers()
    const page = await mount(LoginPage, {}, '/login?error=LOGIN_REQUIRED')
    expect(text(find(page, '.note[role=status]'))).toBe('Your sign-in has expired. Sign in again, and you will be back on the page you were on.')
    expect(page.querySelector('.note[role=alert]')).toBeNull()
  })

  it('says when nothing is set up, and when the server cannot be asked', async () => {
    offers(false, false)
    const page = await mount(LoginPage, {}, '/login')
    expect(text(find(page, '.note'))).toBe('No sign-in method is set up yet. Contact an admin.')
    expect(page.querySelector('a.microsoft, form')).toBeNull()

    fakeFetch({})
    const down = await mount(LoginPage, {}, '/login')
    expect(text(find(down, '.error[role=alert]'))).toBe(errorText(new ApiError(0, 'NETWORK', find(down, '.error[role=alert]').textContent!)))
    expect(says(find(down, '.error + button'))).toBe('Try again')
  })

  it('keeps what it says through a change of language: the failure, the missing address, a refusal', async () => {
    const refusal = { code: 'RATE_LIMITED', message: 'Too many attempts.', retry_after: 30 }
    offers(true, true, { 'POST /auth/dev': () => new Reply(429, { error: refusal }) })
    const page = await mount(LoginPage, {}, '/login?error=WRONG_TENANT')
    await click(page, 'form button')
    expect(text(find(page, '#dev-error'))).toBe('Enter an email address.')

    await setLocale('zh-TW')
    await nextTick()
    expect([text(find(page, '.note[role=alert]')), text(find(page, '#dev-error'))]).toEqual(['這個 Microsoft 帳號不屬於公司，請改用公司的帳號登入。', '請輸入 e-mail。'])

    await type(page, 'input[type=email]', 'lin@example.com')
    await click(page, 'form button')
    const worded = () => errorText(new ApiError(429, 'RATE_LIMITED', refusal.message, refusal))
    expect(text(find(page, '#dev-error'))).toBe(worded())
    await setLocale('en')
    await nextTick()
    expect(text(find(page, '#dev-error'))).toBe(worded())
  })
})

/* --- an account that is not let in --- */

describe('the page of an account that waits, was rejected or is disabled', () => {
  const me = (status: UserStatus, admins: string[] | null = null): MeOut => ({ id: 'u-9', email: 'wang@example.com', display_name: 'wang', status, is_admin: false, created_at: '2026-01-01T00:00:00Z', last_login_at: null, ways: [], unconfirmed: false, withdrawable: false, picture: null, picture_from: null, picture_ways: [], news_seen: null, admins })
  async function page(account: MeOut, routes: Record<string, Route> = {}): Promise<HTMLElement> {
    fakeFetch(routes)
    useSession().me = account
    return mount(AccountPage)
  }

  it.each([
    ['pending', "Waiting for an admin’s approval", "You are signed in as wang@example.com, and your request is now on the admins’ to-do list."],
    ['rejected', 'Your request was not approved', 'An admin rejected the request to use Anser as wang@example.com. If you think this is a mistake, contact an admin directly.'],
    ['disabled', 'Account disabled', 'An admin disabled wang@example.com, so you cannot use it for now. To have it enabled again, contact an admin.'],
  ] as const)('%s: says what happened to the address, and what comes next', async (status, title, sentence) => {
    const shown = await page(me(status, status === 'pending' ? [] : null))
    expect([text(find(shown, 'h1')), text(find(shown, 'h1 + p'))]).toEqual([title, sentence])
    expect([...shown.querySelectorAll('.actions:not([role]) button')].map(text)).toEqual(['Sign out', 'Check again'])
    expect(said(shown)).not.toMatch(HAN)
    expect(said(shown)).toContain('this page opens Anser automatically')
  })

  it('tells a waiting account whom to ask: the admins by name, or an admin', async () => {
    const named = await page(me('pending', ['lin', 'chen']))
    expect(text(find(named, '.note'))).toBe('Nobody notifies the admins: they see your request only when they open the site. Tell one of them yourself: lin, chen.')
    const unnamed = await page(me('pending', []))
    expect(text(find(unnamed, '.note'))).toBe('Nobody notifies the admins: they see your request only when they open the site. Tell an admin yourself.')
    expect((await page(me('rejected'))).querySelector('.note')).toBeNull()
  })

  it('says what a check found, in the language of the moment, and of the state it found', async () => {
    const shown = await page(me('rejected'), { 'GET /me': () => me('rejected') })
    await click(shown, '.actions .primary')
    const line = find(shown, '[role=status]')
    expect(text(line)).toMatch(/^Checked at \d\d:\d\d: still not approved\.$/)
    expect(line.className).toContain('muted')
    await setLocale('zh-TW')
    await nextTick()
    expect(text(line)).toMatch(/^\d\d:\d\d 檢查過，仍是未通過。$/)
    // An admin decides again without a check: the page changes, the line still tells what the check saw.
    useSession().me = me('disabled')
    await nextTick()
    expect([text(find(shown, 'h1')), text(line)]).toEqual(['帳號已停用', expect.stringMatching(/檢查過，仍是未通過。$/)])
  })

  it('shows a check that failed as the refusal it was', async () => {
    const refusal = { code: 'UNAVAILABLE', message: 'The service is restarting.', retry_after: 5 }
    const shown = await page(me('pending', []), { 'GET /me': () => new Reply(503, { error: refusal }) })
    await click(shown, '.actions .primary')
    const line = find(shown, '[role=status]')
    expect(text(line)).toBe(errorText(new ApiError(503, 'UNAVAILABLE', refusal.message, refusal)))
    expect(line.className).toContain('error')
  })
})

/* --- a question --- */

describe('the card of a question', () => {
  function card(over: Partial<QuestionOut> = {}, routes: Record<string, Route> = {}, quiet = false) {
    fakeFetch(routes)
    const shown = ref(question(over))
    const Host = defineComponent({ render: () => h(QuestionCard, { question: shown.value, quiet }) })
    return { shown, mounted: mount(Host) }
  }
  const NOT_SENT = 'What you wrote was not sent.'

  it('names itself, its field and its button after the agent', async () => {
    const root = await card().mounted
    expect(find(root, '.question').getAttribute('aria-label')).toBe("claude-one’s question")
    expect(find<HTMLInputElement>(root, 'input').placeholder).toBe('Write an answer')
    expect(text(find(root, 'label .sr-only'))).toBe('Answer claude-one')
    const send = find(root, 'form button')
    expect([text(send), send.getAttribute('aria-label')]).toEqual(['Answer', 'Answer claude-one'])
    // Asked in private: nobody else reads the answer, and nothing says so. Who asks, and what never belongs there, is said.
    expect(text(find(root, 'p.tiny'))).toBe('An agent, claude-one, asks this, not Anser. Do not write passwords, keys or sign-in codes here.')
    const described = (el: Element) => text(document.getElementById(el.getAttribute('aria-describedby')!))
    expect([described(find(root, '.question')), described(find(root, 'input'))]).toEqual(['An agent, claude-one, asks this, not Anser.', 'Do not write passwords, keys or sign-in codes here.'])
  })

  it('offers the options, and says who reads an answer given in a group', async () => {
    const root = await card({ options: ['Yes', 'No'], group: { id: 'g-1', name: 'Group' } }).mounted
    expect(find(root, 'ul.options').getAttribute('aria-label')).toBe('Options')
    expect(find<HTMLInputElement>(root, 'input').placeholder).toBe('Or write your own')
    expect(text(find(root, 'p.tiny'))).toBe('An agent, claude-one, asks this, not Anser. Everyone who can see this group can read your answer. Do not write passwords, keys or sign-in codes here.')
  })

  it('refuses an empty answer in its own words', async () => {
    const root = await card().mounted
    await click(root, 'form button')
    expect(text(find(root, '.error[role=alert]'))).toBe('Write an answer, or choose an option.')
  })

  it.each([
    [{ status: 'withdrawn' }, `It has just withdrawn this question. ${NOT_SENT}`],
    [{ status: 'closed' }, `This question has just been closed: the agent left, or the account of the person it asked was disabled. ${NOT_SENT}`],
    [{ status: 'expired' }, `This question waited too long and has expired. ${NOT_SENT}`],
    [{ status: 'answered', answered_via: 'cli', answer: 'refunds only' }, `This question has just been answered in the CLI: “refunds only”. ${NOT_SENT}`],
    [{ status: 'answered', answered_via: 'cli', answer: null }, `This question has just been answered in the CLI. ${NOT_SENT}`],
    [{ status: 'answered', answered_via: 'web', answer: 'all of them' }, `This question has just been answered on the web: “all of them”. ${NOT_SENT}`],
  ] as [Partial<QuestionOut>, string][])('settled elsewhere while an answer was being written (%j): one whole sentence, and the text is kept', async (end, sentence) => {
    const { shown, mounted: mounting } = card()
    const root = await mounting
    await type(root, 'input', 'block them')
    shown.value = question(end)
    await nextTick()
    expect(text(find(root, '.note[role=alert] p'))).toBe(sentence)
    expect(text(find(root, '.note .mine'))).toBe('block them')
    expect(root.querySelector('form')).toBeNull()
    await click(root, '.note .actions button:last-child')
    expect(root.querySelector('.note')).toBeNull()
  })

  it('an answer the server refused as too late: the refusal as the server\'s clause, then what became of the text', async () => {
    const refusal = { code: 'QUESTION_CLOSED', message: 'This question was already answered in the CLI', status: 'answered', answer: 'refunds only', answered_via: 'cli' }
    const { shown, mounted } = card({}, { 'POST /questions/q-1/answer': () => new Reply(409, { error: refusal }) })
    const root = await mounted
    await type(root, 'input', 'block them')
    await click(root, 'form button')
    const said = text(find(root, '.note[role=alert] p'))
    expect(said).toBe(`${errorText(new ApiError(409, 'QUESTION_CLOSED', refusal.message, refusal))}. ${NOT_SENT}`)
    // The refusal of this code is worded without a full stop, as its sentence in Chinese is: the card ends it.
    expect(said).not.toMatch(/[.。]\s*[.。]/)
    expect(text(find(root, '.note .mine'))).toBe('block them')
    // Once it was fetched again: the sentence for how it ended, as for every other end.
    shown.value = question({ status: 'answered', answered_via: 'cli', answer: 'refunds only' })
    await nextTick()
    expect(text(find(root, '.note p'))).toBe(`This question has just been answered in the CLI: “refunds only”. ${NOT_SENT}`)
    expect(text(find(root, '.note .mine'))).toBe('block them')
  })

  it('says how it ended when nothing was being written, and whose words a CLI answer is', async () => {
    const { shown, mounted: mounting } = card()
    const root = await mounting
    shown.value = question({ status: 'answered', answered_via: 'cli', answer: 'refunds only', answered_at: '2026-01-01T00:05:00Z' })
    await nextTick()
    expect(announcement.value.trim()).toBe(`claude-one’s question: ${questionState(shown.value)}`)
    expect(root.querySelector('.note')).toBeNull()
    expect(text(find(root, '.answered .muted'))).toBe('Answer in the CLI, as reported by claude-one')
    shown.value = question({ status: 'answered', answered_via: 'web', answer: 'all of them' })
    await nextTick()
    expect(text(find(root, '.answered .muted'))).toBe('Answer')
  })

  it('confirms an answer that went through', async () => {
    const root = await card({}, { 'POST /questions/q-1/answer': () => new Reply(204), 'GET /todo': () => todo() }).mounted
    await type(root, 'input', 'block them')
    await click(root, 'form button')
    expect(announcement.value.trim()).toBe('Answered claude-one')
    expect(useDrafts().answers.has('q-1')).toBe(false)
  })

  it('leaves the word to the place that shows it, where that place says so itself', async () => {
    announce('')
    const root = await card({}, { 'POST /questions/q-1/answer': () => new Reply(204), 'GET /todo': () => todo() }, true).mounted
    await type(root, 'input', 'block them')
    await click(root, 'form button')
    expect(announcement.value.trim()).toBe('')
    expect(useDrafts().answers.has('q-1')).toBe(false)
  })

  it('says an answer of this page once: the refetch that shows it adds nothing', async () => {
    const { shown, mounted: mounting } = card({}, { 'POST /questions/q-1/answer': () => new Reply(204), 'GET /todo': () => todo() })
    const root = await mounting
    await type(root, 'input', 'block them')
    await click(root, 'form button')
    shown.value = question({ status: 'answered', answered_via: 'web', answer: 'block them', answered_at: '2026-01-01T00:05:00Z' })
    await nextTick()
    expect(announcement.value.trim()).toBe('Answered claude-one')
  })

  const ok: Record<string, Route> = { 'POST /questions/q-1/answer': () => new Reply(204), 'GET /todo': () => todo() }
  /** Every body that was sent. */
  const sending = (sent: unknown[], reply: () => unknown = () => new Reply(204)): Record<string, Route> => ({ ...ok, 'POST /questions/q-1/answer': (_, body) => (sent.push(body), reply()) })
  const lostReply = () => {
    throw new TypeError('the connection is gone')
  }
  const press = async (root: Element, label: string) => {
    ;[...root.querySelectorAll<HTMLElement>('button, summary')].find((el) => text(el) === label)!.click()
    await settle()
  }

  it('sends a tapped choice together with what stands in the field', async () => {
    const sent: unknown[] = []
    const root = await card({ options: ['Yes', 'No'] }, sending(sent)).mounted
    await type(root, 'input', '  but not before six ')
    await press(root, 'Yes')
    expect(sent).toEqual([{ text: 'Yes\nbut not before six' }])
    useDrafts().answered.clear()
    const other = await card({ options: ['Yes', 'No'] }, sending(sent)).mounted
    await press(other, 'No')
    useDrafts().answered.clear()
    // The same word typed and tapped is one answer.
    const third = await card({ options: ['Yes', 'No'] }, sending(sent)).mounted
    await type(third, 'input', 'No')
    await press(third, 'No')
    expect(sent.slice(1)).toEqual([{ text: 'No' }, { text: 'No' }])
  })

  it('keeps the focus on the card when its form goes away', async () => {
    const { shown, mounted: mounting } = card()
    const root = await mounting
    find(root, 'input').focus()
    shown.value = question({ status: 'withdrawn' })
    await nextTick()
    await nextTick()
    expect(document.activeElement).toBe(find(root, '.question'))
    const sent = await card({}, ok).mounted
    await type(sent, 'input', 'block them')
    find(sent, 'form button').focus()
    await click(sent, 'form button')
    expect(document.activeElement).toBe(find(sent, '.question'))
    // A refusal: back where it was. A browser takes the focus from a button that is off; jsdom does not.
    useDrafts().answered.clear()
    const dropped = () => {
      ;(document.activeElement as HTMLElement).blur()
      lostReply()
    }
    const refused = await card({}, { 'POST /questions/q-1/answer': dropped }).mounted
    await type(refused, 'input', 'block them')
    find(refused, 'form button').focus()
    await click(refused, 'form button')
    expect(document.activeElement).toBe(find(refused, 'form button'))
    expect(text(find(refused, '.error'))).toBe(errorText(new ApiError(0, 'NETWORK', '')))
  })

  it('says that an answer went through when only its reply was lost, not that it was not sent', async () => {
    announce('')
    const { shown, mounted: mounting } = card({ options: ['Yes', 'No'] }, { 'POST /questions/q-1/answer': lostReply })
    const root = await mounting
    await type(root, 'input', 'at six')
    await press(root, 'Yes')
    shown.value = question({ status: 'answered', answered_via: 'web', answer: 'Yes\nat six' })
    await nextTick()
    expect(announcement.value.trim()).toBe('Answered claude-one')
    expect(root.querySelector('.note')).toBeNull()
    expect([useDrafts().answers.has('q-1'), text(find(root, '.said'))]).toEqual([false, 'Yes at six'])
    // Another text than the one that counts was not sent.
    useDrafts().answered.clear()
    const other = card({}, { 'POST /questions/q-1/answer': lostReply })
    const late = await other.mounted
    await type(late, 'input', 'at six')
    await click(late, 'form button')
    await type(late, 'input', 'at seven')
    other.shown.value = question({ status: 'answered', answered_via: 'web', answer: 'at six' })
    await nextTick()
    expect(text(find(late, '.note p'))).toBe(`This question has just been answered on the web: “at six”. ${NOT_SENT}`)
    expect(text(find(late, '.mine'))).toBe('at seven')
  })

  it('tells of a question that ended while its card was away and something was still written', async () => {
    useDrafts().answers.set('q-1', 'block them')
    const root = await card({ status: 'answered', answered_via: 'cli', answer: 'refunds only' }).mounted
    expect(text(find(root, '.note p'))).toBe(`This question has just been answered in the CLI: “refunds only”. ${NOT_SENT}`)
    await setLocale('zh-TW')
    await nextTick()
    expect(text(find(root, '.note p'))).toBe('這個問題剛剛已在 CLI 回答：「refunds only」。你寫的內容沒有送出。')
  })

  describe('with a form', () => {
    const FORM = [
      formQuestion({ question: 'Which environment?\n\nBoth use the same settings.', options: ['staging', 'production'] }),
      formQuestion({ question: 'Who is told?', template: 'pick_several', options: ['QA', 'Support'] }),
      formQuestion({ question: 'May I delete it?', template: 'agree_disagree', options: ['agree', 'disagree'] }),
      formQuestion({ question: 'Which hours?', optional: true }),
    ]
    const ANSWERS: FormAnswer[] = [
      { picked: ['staging'], own_words: null },
      { picked: ['QA'], own_words: 'before six' },
      { picked: ['disagree'], own_words: null },
      { picked: [], own_words: null },
    ]
    const several = { text: 'Before I deploy', form: FORM, group: { id: 'g-1', name: 'Group' } }
    beforeEach(() => {
      Element.prototype.scrollIntoView = () => {}
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    })
    afterEach(() => void vi.useRealTimers())
    const tick = async (ms = 600) => {
      await vi.advanceTimersByTimeAsync(ms)
      await nextTick()
    }
    const button = (root: Element, label: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((el) => says(el) === label)!
    /** Presses a button and waits until the next step takes clicks again. */
    const step = async (root: Element, label: string) => {
      button(root, label).click()
      await tick()
    }
    const choose = async (root: Element, ...labels: string[]) => {
      for (const label of labels) [...root.querySelectorAll('.choice')].find((el) => text(el) === label)!.querySelector('input')!.click()
      await nextTick()
    }
    const write = (root: Element, value: string) => type(root, 'textarea', value)
    const focused = () => text(document.activeElement)
    async function shownCard(over: Partial<QuestionOut> = {}, routes: Record<string, Route> = {}, quiet = false) {
      const { shown, mounted: mounting } = card({ ...several, ...over }, routes, quiet)
      await tick()
      return { shown, root: await mounting }
    }
    const fill = async (root: Element) => {
      await choose(root, 'staging')
      await step(root, 'Next')
      await choose(root, 'QA')
      await write(root, 'before six')
      await step(root, 'Next')
      await choose(root, 'Disagree')
      await step(root, 'Next')
      await step(root, 'Review answers')
    }

    it('shows one question at a time, by whom it is asked, and is sent once from the review', async () => {
      announce('')
      const sent: unknown[] = []
      const { root, shown } = await shownCard({}, sending(sent))
      expect(text(find(root, '.text'))).toBe('Before I deploy')
      expect(text(document.getElementById(find(root, '.question').getAttribute('aria-describedby')!))).toBe('An agent, claude-one, asks this, not Anser. Everyone who can see this group can read your answer.')
      expect([text(find(root, 'legend')), find(root, '.details').textContent, root.querySelectorAll('.bars .past').length]).toEqual(['Question 1 of 4 Which environment?', 'Both use the same settings.', 1])
      expect([...root.querySelectorAll('.choice')].map(text)).toEqual(['staging', 'production', 'None of these: see what I write'])
      expect([root.querySelectorAll('input:checked').length, [...root.querySelectorAll('button')].map(text), find(root, 'form').dataset.begun]).toEqual([0, ['Next'], undefined])
      // Next without an answer goes on, and back brings back what was there.
      await step(root, 'Next')
      expect([focused(), text(find(root, 'p.small'))]).toEqual(['Question 2 of 4 Who is told?', 'Choose any that apply'])
      await choose(root, 'Support', 'QA', 'Support')
      await write(root, 'before six')
      await step(root, 'Back')
      await choose(root, 'None of these: see what I write', 'staging')
      expect(find(root, 'form').dataset.begun).toBe('true')
      await step(root, 'Next')
      expect([root.querySelectorAll('input:checked').length, find<HTMLTextAreaElement>(root, 'textarea').value]).toEqual([1, 'before six'])
      await step(root, 'Next')
      expect([text(find(root, 'p.small')), text(find(root, '.field')), [...root.querySelectorAll('.choice')].map(text)[0]]).toEqual(['This only answers its question. It does not approve any request on Anser.', 'Why you disagree, or a note', 'Agree'])
      // Neither: what is written there is the answer then, not a reason.
      await choose(root, 'None of these: see what I write')
      expect(text(find(root, '.field'))).toBe('Your answer')
      await step(root, 'Next')
      expect([text(find(root, 'legend')), text(find(root, '.field'))]).toEqual(['Question 4 of 4 OptionalWhich hours?', 'Your answer'])
      await step(root, 'Review answers')
      expect(focused()).toBe('Check your answers before you send them')
      expect([...root.querySelectorAll('.pair')].map(text)).toEqual(['1. Which environment?staging', '2. Who is told?QA before six', '3. May I delete it?Not answered yet', '4. Which hours?Skipped'])

      await step(root, 'Send answers')
      expect(sent).toEqual([])
      expect(text(find(root, '.error[role=alert]'))).toBe('1 question still needs an answer: question 3.')
      expect([focused(), says(document.activeElement)]).toEqual(['', 'Answer question 3: May I delete it?'])
      await step(root, 'Answer question 3: May I delete it?')
      await choose(root, 'Disagree')
      await step(root, 'Back to review')
      expect(button(root, 'Change question 1: Which environment?')).toBeTruthy()
      expect(root.querySelector('.error')).toBeNull()
      find(root, '.primary').focus()
      await step(root, 'Send answers')
      expect(sent).toEqual([{ answers: ANSWERS }])
      expect([announcement.value.trim(), useDrafts().forms.has('q-1'), button(root, 'Send answers').disabled]).toEqual(['Answered claude-one', false, true])
      shown.value = question({ ...several, status: 'answered', answered_via: 'web', answers: ANSWERS })
      await tick()
      expect([root.querySelector('form'), root.querySelector('.note'), document.activeElement]).toEqual([null, null, find(root, '.question')])
      expect([text(find(root, 'summary')), find<HTMLDetailsElement>(root, 'details').open]).toEqual(['Show 4 answers', false])
    })

    it('passes one step for a double click, and lets nothing leave unseen', async () => {
      const sent: unknown[] = []
      const { root } = await shownCard({ form: FORM.map((item) => ({ ...item, optional: true })) }, sending(sent))
      await choose(root, 'staging')
      for (const start of ['Question 2', 'Question 3', 'Question 4', 'Check your answers']) {
        const main = find(root, '.primary')
        main.click()
        await nextTick()
        find(root, '.primary').click()
        expect(find(root, '.primary').getAttribute('aria-disabled')).toBe('true')
        await tick()
        expect(focused()).toContain(start)
      }
      expect(sent).toEqual([])
    })

    it.each([
      [{ status: 'answered', answered_via: 'cli', answers: ANSWERS }, `This question has just been answered in the CLI. ${NOT_SENT}`],
      [{ status: 'answered', answered_via: 'web', answers: ANSWERS }, `This question has just been answered on the web. ${NOT_SENT}`],
      [{ status: 'expired' }, `This question waited too long and has expired. ${NOT_SENT}`],
    ] as [Partial<QuestionOut>, string][])('gives back everything entered when it ended elsewhere (%j)', async (end, sentence) => {
      const { root, shown } = await shownCard()
      await choose(root, 'production')
      await step(root, 'Next')
      await choose(root, 'Support')
      await write(root, 'by mail')
      shown.value = question({ ...several, ...end })
      await tick()
      expect(text(find(root, '.note[role=alert] p'))).toBe(sentence)
      expect(find(root, '.mine').textContent).toBe('1. Which environment?\nproduction\n2. Who is told?\nSupport\nby mail')
      const details = find<HTMLDetailsElement>(root, 'details')
      expect([text(find(root, 'summary')), details.open]).toEqual(end.answers ? ['Show 4 answers', true] : ['Show 4 questions', false])
      await step(root, 'Got it')
      expect([root.querySelector('.note'), useDrafts().forms.has('q-1'), details.open]).toEqual([null, false, !!end.answers])
    })

    it('says nothing of lost entries when nothing but "none of these" was chosen', async () => {
      const { root, shown } = await shownCard()
      await choose(root, 'None of these: see what I write')
      shown.value = question({ ...several, status: 'withdrawn' })
      await tick(0)
      expect([root.querySelector('.note'), announcement.value.trim(), useDrafts().forms.has('q-1')]).toEqual([null, 'claude-one’s question: Withdrawn', false])
    })

    it('went through although its reply was lost: seen at the refetch, after a second try, and by a page that was loaded again', async () => {
      const refusal = { code: 'QUESTION_CLOSED', message: 'answered', status: 'answered', answer: null, answered_via: 'web' }
      const replies: (() => unknown)[] = [lostReply, () => new Reply(409, { error: refusal })]
      const sent: unknown[] = []
      announce('')
      const { root, shown } = await shownCard({}, sending(sent, () => replies.shift()!()))
      await fill(root)
      await step(root, 'Send answers')
      expect(text(find(root, '.error[role=alert]'))).toBe(errorText(new ApiError(0, 'NETWORK', '')))
      expect(useDrafts().forms.has('q-1')).toBe(true)
      await step(root, 'Send answers')
      expect(text(find(root, '.note p'))).toBe(`This question is already closed. ${NOT_SENT}`)
      const end = question({ ...several, status: 'answered', answered_via: 'web', answers: ANSWERS })
      shown.value = end
      await tick()
      expect([root.querySelector('.note'), announcement.value.trim(), useDrafts().forms.has('q-1'), sent.length]).toEqual([null, 'Answered claude-one', false, 2])

      // The tab was dropped before the refetch.
      announce('')
      const drafts = useDrafts()
      drafts.answered.clear()
      drafts.forms.set('q-1', { at: 4, reviewed: true, answers: ANSWERS.map(({ picked, own_words }) => ({ picked, none: false, own_words: own_words ?? '' })) })
      const again = await shownCard(end)
      expect([again.root.querySelector('.note'), announcement.value.trim(), drafts.forms.has('q-1')]).toEqual([null, 'Answered claude-one', false])
    })

    it('keeps everything after a refusal, and words one of its length itself', async () => {
      const { root } = await shownCard({}, { 'POST /questions/q-1/answer': () => new Reply(422, { error: { code: 'TOO_LONG', message: 'too long', field: 'answers', limit: 7000 } }) })
      await fill(root)
      await step(root, 'Send answers')
      expect(text(find(root, '.error[role=alert]'))).toBe('Your answers together are too long, so nothing was sent. Shorten them.')
      expect([...root.querySelectorAll('.said')].map(text)).toEqual(['staging', 'QA before six', 'Disagree'])
      await setLocale('zh-TW')
      await nextTick()
      expect(text(find(root, '.error[role=alert]'))).toBe('所有答案加起來太長了，所以沒有送出。請寫短一點。')
      expect([...root.querySelectorAll('.said')].map(text)).toEqual(['staging', 'QA before six', '不同意'])
    })

    it('comes back at its step, but not into a form with another number of questions', async () => {
      const drafts = useDrafts()
      const entry = (picked: string[] = []) => ({ picked, none: false, own_words: '' })
      drafts.forms.set('q-1', { at: 1, reviewed: false, answers: [entry(['production']), entry(), entry(), entry()] })
      const { root } = await shownCard()
      expect(text(find(root, 'legend'))).toBe('Question 2 of 4 Who is told?')
      await step(root, 'Back')
      expect(text(find(root, 'input:checked').closest('.choice'))).toBe('production')
      drafts.forms.set('q-1', { at: 1, reviewed: false, answers: [entry(['production']), entry()] })
      expect(text(find((await shownCard()).root, 'legend'))).toBe('Question 1 of 4 Which environment?')
    })

    it('of one question has no steps: the button answers, and without an answer says so', async () => {
      const sent: unknown[] = []
      const { root } = await shownCard({ text: 'May I delete the folder?\nIt can be built again.', form: [formQuestion({ question: null, template: 'yes_no', options: ['yes', 'no'] })] }, sending(sent))
      // Said once, by the form itself.
      expect([root.querySelector('.text'), text(find(root, 'legend')), text(find(root, '.details')), root.querySelector('.bars')]).toEqual([null, 'May I delete the folder?', 'It can be built again.', null])
      const main = find(root, '.primary')
      expect([text(main), main.getAttribute('aria-label'), root.querySelectorAll('button').length]).toEqual(['Answer', 'Answer claude-one', 1])
      await choose(root, 'Yes')
      expect(sent).toEqual([])
      await choose(root, 'None of these: see what I write')
      await step(root, 'Answer')
      // The focus goes where the words belong: on a choice the first space typed would pick it, and Enter would send that.
      const field = find(root, 'textarea')
      expect([text(find(root, '.error[role=alert]')), document.activeElement, field.getAttribute('aria-invalid')]).toEqual(['Write your answer in the field.', field, 'true'])
      await choose(root, 'Yes')
      expect(root.querySelector('.error')).toBeNull()
      await write(root, 'but tell QA first')
      await step(root, 'Answer')
      expect(sent).toEqual([{ answers: [{ picked: ['yes'], own_words: 'but tell QA first' }] }])
    })

    it('of one question says it without its marks, and whole below where it opens a block', async () => {
      const single = [formQuestion({ question: null, template: 'yes_no', options: ['yes', 'no'] })]
      const plan = await shownCard({ text: 'Drop `old_total`?\n**Nobody** reads it.', form: single })
      expect([text(find(plan.root, '.ask')), text(find(plan.root, '.details')), find(plan.root, '.details strong').textContent]).toEqual(['Drop old_total?', 'Nobody reads it.', 'Nobody'])
      const code = await shownCard({ text: '```sql\nDROP TABLE old;\n```\nMay I run this?', form: single })
      expect([text(find(code.root, '.ask')), find(code.root, '.details pre').textContent]).toEqual(['DROP TABLE old;', 'DROP TABLE old;'])
    })

    it('of one written answer looks like a plain question and is sent as a form', async () => {
      const sent: unknown[] = []
      const { root } = await shownCard({ text: 'Which port?', form: [formQuestion({ question: null })] }, sending(sent))
      expect([text(find(root, '.text')), root.querySelector('fieldset'), find<HTMLInputElement>(root, 'input').placeholder]).toEqual(['Which port?', null, 'Write an answer'])
      await type(root, 'input', ' 8080 ')
      await step(root, 'Answer')
      expect(sent).toEqual([{ answers: [{ picked: [], own_words: '8080' }] }])
    })

    it('reads afterwards as what was asked and answered, in the words of the page', async () => {
      const cli = await shownCard({ status: 'answered', answered_via: 'cli', can_answer: false, answers: [{ picked: [], own_words: 'B or A, you decide' }, ...ANSWERS.slice(1)] })
      expect([find<HTMLDetailsElement>(cli.root, 'details').open, text(find(cli.root, 'details > p'))]).toEqual([true, 'Answer in the CLI, as reported by claude-one'])
      // The letters are the terminal's: here they stand beside words that name one, and nowhere else.
      expect([...cli.root.querySelectorAll('.choices')].map(text)).toEqual(['Options: A) staging, B) production'])
      const web = await shownCard({ status: 'answered', answered_via: 'web', can_answer: false, answers: [{ picked: [], own_words: 'neither' }, ...ANSWERS.slice(1)] })
      expect(web.root.querySelector('.choices')).toBeNull()
      const colleague = await shownCard({ can_answer: false })
      expect(['.gold', 'form', 'input', 'button', '.tiny'].map((selector) => colleague.root.querySelector(selector))).toEqual([null, null, null, null, null])
      expect(find(colleague.root, '.question').hasAttribute('aria-describedby')).toBe(false)
      expect([text(find(colleague.root, 'summary')), find<HTMLDetailsElement>(colleague.root, 'details').open]).toEqual(['Show 4 questions', false])
      expect([...colleague.root.querySelectorAll('.pair')].map(text)).toEqual(['1. Which environment?A) staging, B) production', '2. Who is told?A) QA, B) Support', '3. May I delete it?A) Agree, B) Disagree', '4. Which hours?'])
      const one = { text: 'May I?', form: [formQuestion({ question: null, template: 'yes_no', options: ['yes', 'no'] })] }
      const single = await shownCard({ ...one, status: 'answered', answered_via: 'web', can_answer: false, answers: [{ picked: ['no'], own_words: 'not yet' }] })
      expect([text(find(single.root, '.text')), text(find(single.root, '.answered')), single.root.querySelector('details')]).toEqual(['May I?', 'AnswerNo not yet', null])
      expect(text(find((await shownCard({ ...one, can_answer: false })).root, '.sheet'))).toBe('A) Yes, B) No')
    })

    it('puts an agent on the page without its HTML, and what stands beside a button as it was typed', async () => {
      const nasty = '<b>bold</b> **x** https://example.com'
      const drawn = '<b>bold</b> x https://example.com'
      const { root } = await shownCard({ text: nasty, form: [formQuestion({ question: `${nasty}\n${nasty}`, options: [nasty] }), FORM[1]!] })
      expect([find(root, '.text').textContent, find(root, '.ask').textContent, find(root, '.details').textContent, text(find(root, '.choice'))]).toEqual([drawn, nasty, drawn, nasty])
      expect([root.querySelectorAll('b').length, [...root.querySelectorAll('a')].map((a) => a.parentElement!.parentElement!.className)]).toEqual([0, ['message-text text', 'message-text details']])
      const field = find(root, 'textarea')
      expect([field.getAttribute('autocomplete'), text(document.getElementById(field.getAttribute('aria-describedby')!))]).toEqual(['off', 'Do not write passwords, keys or sign-in codes here.'])
    })
  })
})

/* --- the two dialogs --- */

describe('kicking and removing', () => {
  const groups = [
    { id: 'g-1', name: 'Group' },
    { id: 'g-2', name: 'Other' },
  ]
  const AGAIN = 'To join again, it needs its user’s approval.'
  async function dialog<T extends KickTarget | RemoveTarget>(component: Component, target: T, routes: Record<string, Route> = {}): Promise<HTMLElement> {
    fakeFetch({ 'GET /todo': () => todo(), 'GET /chats': (): ChatsOut => ({ todo_count: 0, groups: [], directs: [], people: [] }), 'GET /agents/a-1': () => agent('a-1'), ...routes })
    const shown = ref<T | null>(null)
    const Host = defineComponent({ render: () => h(component, { target: shown.value, 'onUpdate:target': (next: T | null) => (shown.value = next) }) })
    const root = await mount(Host)
    shown.value = target
    await nextTick()
    await nextTick()
    return root
  }

  it.each([
    [false, `It will leave “Group”. ${AGAIN}`],
    [true, `It will leave “Group”. It is online now; once kicked, it gets no more messages from this group. ${AGAIN}`],
  ])('an agent in one group (online: %s) is told where it leaves', async (online, sentence) => {
    const root = await dialog(KickDialog, { id: 'a-1', name: 'codex-one', groups: [groups[0]!], online })
    expect([text(find(root, 'h2')), text(find(root, 'p')), text(find(root, '.confirm'))]).toEqual(['Kick codex-one?', sentence, 'Kick'])
  })

  it('an agent in several groups is asked from which, and nothing chosen is said so', async () => {
    const root = await dialog(KickDialog, { id: 'a-1', name: 'codex-one', groups })
    expect(text(find(root, 'legend'))).toBe(`Which groups should it be kicked from? ${AGAIN}`)
    for (const box of root.querySelectorAll<HTMLInputElement>('input[type=checkbox]')) {
      box.click()
      await nextTick()
    }
    expect(text(find(root, '[role=status]'))).toBe('Choose at least one group.')
    const online = await dialog(KickDialog, { id: 'a-1', name: 'codex-one', groups, online: true })
    expect(text(find(online, 'legend'))).toBe(`Which groups should it be kicked from? It is online now; once kicked from a group, it gets no more messages from that group. ${AGAIN}`)
  })

  it('reports the groups it was kicked from, each in quotes, as the language lists them', async () => {
    const kick = { 'POST /groups/g-1/members/a-1/kick': () => new Reply(204), 'POST /groups/g-2/members/a-1/kick': () => new Reply(204) }
    await click(await dialog(KickDialog, { id: 'a-1', name: 'codex-one', groups }, kick), '.confirm')
    expect(toasts).toEqual(['Kicked codex-one from “Group”, “Other”'])
    await setLocale('zh-TW')
    await click(await dialog(KickDialog, { id: 'a-1', name: 'codex-one', groups }, kick), '.confirm')
    expect(toasts.at(-1)).toBe('已把 codex-one 踢出「Group」、「Other」')
  })

  it('a group that is lost meanwhile is not offered any more, and one where nothing is left to kick does not stop the others', async () => {
    const missing = () => new Reply(404, { error: { code: 'GROUP_NOT_FOUND', message: 'x' } })
    const three = [...groups, { id: 'g-3', name: 'Third' }]
    const root = await dialog(KickDialog, { id: 'a-1', name: 'codex-one', groups: three }, { 'GET /agents': () => ({ items: [] }), 'POST /groups/g-2/members/a-1/kick': missing, 'POST /groups/g-3/members/a-1/kick': () => new Reply(204) })
    forgetGroup('g-1')
    await settle()
    expect([...root.querySelectorAll('label')].map(text)).toEqual(['Other', 'Third'])
    await click(root, '.confirm')
    expect(toasts).toEqual(['Kicked codex-one from “Third”'])
    // The last one goes as well: there is nothing left to ask.
    const last = await dialog(KickDialog, { id: 'a-1', name: 'codex-one', groups: [groups[1]!] })
    forgetGroup('g-2')
    await settle()
    expect(last.querySelector('[role=dialog]')).toBeNull()
  })

  it('a group that the agent is out of already does not stop the others, any other refusal does', async () => {
    const refused = (code: string) => () => new Reply(409, { error: { code, message: 'x' } })
    const three = [...groups, { id: 'g-3', name: 'Third' }]
    const [out, gone] = [refused('NOT_A_MEMBER'), () => new Reply(204)]
    const kick = (first: Route, second: Route, third: Route) => ({ 'POST /groups/g-1/members/a-1/kick': first, 'POST /groups/g-2/members/a-1/kick': second, 'POST /groups/g-3/members/a-1/kick': third })
    const ticked = (root: HTMLElement) => [...root.querySelectorAll('label')].filter((label) => label.querySelector('input')!.checked).map(text)
    await click(await dialog(KickDialog, { id: 'a-1', name: 'codex-one', groups: three }, kick(out, gone, gone)), '.confirm')
    expect(toasts).toEqual(['Kicked codex-one from “Other”, “Third”'])
    // Out of all of them: that is the answer.
    const none = await dialog(KickDialog, { id: 'a-1', name: 'codex-one', groups }, kick(out, out, out))
    await click(none, '.confirm')
    expect([toasts.length, refusals.splice(0), ticked(none)]).toEqual([1, ['NOT_A_MEMBER'], []])
    const online = await dialog(KickDialog, { id: 'a-1', name: 'codex-one', groups: three }, kick(gone, refused('AGENT_ONLINE'), gone))
    await click(online, '.confirm')
    expect([toasts.at(-1), refusals.splice(0), ticked(online)]).toEqual(['Kicked codex-one from “Group”', ['AGENT_ONLINE'], ['Other', 'Third']])
  })

  it.each([
    ['an agent whose conversation the hub knows', true, 'To use the same session again, it has to ask to join again and you have to approve it again. Then it is back in its earlier private chat, but not in its earlier groups. Its earlier messages are kept.'],
    ['any other', false, 'This cannot be undone. To use the same session again, it has to ask to join again and you have to approve it again. Its earlier messages are kept.'],
  ])('removing says what ends and how it could come back, and reports it: %s', async (_, linked, after) => {
    const root = await dialog(RemoveDialog, { id: 'a-1', name: 'codex-one', groups, linked }, { 'POST /agents/a-1/remove': () => new Reply(204) })
    expect([text(find(root, 'h2')), text(find(root, '.confirm'))]).toEqual(['Remove codex-one?', 'Remove'])
    expect([...root.querySelectorAll('p')].map(text)).toEqual([
      'It leaves every group right away and its key stops working at once: even if it is still online, it can no longer read or send any message.',
      after,
    ])
    await click(root, '.confirm')
    expect(toasts).toEqual(['Removed codex-one'])
  })
})

/* --- the to-do --- */

describe('the to-do', () => {
  /** A server with one to-do, which the test changes as the real one would. */
  function server(first: TodoOut, routes: Record<string, Route> = {}) {
    const state = { todo: first }
    fakeFetch({ 'GET /todo': () => state.todo, 'GET /chats': (): ChatsOut => ({ todo_count: 0, groups: [], directs: [], people: [] }), ...routes })
    return state
  }
  const section = (page: Element, id: string) => find(page, `section[aria-labelledby=t-${id}]`)
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
  const asks: JoinOut[] = [
    join({ id: 'j-1', codes: ['R4W-9XD', 'K7P-42M', 'H3N-6TQ'], requested_at: ago(90_000), expires_at: ago(-28.5 * 60_000) }),
    join({ id: 'j-2', kind: 'create', group: null, new_group_name: 'Docs', codes: ['B2B-2B2', 'C3C-3C3', 'D4D-4D4'], same_network: null, source: '2001:db8:1:2::7', approved_before: true }),
    join({ id: 'j-3', kind: 'recognise', group: null, codes: ['M3N-7QP', 'N4P-8RQ', 'P5Q-9SR'], same_network: false, source: '2001:db8::7', duplicates: 2, approved_before: true }),
  ]

  it('counts what waits, and says so when nothing does', async () => {
    server(todo({ joins: asks.slice(0, 1) }))
    const one = await mount(TodoPage)
    expect([text(find(one, '.pane-head h2')), text(find(one, '.pane-head .small'))]).toEqual(['To-do', '1 thing needs you'])
    expect(find(one, '[role=region]').getAttribute('aria-label')).toBe('To-do: content')

    server(todo({ joins: asks, others_offline_count: 1 }))
    const three = await mount(TodoPage)
    expect(text(find(three, '.pane-head .small'))).toBe('3 things need you')
    expect([...find(three, '.others').children].map(text)).toEqual(['1 other agent that is not yours is offline and is not on your to-do list.', 'See the offline ones in Agents'])

    server(todo({ others_offline_count: 2 }))
    const none = await mount(TodoPage)
    expect([text(find(none, '.pane-head .small')), text(find(none, 'p.card'))]).toEqual([t('common.empty.todo'), 'Nothing needs you right now.'])
    expect(text(find(none, '.others .muted'))).toBe('2 other agents that are not yours are offline and are not on your to-do list.')
  })

  it('a request: whose codes the three are and what a tap does, by its kind', async () => {
    server(todo({ joins: asks }))
    const page = await mount(TodoPage)
    expect(text(find(page, '#t-joins'))).toBe('Waiting for your approval')
    const asked = (id: string) => text(find(page, `#ask-${id}`))
    expect([asked('j-1'), asked('j-2'), asked('j-3')]).toEqual([
      "Which approval code is on claude-one’s screen? Tap that one to let it join.",
      "Which approval code is on claude-one’s screen? Tap that one to let it create the group and join.",
      "Which approval code is on claude-one’s screen? Tap that one to recognize it again.",
    ])
    const box = find(page, '#item-j-1 .code-box')
    expect([box.getAttribute('aria-labelledby'), box.getAttribute('aria-describedby')]).toEqual(['ask-j-1', 'rule-j-1'])
    expect(text(find(page, '#rule-j-1'))).toBe('Only one of them is its code. Tapping either of the other two rejects this request right away.')
    // Each of the three is named by its code alone, in every language.
    const codes = [...box.querySelectorAll('button')]
    expect(codes.map((button) => [text(button), button.getAttribute('aria-label'), button.getAttribute('title')])).toEqual(asks[0]!.codes.map((code) => [code, null, null]))
    const decline = find(page, '#item-j-1 .decline button')
    expect([text(decline), decline.getAttribute('aria-label')]).toEqual(['Reject', 'Reject claude-one'])
    expect(text(find(page, '#item-j-1 .decline .small'))).toBe('If none of the three is on its screen, or you did not tell it to do this, reject.')
    expect(text(find(page, '#item-j-3 > p.small'))).toMatch(/^It says it lost its key, for example because its conversation was compacted\. .* carries on as the same claude-one, and the old key stops working\. .* rejecting changes nothing\.$/)
  })

  it('a request: what the system itself knows, with a caution where one is due', async () => {
    server(todo({ joins: asks }))
    const page = await mount(TodoPage)
    const known = (id: string) => [...find(page, `#item-${id} .known`).querySelectorAll('li')].map((line) => [line.classList.contains('warn'), text(line)])
    expect(find(page, '#item-j-1 .known').getAttribute('aria-label')).toBe('What the system knows')
    expect(known('j-1')).toEqual([
      [false, `Asked ${duration(90_000)} ago, expires in ${duration(28.5 * 60_000)}.`],
      [false, 'On the same network as this browser.'],
      [true, 'You have never approved this agent. Make sure it is the one you just told to join.'],
    ])
    expect(known('j-2').slice(1)).toEqual([
      [false, 'The system cannot tell whether it is on the same network as this browser. It came from 2001:db8:1:2::7.'],
      [false, 'You have approved this agent before.'],
    ])
    expect(known('j-3').slice(1)).toEqual([
      [true, 'Caution: This request comes from a different network. If your agent runs on the same computer or in the same office as this browser, it may not be yours. It came from 2001:db8::7.'],
      [true, "Caution: 2 more requests for the same target are waiting for you. The approval code on your agent’s screen appears in only one of them: tap it there."],
    ])
    expect(text(find(page, '#item-j-3 .known li:last-child strong'))).toBe('Caution:')
    expect(text(find(page, '#item-j-1 .row .muted'))).toBe(`Claude Code: ${joinTarget(asks[0]!)}`)
    // Removed since: that, and not that it was ever approved.
    server(todo({ joins: [join({ id: 'j-5', removed_before: true })] }))
    expect(text(find(await mount(TodoPage), '#item-j-5 .known li.warn'))).toBe('This agent was removed before. Once approved, it is back in its earlier private chat.')
    // Neither address known: nothing to add.
    server(todo({ joins: [{ ...asks[1]!, source: null }] }))
    expect(text(find(await mount(TodoPage), '#item-j-2 .known li:nth-child(2)'))).toBe('The system cannot tell whether it is on the same network as this browser.')
    // The name of the card is what it will be called there: said where that is not its alias.
    server(todo({ joins: [join({ id: 'j-4', agent: { id: 'a-1', name: 'backend-2', brand: 'codex', look: null }, alias: 'backend' })] }))
    const numbered = [...find(await mount(TodoPage), '#item-j-4 .known').querySelectorAll('li')].map(text)
    expect(numbered.at(-1)).toBe('Another agent in that group is already called “backend”, so this one will be called “backend-2” there.')
  })

  it('one more request for the same target is one, in English and in Chinese', async () => {
    server(todo({ joins: [{ ...asks[0]!, duplicates: 1 }] }))
    const page = await mount(TodoPage)
    const line = () => text(find(page, '#item-j-1 .known li:last-child'))
    expect(line()).toBe("Caution: 1 more request for the same target is waiting for you. The approval code on your agent’s screen appears in only one of them: tap it there.")
    await setLocale('zh-TW')
    await nextTick()
    expect(line()).toBe('注意：同一個目標還有 1 個申請在等你。你的 agent 畫面上的確認碼只會出現在其中一個申請裡，請在那一個上面按。')
  })

  const SAVE = 'Now look at its terminal: it may ask once whether it may save its key in your project folder. Allow it this once: in Claude Code choose “Yes”, not the answer that switches to auto mode. Until you answer there, it may not react to messages. If you refuse, tell it to go on waiting for messages.'

  it('the right code: the result line says what was let in, by the kind of request, and that an agent with a new key may ask to save it', async () => {
    const state = server(todo({ joins: asks }), Object.fromEntries(asks.map(({ id }) => [`POST /joins/${id}/approve`, () => new Reply(204)])))
    const page = await mount(TodoPage)
    const done: string[] = []
    for (const { id } of asks) {
      state.todo = todo({ joins: state.todo.joins.filter((item) => item.id !== id) })
      await click(page, `#item-${id} button.code`)
      done.push(text(find(section(page, 'joins'), '[role=status]')))
    }
    // The second asked under a key it has saved long ago.
    expect(done).toEqual([`claude-one joined “Group”. ${SAVE}`, '“Docs” was created and claude-one joined it.', `claude-one was recognized again, and its old key no longer works. ${SAVE}`])
  })

  const AGAIN = 'If this is your agent, have it ask again, then tap the code its screen shows.'
  const STRANGER = 'You did not ask it to join? Then somebody has your connect code: replace your connect code.'
  /** What stands in small print under a notice, and where its link leads. */
  const beneath = (root: Element) => [...root.querySelectorAll('p.small')].map(text)
  const link = (root: Element) => root.querySelector('p.small a')?.getAttribute('href') ?? null

  it('another code: the request is rejected, and the notice says what did not happen, with the tapped code set apart', async () => {
    const wrong = () => new Reply(409, { error: { code: 'WRONG_CODE', message: 'That was not the code on the agent screen.' } })
    const state = server(todo({ joins: asks }), Object.fromEntries(asks.map(({ id }) => [`POST /joins/${id}/approve`, wrong])))
    const page = await mount(TodoPage)
    const notices: string[] = []
    for (const { id } of asks) {
      state.todo = todo({ joins: state.todo.joins.filter((item) => item.id !== id) })
      await click(page, `#item-${id} button.code`)
      notices.push(text(find(page, `#rejected-${id} p.note`)))
    }
    expect(notices).toEqual([
      "This request has been rejected. The code you tapped, R4W-9XD, is not the one on claude-one’s screen, so it did not join.",
      "This request has been rejected. The code you tapped, B2B-2B2, is not the one on claude-one’s screen, so the group was not created and it did not join.",
      "This request has been rejected. The code you tapped, M3N-7QP, is not the one on claude-one’s screen, so it did not get a new key and nothing changed.",
    ])
    const notice = find(page, '#rejected-j-1')
    expect([text(find(notice, 'p.note strong')), text(find(notice, 'p.note .tapped'))]).toEqual(['This request has been rejected.', 'R4W-9XD'])
    // An agent this user never approved asked with the connect code, one approved before without. A lost key needs it too: open.
    expect(asks.map(({ id }) => [id, beneath(find(page, `#rejected-${id}`)), link(find(page, `#rejected-${id}`))])).toEqual([
      ['j-1', [AGAIN, STRANGER], '/me/connect?show=code'],
      ['j-2', [`${AGAIN} If it is not your agent, there is nothing more to do.`], null],
      ['j-3', [`${AGAIN} If it is not your agent, there is nothing more to do.`], null],
    ])
    const understood = find(notice, 'button')
    expect([text(understood), understood.getAttribute('aria-label')]).toEqual(['Got it', "Got it: claude-one’s request was rejected"])
    // Nothing on the page tells which code would have been the agent's.
    expect(said(notice)).not.toMatch(/K7P-42M|H3N-6TQ/)
    // The notice follows a change of language, the code and the name inside it stay.
    await setLocale('zh-TW')
    await nextTick()
    expect(text(find(notice, 'p.note'))).toBe('這個申請已經被拒絕。你按的 R4W-9XD 不是 claude-one 畫面上的確認碼，所以它沒有加入。')
  })

  it('keeps no line and no card that names a lost group, also when the answer comes after the loss', async () => {
    const [wrong, right] = [{ ...asks[0]!, id: 'j-8' }, { ...asks[0]!, id: 'j-9' }]
    const refused = new Reply(409, { error: { code: 'WRONG_CODE', message: 'x' } })
    const state = server(todo({ joins: [wrong, right] }), {
      'POST /joins/j-9/approve': () => new Reply(204),
      'POST /joins/j-8/approve': () => {
        forgetGroup('g-1')
        return refused
      },
    })
    const page = await mount(TodoPage)
    state.todo = todo({ joins: [wrong] })
    await click(page, '#item-j-9 button.code')
    expect(said(page)).toContain('joined “Group”')
    state.todo = todo()
    await click(page, '#item-j-8 button.code')
    expect([page.querySelector('#rejected-j-8'), said(page).includes('Group”')]).toEqual([null, false])
  })

  it('a kind of request this page does not know is still asked about and settled in whole sentences', async () => {
    const odd = { ...asks[0]!, kind: 'merge' as JoinOut['kind'] }
    const state = server(todo({ joins: [odd] }), { 'POST /joins/j-1/approve': () => new Reply(204) })
    const page = await mount(TodoPage)
    expect(text(find(page, '#ask-j-1'))).toBe("Which approval code is on claude-one’s screen? Tap that one to approve its request.")
    state.todo = todo()
    await click(page, '#item-j-1 button.code')
    expect(text(find(section(page, 'joins'), '[role=status]'))).toBe(`Approved claude-one’s request. ${SAVE}`)
  })

  it('rejecting a request, and deciding about an account', async () => {
    const wang = { id: 'u-9', email: 'wang@example.com', display_name: '', status: 'pending' as const, is_admin: false, created_at: '2026-01-01T09:12:00+08:00', last_login_at: null, ways: [], unconfirmed: false, withdrawable: false, picture: null }
    const state = server(todo({ joins: asks.slice(0, 1), users: [wang] }), { 'POST /joins/j-1/reject': () => new Reply(204), 'POST /admin/users/u-9/approve': () => new Reply(204), 'POST /admin/users/u-9/reject': () => new Reply(204) })
    const page = await mount(TodoPage)
    const users = section(page, 'users')
    expect(text(find(users, 'h3'))).toBe('Accounts waiting for approval')
    expect(text(find(users, '.muted'))).toBe(`wang@example.com, requested ${dateTime(wang.created_at)}`)
    expect([...users.querySelectorAll('button')].map((button) => [text(button), button.getAttribute('aria-label')])).toEqual([
      ['Reject', 'Reject account wang@example.com'],
      ['Approve', 'Approve account wang@example.com'],
    ])
    await click(users, 'button:last-child')
    expect(text(find(users, '[role=status]'))).toBe('Approved wang@example.com. They can use Anser now.')
    await click(users, 'button:first-child')
    expect(text(find(users, '[role=status]'))).toBe('Rejected wang@example.com. You can still approve them later under Users.')

    state.todo = todo()
    await click(page, '#item-j-1 .decline button')
    expect(text(find(section(page, 'joins'), '[role=status]'))).toBe("Rejected claude-one’s request.")
  })

  it('a rejected request of an agent nobody approved: under the result line, where the connect code is replaced, until the next action', async () => {
    const joins = [...asks, { ...asks[1]!, id: 'j-4' }]
    const reject = Object.fromEntries(joins.map(({ id }) => [`POST /joins/${id}/reject`, () => new Reply(204)]))
    const state = server(todo({ joins }), { ...reject, 'POST /joins/j-4/approve': () => new Reply(204) })
    const page = await mount(TodoPage)
    const under = async (id: string) => {
      state.todo = todo({ joins: state.todo.joins.filter((item) => item.id !== id) })
      await click(page, `#item-${id} .decline button`)
      const line = find(section(page, 'joins'), '[role=status]')
      // The status line itself is as before: what is read out does not change.
      expect(text(line)).toBe("Rejected claude-one’s request.")
      return [text(line.nextElementSibling), line.nextElementSibling ? link(section(page, 'joins')) : null]
    }
    // None of the cards says so: the decision is about the three codes alone.
    expect(said(page)).not.toContain('connect code')
    expect(await under('j-1')).toEqual([STRANGER, '/me/connect?show=code'])
    await setLocale('zh-TW')
    await nextTick()
    expect(said(section(page, 'joins'))).toContain('不是你叫它加入的？那就是有人拿到了你的連接碼：請更換連接碼。')
    await setLocale('en')
    // An approval is a next action too.
    state.todo = todo({ joins: state.todo.joins.filter((item) => item.id !== 'j-4') })
    await click(page, '#item-j-4 button.code')
    expect(said(section(page, 'joins'))).toContain('“Docs” was created and claude-one joined it.')
    expect(said(section(page, 'joins'))).not.toContain('connect code')
    expect(await under('j-2')).toEqual(['', null])
    expect(await under('j-3')).toEqual(['', null])
  })

  it('groups: resume, a lead that is lost or offline', async () => {
    const paused = group('g-p', { name: 'Nightly', paused: true, pause_reason: 'limit', paused_at: '2026-01-01T00:00:00Z' })
    const lost = group('g-l', { name: 'Weekly' })
    const away = group('g-o', { name: 'Migration', lead: { id: 'a-7', name: 'claude-lead', brand: 'claude-code', look: null }, lead_offline: true })
    const members = [{ ...agent('a-8', { name: 'codex-two' }), is_lead: false }]
    server(todo({ paused_groups: [paused], leaderless_groups: [lost], lead_offline_groups: [away] }), {
      'GET /groups/g-l': () => ({ ...lost, members }),
      'GET /groups/g-o': () => ({ ...away, members }),
      'GET /groups/g-p': () => ({ ...paused, members }),
      'PATCH /groups/g-p': () => new Reply(204),
      'PATCH /groups/g-l': () => new Reply(204),
      'PATCH /groups/g-o': () => new Reply(204),
    })
    const page = await mount(TodoPage)
    const groups = section(page, 'groups')
    const status = () => text(find(groups, '[role=status]'))
    expect(text(find(groups, 'h3'))).toBe('Groups that need a decision')

    const stopped = find(groups, '[id="item-p:g-p"]')
    expect(text(find(stopped, '.small.muted'))).toBe('Agents cannot message each other, but they can still message users and ask questions.')
    const [open, resume] = [find(stopped, 'a'), find(stopped, 'button')]
    expect([text(open), open.getAttribute('aria-label'), text(resume), resume.getAttribute('aria-label')]).toEqual(['Open chat', 'Open chat: “Nightly”', t('common.action.confirmResume'), 'Confirm and resume: “Nightly”'])

    const [leaderless, offline] = [find(groups, '#item-g-l'), find(groups, '#item-g-o')]
    expect(text(find(leaderless, '.small.muted'))).toBe('There is no lead anymore. Choose an agent to be the lead, or decide to have none.')
    expect(text(find(offline, '.small.muted'))).toBe('The lead, claude-lead, is offline. If it stays offline too long, it stops being the lead automatically. You can choose another one now.')
    expect(text(find(leaderless, 'label')).startsWith('New lead')).toBe(true)
    expect([...leaderless.querySelectorAll('option')].slice(0, 2).map(text)).toEqual(['Choose one', 'No lead'])
    expect(find(leaderless, 'button').getAttribute('aria-label')).toBe('Publish the lead of “Weekly”')

    await click(leaderless, 'button')
    expect(text(find(leaderless, '.error'))).toBe('Choose an agent first, or choose “No lead”.')
    const choose = async (item: Element, value: string) => {
      const select = find<HTMLSelectElement>(item, 'select')
      select.value = value
      select.dispatchEvent(new Event('change'))
      await click(item, 'button')
    }
    await choose(leaderless, 'none')
    expect(status()).toBe('“Weekly” has no lead now.')
    await choose(offline, 'a-8')
    expect(status()).toBe('codex-two is now the lead of “Migration”, and the whole group was notified.')

    await click(stopped, 'button')
    expect(status()).toBe('“Nightly” has resumed, and the whole group was notified.')
  })

  it('questions: where each was asked, the way to it, and how one ended that somebody else settled', async () => {
    const asked = question({ id: 'q-1', group: { id: 'g-1', name: 'Group' }, created_at: ago(15.5 * 60_000) })
    const alone = question({ id: 'q-2', agent: { id: 'a-2', name: 'codex-two', brand: 'codex', look: null }, created_at: ago(3.5 * 3_600_000) })
    const ends: Record<string, QuestionOut | null> = {}
    const state = server(todo({ questions: [asked, alone] }), { 'GET /questions/q-1': () => ends['q-1'], 'GET /questions/q-2': () => ends['q-2'], 'POST /questions/q-1/answer': () => new Reply(204) })
    const page = await mount(TodoPage)
    const questions = section(page, 'questions')
    expect(text(find(questions, 'h3'))).toBe(t('common.state.waitingForYou'))
    expect([...questions.querySelectorAll('.item > .row .muted')].map(text)).toEqual([`In “Group”, ${duration(15.5 * 60_000)} ago`, `Private chat, ${duration(3.5 * 3_600_000)} ago`])
    const links = [...questions.querySelectorAll('a.link-btn')]
    expect(links.map((link) => [text(link), link.getAttribute('aria-label')])).toEqual([
      ['View in chat', "View in chat: claude-one’s question"],
      ['View in chat', "View in chat: codex-two’s question"],
    ])

    const said = async (end: QuestionOut | null, gone: QuestionOut): Promise<string> => {
      ends[gone.id] = end
      state.todo = todo({ questions: state.todo.questions.filter((item) => item.id !== gone.id) })
      // As after a hint of the server: the to-do is read again.
      await useChats().loadTodo()
      await settle()
      return text(find(questions, '[role=status]'))
    }
    expect(await said({ ...alone, status: 'expired' }, alone)).toBe("codex-two’s question expired. Nobody answered it.")
    expect(await said({ ...asked, status: 'answered', answered_via: 'cli', answer: 'x' }, asked)).toBe("claude-one’s question was answered in the CLI.")
  })

  it.each([
    [{ status: 'withdrawn' }, 'claude-one withdrew its question.'],
    [{ status: 'closed' }, "claude-one’s question is closed and needs no answer anymore."],
    [{ status: 'answered', answered_via: 'web', answer: 'x' }, "claude-one’s question was answered on the web."],
    [null, "claude-one’s question has ended."],
  ] as [Partial<QuestionOut> | null, string][])('a question that left the to-do (%j) is reported in one sentence', async (end, sentence) => {
    const asked = question({ id: 'q-1', group: { id: 'g-1', name: 'Group' } })
    const state = server(todo({ questions: [asked] }), { 'GET /questions/q-1': () => (end ? { ...asked, ...end } : new Reply(503, {})) })
    const page = await mount(TodoPage)
    state.todo = todo()
    await useChats().loadTodo()
    await settle()
    expect(text(find(page, 'section[aria-labelledby=t-questions] [role=status]'))).toBe(sentence)
  })

  it('a half-filled form that ended stays until it is read; one that was taken although its reply was lost does not', async () => {
    const form = [formQuestion({ question: 'Where?', options: ['staging', 'production'] }), formQuestion({ question: 'Who?', optional: true })]
    const asked = question({ id: 'q-1', text: 'Before I deploy', form, group: { id: 'g-1', name: 'Group' } })
    const answers: FormAnswer[] = [{ picked: ['staging'], own_words: null }, { picked: [], own_words: null }]
    let end: QuestionOut | null = asked
    const state = server(todo({ questions: [asked] }), { 'GET /questions/q-1': () => end ?? new Reply(503, {}) })
    const leaves = async (over: Partial<QuestionOut> | null) => {
      end = over && { ...asked, ...over }
      state.todo = todo()
      await useChats().loadTodo()
      await settle()
    }
    const pick = async () => {
      state.todo = todo({ questions: [asked] })
      await useChats().loadTodo()
      await settle()
      const radio = find<HTMLInputElement>(page, 'input[type=radio]')
      radio.click()
      radio.focus()
      await nextTick()
    }
    const page = await mount(TodoPage)
    const questions = section(page, 'questions')
    await pick()
    await leaves({ status: 'answered', answered_via: 'cli', answers })
    expect(text(find(questions, '.note p'))).toBe('This question has just been answered in the CLI. What you wrote was not sent.')
    expect(text(find(questions, '.mine'))).toBe('1. Where? staging')
    // Said once, by the card: a screen reader would cut one of two off.
    expect(text(find(questions, '[role=status]'))).toBe('')
    // As a page that is opened again.
    find(questions, '.note .actions button:last-child').click()
    await settle()
    expect([questions.querySelector('.note'), useDrafts().written('q-1')]).toEqual([null, false])

    useDrafts().reset()
    await pick()
    await leaves({ status: 'answered', answered_via: 'web', answers })
    // The section went with its last card, and came again.
    const again = section(page, 'questions')
    expect([again.querySelector('.item'), text(find(again, '[role=status]'))]).toEqual([null, 'Answered claude-one.'])
    expect(document.activeElement).toBe(find(again, 'h3'))
  })

  it('a half-filled question whose end cannot be read is said to have ended, and nothing is made up', async () => {
    const asked = question({ id: 'q-1', options: ['Yes', 'No'], group: { id: 'g-1', name: 'Group' } })
    const state = server(todo({ questions: [asked] }), { 'GET /questions/q-1': () => new Reply(503, {}) })
    const page = await mount(TodoPage)
    const questions = section(page, 'questions')
    await type(questions, 'input', 'block them')
    state.todo = todo()
    await useChats().loadTodo()
    await settle()
    expect([text(find(questions, '.tag')), text(find(questions, '.note p')), text(find(questions, '.mine'))]).toEqual(['Ended', 'This question has ended. What you wrote was not sent.', 'block them'])
    // Nothing is left to answer with, also after the notice was read.
    await click(questions, '.note .actions button:last-child')
    expect([questions.querySelector('input'), questions.querySelector('.note'), text(find(questions, '.tag'))]).toEqual([null, null, 'Ended'])
  })

  it('a card that stayed goes with its group, and what was written goes where the group was', async () => {
    const asked = question({ id: 'q-1', text: 'Which port?', group: { id: 'g-1', name: 'Group' } })
    const state = server(todo({ questions: [asked] }), { 'GET /questions/q-1': () => new Reply(404, {}), 'GET /chats': () => ({ todo_count: 0, groups: [], directs: [], people: [] }) })
    const page = await mount(TodoPage)
    await type(section(page, 'questions'), 'input', '8443')
    state.todo = todo()
    await useChats().loadTodo()
    await settle()
    expect(text(page)).toContain('Which port?')
    forgetGroup('g-1')
    await settle()
    expect([text(page).includes('Which port?'), useDrafts().messages.get('lost:g-1')?.text]).toEqual([false, '8443'])
  })

  it('the focus stays in the section when the card it was in is answered and leaves', async () => {
    const asked = question({ id: 'q-1' })
    const state = server(todo({ questions: [asked] }), { 'POST /questions/q-1/answer': () => ((state.todo = todo()), new Reply(204)) })
    const page = await mount(TodoPage)
    const questions = section(page, 'questions')
    await type(questions, 'input', 'yes')
    find(questions, 'form button').focus()
    await click(questions, 'form button')
    await settle()
    expect([questions.querySelector('.item'), text(find(questions, '[role=status]')), document.activeElement]).toEqual([null, 'Answered claude-one.', find(questions, 'h3')])
  })

  it('own offline agents: their groups as a list, and the two ways out named after the agent', async () => {
    const idle = own('a-3', { name: 'claude-docs', owner: person('u-1', 'lin'), presence: 'offline', last_seen_at: ago(3 * 3_600_000), groups: [{ id: 'g-1', name: 'Group', called: 'claude-docs' }, { id: 'g-2', name: 'Other', called: 'claude-docs' }] })
    server(todo({ offline_agents: [idle] }))
    const page = await mount(TodoPage)
    const offline = section(page, 'offline')
    expect(text(find(offline, 'h3'))).toBe('Your offline agents')
    expect(text(find(offline, 'h3 + p'))).toBe('Sessions that have not shown up for a long time. Keep the ones you still use and remove the ones you have closed. Left too long, they also leave their groups automatically.')
    expect(text(find(offline, '.tiny'))).toBe('Group, Other')
    expect([...offline.querySelectorAll('button')].map((button) => [text(button), button.getAttribute('aria-label')])).toEqual([
      ['Kick', 'Kick claude-docs'],
      ['Remove', 'Remove claude-docs'],
    ])
    await click(offline, 'button')
    expect(text(find(page, '[role=dialog] h2'))).toBe('Kick claude-docs?')
  })
})

/* --- the data of an agent --- */

describe('the pane with an agent\'s data', () => {
  async function pane(shown: ReturnType<typeof agent> | null, meta: Record<string, unknown> = {}): Promise<HTMLElement> {
    fakeFetch({})
    useSession().me = lin
    useDirectory().agents = shown ? [shown] : []
    // What may be done is decided by its groups, as this user's list has them.
    useChats().chats = { todo_count: 0, groups: (shown?.groups ?? []).map(({ id, name }) => group(id, { name, public: id === 'g-pub', owner: person('u-2', 'chen') })), directs: [], people: [] }
    return mount(AgentInfoPane, { aid: 'a-1' }, '/agents/a-1/info', meta)
  }
  const hints = (root: Element) => [...root.querySelectorAll('.foot .tiny')].map(text)

  it('an own session: what it is, where it is, and what can be done with it', async () => {
    const root = await pane(agent('a-1', { name: 'codex-one', owner: person('u-1', 'lin'), client_version: '0.180.0', groups: [{ id: 'g-1', name: 'Group', called: 'codex-one' }, { id: 'g-2', name: 'Other', called: 'codex-one' }] }))
    expect([find(root, 'aside').getAttribute('aria-label'), text(find(root, '.pane-head h2'))]).toEqual(['Agent details', 'Agent details'])
    const labels = [...root.querySelectorAll('.facts .tiny')].map(text)
    expect(labels).toEqual(['Agent ID, never changes', t('common.label.cli'), 'User', 'Public agent'])
    expect(text(find(root, '.facts > div:nth-last-child(3)'))).toBe('Userlin (you) lin@example.com')
    expect(text(find(root, '.facts > div:nth-last-child(2)'))).toBe('Public agent NoMake public')
    // How it connects: folded, the last of the facts (tests/unit/agentConnection.test.ts).
    expect([find<HTMLDetailsElement>(root, '.facts > details:last-child').open, text(find(root, '.facts summary'))]).toEqual([false, 'Connection'])
    expect(text(find(root, 'h3'))).toBe('2 groups')
    expect([...root.querySelectorAll('.foot .btn')].map(says)).toEqual(['Kick from group', 'Remove this agent'])
    expect(hints(root)).toEqual([
      'It leaves only the groups you choose and can join again later.',
      'It leaves every group and its key stops working at once. Use this when it was approved by mistake or is out of control.',
    ])
  })

  it('the alias: what one group calls it, a button to take it away, and an answer to every press', async () => {
    let now = agent('a-1', { name: 'backend', own_name: 'codex-one', owner: person('u-1', 'lin'), groups: [{ id: 'g-1', name: 'Group', called: 'backend' }, { id: 'g-2', name: 'Other', called: 'backend-2' }] })
    const root = await pane(now)
    expect([...root.querySelectorAll('.groups li .grow')].map((entry) => [...entry.children].map(text))).toEqual([['Group'], ['Other', 'Called “backend-2” here']])
    let refused: Record<string, unknown> | null = null
    const sent: unknown[] = []
    fakeFetch({
      'PATCH /agents/a-1': (_, body) => {
        sent.push((body as { alias: string | null }).alias)
        if (refused) return new Reply(409, { error: { code: 'NAME_TAKEN', message: 'x', ...refused } })
        const alias = sent.at(-1) as string | null
        now = agent('a-1', { ...now, ...(alias && alias !== 'codex-one' ? { name: alias, own_name: 'codex-one' } : { name: 'codex-one', own_name: null }) })
        return new Reply(204)
      },
      'GET /agents/a-1': () => now,
    })
    const form = () => find(root, '.facts form')
    const button = (label: string) => [...form().querySelectorAll('button')].find((one) => text(one) === label)
    const open = () => click(root, '.facts .in-place')
    await open()
    // Read out with the field: the hint first, then what is wrong.
    const field = find<HTMLInputElement>(form(), 'input')
    const described = () => field.getAttribute('aria-describedby')!.split(' ').map((id) => text(find(form(), `#${id}`)))
    expect(described()[0]).toMatch(/^Everybody who can see this agent, .* still reaches it\. In “Other” the alias has a number behind it: another agent already had this name when it joined\.$/)
    await type(form(), 'input', ' ')
    await click(form(), 'button[type=submit]')
    expect(described()[1]).toBe('Enter an alias. To go back to its own name, choose “Remove alias”.')

    // Taken by an agent of one's own: the way to it.
    refused = { field: 'alias', group: 'Group', agent: 'web', agent_id: 'a-9', way_out: 'remove' }
    await type(form(), 'input', 'web')
    await click(form(), 'button[type=submit]')
    expect([text(find(form(), 'a.link-btn')), find(form(), 'a.link-btn').getAttribute('href')]).toEqual(['See the details of web', '/agents/a-9/info'])
    refused = { field: 'alias', group: 'Group', agent: 'web', agent_id: 'a-9' }
    await click(form(), 'button[type=submit]')
    expect(form().querySelector('a.link-btn')).toBeNull()
    refused = null

    button('Remove alias')!.click()
    await settle()
    await open()
    expect(button('Remove alias')).toBeUndefined()
    for (const name of ['codex-one', 'tester']) {
      await type(form(), 'input', name)
      await click(form(), 'button[type=submit]')
      await settle()
      await open()
    }
    expect(sent).toEqual(['web', 'web', null, 'codex-one', 'tester'])
    expect(toasts).toEqual(['Alias removed. It is called “codex-one” again', 'Nothing changed. It is called “codex-one” anyway', 'The alias is now “tester”'])
  })

  it('a colleague\'s session that is online cannot be kicked out of a public group by others, and says why; out of a private one it never is', async () => {
    const root = await pane(agent('a-1', { name: 'codex-one', owner: person('u-2', 'chen'), groups: [{ id: 'g-pub', name: 'Group', called: 'codex-one' }] }))
    expect(text(find(root, 'h3'))).toBe('1 group')
    expect(text(find(root, '.facts > div:nth-last-child(2)'))).toBe('Userchen chen@example.com')
    // The switch is its user's.
    expect(find(root, '.facts > div:last-child').querySelector('button')).toBeNull()
    expect(root.querySelector('details')).toBeNull()
    expect(find<HTMLButtonElement>(root, '.foot button').disabled).toBe(true)
    expect(hints(root)).toEqual(['It is still online: in a public group only its user and admins can kick it. Once it is offline, anyone can.'])
    const quiet = await pane(agent('a-1', { name: 'codex-one', owner: person('u-2', 'chen'), presence: 'offline' }))
    expect([quiet.querySelector('.foot button'), hints(quiet)]).toEqual([null, []])
  })

  it('a public agent, a session that ended, one in no group, and one that cannot be read', async () => {
    const shared = await pane(agent('a-1', { public: true, owner: person('u-2', 'chen'), groups: [{ id: 'g-pub', name: 'Group', called: 'a-1' }] }), { tab: 'chats' })
    expect(text(find(shared, '.facts > div:last-child'))).toBe('Public agent Yes, everybody can use it')
    expect([text(find(shared, '.foot .btn')), hints(shared)]).toEqual(['See all its messages', ["To add it to a group or take it out of one, go to that group’s details."]])

    const ended = await pane(agent('a-1', { ended: true, groups: [] }))
    expect([text(find(ended, 'h3')), text(find(ended, '.groups li'))]).toEqual([t('common.state.leftAllGroups'), 'This session has left, was kicked or was removed. Its messages are still kept: you can read them here and in search.'])
    // A colleague's: nothing to press.
    expect(ended.querySelector('.foot button')).toBeNull()

    // One's own in no group: its key works until it is removed, and only then nothing is offered any more.
    const own = { owner: person('u-1', 'lin'), ended: true, groups: [] }
    const offered = async (removed: boolean) => [...(await pane(agent('a-1', { ...own, removed }))).querySelectorAll('.foot button')].map(says)
    expect([await offered(false), await offered(true)]).toEqual([['Remove this agent'], []])

    const nowhere = await pane(agent('a-1', { groups: [] }))
    // It may be in one that this user does not see.
    expect([text(find(nowhere, 'h3')), nowhere.querySelector('.groups li')]).toEqual(['No group that you can see', null])

    const unknown = await pane(null)
    expect(text(find(unknown, 'p.facts'))).toBe(t('common.loading'))
    useDirectory().failures.set('a:a-1', 'x')
    await nextTick()
    expect(text(find(unknown, 'p.facts'))).toBe(t('common.empty.data'))
  })
})
