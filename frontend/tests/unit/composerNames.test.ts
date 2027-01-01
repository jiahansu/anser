/** The message box and the names picked in it: what is sent after the text was changed, undone and put elsewhere. */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import type { GroupDetail, MemberOut, MeOut, Nameable, UserRef } from '../../src/api/types.ts'
import MessageComposer from '../../src/components/MessageComposer.vue'
import { i18n } from '../../src/i18n/index.ts'
import { lose } from '../../src/lib/lost.ts'
import { MOST } from '../../src/lib/people.ts'
import { useDirectory } from '../../src/stores/directory.ts'
import { useDrafts } from '../../src/stores/drafts.ts'
import { useSession } from '../../src/stores/session.ts'
import { agent, fakeFetch, group, message, person, Reply, type Route } from './samples.ts'

const ME = { id: 'u-1', email: 'lin@example.com', display_name: 'lin', status: 'active' } as MeOut
const among = (people: UserRef[], members: MemberOut[] = [], over: Partial<GroupDetail> = {}): GroupDetail =>
  ({ ...group('g-1'), public: false, members, owner_writable: false, announcement: null, people, guests: null, invited: [], ...over }) as unknown as GroupDetail
const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

const open: (() => void)[] = []
beforeEach(() => {
  setActivePinia(createPinia())
  useSession().me = ME
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
})
afterEach(() => {
  for (const close of open.splice(0)) close()
  vi.unstubAllGlobals()
})

/** What a person does in the box. */
function write(props: Record<string, unknown>, routes: Record<string, Route> = {}) {
  const sent: { text: string; mentions: string[] }[] = []
  const reply: Route = (_url, body) => (sent.push(body as never), message())
  fakeFetch({ 'POST /groups/g-1/messages': reply, 'POST /people/u-2/direct': reply, ...routes })
  const root = document.createElement('div')
  document.body.append(root)
  const app = createApp(MessageComposer, props).use(i18n)
  app.mount(root)
  open.push(() => (app.unmount(), root.remove()))
  const box = root.querySelector('textarea')!
  box.focus()
  const put = async (text: string, inputType = 'insertText', caret = text.length) => {
    box.value = text
    box.setSelectionRange(caret, caret)
    box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType }))
    await nextTick()
  }
  const options = () => [...root.querySelectorAll<HTMLElement>('[role=option]')]
  return {
    box,
    put,
    offered: () => options().map((one) => one.querySelector('strong')!.textContent),
    pick: async (k: number) => (options()[k]!.click(), await nextTick(), await nextTick()),
    send: async () => (root.querySelector('form')!.dispatchEvent(new Event('submit')), await wait(5), sent.at(-1)),
  }
}

it('sends whom was picked last of two with one name, whatever is undone or typed after', async () => {
  for (const later of ['historyUndo', 'insertFromComposition']) {
    const it = write({ threadKey: `g:${later}`, group: among([person('u-5', 'chen'), person('u-6', 'chen')]) })
    await it.put('@')
    await it.pick(0)
    await it.put('@chen look')
    await it.put('@che look', 'deleteContentBackward', 4)
    await it.pick(1)
    expect(it.box.value).toBe('@chen look')
    await it.put('@chen lookx')
    await it.put('@chen look', later)
    expect((await it.send())!.mentions).toEqual(['u-6'])
  }
})

it('takes a person who stands in the list and in an answer of the hub for one', async () => {
  const directory = useDirectory()
  directory.people = [person('u-9', 'ann'), ...Array.from({ length: MOST - 1 }, (_, k) => person(`u-1${k}`, `p${k}`))]
  const it = write({ threadKey: 'g:g-1', group: among([], [], { public: true }) }, { 'GET /people': () => ({ items: [person('u-9', 'ann')], next: null }) })
  await it.put('@ann')
  await wait(260)
  expect(directory.met.size).toBe(1)
  await it.pick(0)
  await it.put(' hello', 'deleteByCut', 0)
  await it.put(' hello @ann', 'insertFromPaste')
  expect((await it.send())!.mentions).toEqual(['u-9'])
})

const beside = (over: Partial<Nameable>): Nameable => ({ groups: [], agents: [], people: [], everybody: false, ...over })

it('offers in a private chat neither of the two, also where everybody can be called', async () => {
  useDirectory().people = [person('u-1', 'lin'), person('u-2', 'bob'), person('u-3', 'cat')]
  const it = write({ threadKey: 'p:u-2', person: { id: 'u-2', name: 'bob' } }, { 'GET /people/u-2/direct/names': () => beside({ everybody: true }) })
  await it.put('@')
  await wait(5)
  expect(it.offered()).toEqual(['cat'])
})

it('asks the hub for more at once where a name stands already when the list opens', async () => {
  useDirectory().people = Array.from({ length: MOST }, (_, k) => person(`u-1${k}`, `p${k}`))
  const it = write({ threadKey: 'p:u-2', person: { id: 'u-2', name: 'bob' } }, { 'GET /people/u-2/direct/names': () => beside({ everybody: true }), 'GET /people': () => ({ items: [person('u-9', 'zed')], next: null }) })
  await it.put('@zed')
  await wait(260)
  expect(it.offered()).toEqual(['zed'])
})

it('forgets the names of a private chat with a group that is lost', async () => {
  let away = false
  const names: Route = () => (away ? new Reply(503, {}) : beside({ agents: [{ ...agent('a-7'), name: 'hidden' }] }))
  const it = write({ threadKey: 'p:u-2', person: { id: 'u-2', name: 'bob' } }, { 'GET /people/u-2/direct/names': names })
  await it.put('@')
  await wait(5)
  expect(it.offered()).toEqual(['hidden'])
  away = true
  lose('g-1')
  await nextTick()
  expect(it.offered()).toEqual([])
  await it.put('')
  await it.put('@')
  await wait(5)
  expect(it.offered()).toEqual([])
  expect(useDrafts().message('p:u-2').text).toBe('@')
})

it('takes the rest of a name after a key that could not be stopped, and only after that', async () => {
  const it = write({ threadKey: 'g:g-1', group: among([person('u-5', 'Ann Lee')]) })
  const name = '@Ann Lee'
  const again = async () => {
    await it.put('')
    await it.put('@')
    await it.pick(0)
    expect(it.box.value).toBe(`${name} `)
  }
  /** As a phone does it: told of before, but not to be stopped. */
  const lose = async (text: string, at: number, inputType: string, caret = text.length) => {
    it.box.setSelectionRange(at, at)
    it.box.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: false, inputType }))
    await it.put(text, inputType, caret)
  }
  await again()
  await lose('@Ann Lee', 9, 'deleteContentBackward')
  expect(it.box.value).toBe(name)
  await lose('@Ann Le', 8, 'deleteContentBackward')
  expect(it.box.value).toBe('')
  // From the middle, and with words behind it.
  await again()
  await it.put(`${name} hello`)
  await lose('@Ann ee hello', 5, 'deleteContentForward', 5)
  expect(it.box.value).toBe(' hello')
  // The keyboard puts another word in its place: that is no deletion.
  await again()
  await it.put(name)
  await lose('@Ann Li', 8, 'insertCompositionText')
  expect(it.box.value).toBe('@Ann Li')
})
