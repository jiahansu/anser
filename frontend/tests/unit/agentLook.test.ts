/** What an agent is seen by: the mark of its CLI, an icon or a picture, in the avatar, the dialog and the mock. */
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive } from 'vue'
import { seed } from '../../mock/seed.ts'
import type { AgentLook, AgentOut, Brand } from '../../src/api/types.ts'
import AppAvatar from '../../src/components/AppAvatar.vue'
import GroupIconDialog from '../../src/components/GroupIconDialog.vue'
import { i18n } from '../../src/i18n/index.ts'
import { useDirectory } from '../../src/stores/directory.ts'
import { agent, fakeFetch, person } from './samples.ts'

/** Ionic draws the frame of a dialog, jsdom does not. */
vi.mock('../../src/components/AppDialog.vue', async () => {
  const vue = await import('vue')
  return { default: vue.defineComponent({ props: { open: Boolean, title: String }, setup: (props, { slots }) => () => (props.open ? vue.h('section', [vue.h('h2', props.title), slots.default?.()]) : null) }) }
})

const look = (over: Partial<AgentLook>): AgentLook => ({ icon: null, color: null, picture: null, ...over })
function drawn(worn: AgentLook | null, more: object = {}) {
  const root = document.createElement('div')
  createApp(() => h(AppAvatar, { brand: 'codex' as Brand, worn, ...more })).use(i18n).mount(root)
  return root
}

describe('the avatar of an agent', () => {
  it('is the mark of its CLI, an icon on a tile, or a picture before that mark', () => {
    const plain = drawn(null).querySelector('.avatar')!
    expect([plain.querySelectorAll('.mark svg').length, plain.querySelector('img')]).toEqual([1, null])
    const icon = drawn(look({ icon: 'rocket', color: 'navy' })).querySelector<HTMLElement>('.avatar')!
    expect([icon.querySelector('.mark'), icon.querySelectorAll('path').length, icon.style.background]).toEqual([null, 1, 'var(--navy-raised)'])
    const own = drawn(look({ picture: '/api/agents/a-1/pictures/x' })).querySelector('.avatar')!
    expect([own.querySelector('img')!.getAttribute('src'), own.querySelectorAll('.mark svg').length]).toEqual(['/api/agents/a-1/pictures/x', 1])
    // Read out and shown as before: which CLI it is, in a circle.
    for (const one of [plain, icon, own]) expect([one.getAttribute('role'), one.getAttribute('aria-label'), one.className.includes('group')]).toEqual(['img', 'Codex', false])
  })

  it('shows the mark for an icon of a later version, and for a picture that does not come', async () => {
    expect(drawn(look({ icon: 'whale', color: 'ultraviolet' })).querySelector('.mark')).not.toBeNull()
    const root = drawn(look({ picture: '/api/agents/a-1/pictures/y' }))
    root.querySelector('img')!.dispatchEvent(new Event('error'))
    await nextTick()
    expect([root.querySelector('img'), root.querySelectorAll('.mark svg').length]).toEqual([null, 1])
  })

  it('keeps whose agent it is at the corner', () => {
    const root = drawn(look({ icon: 'rocket', color: 'slate' }), { owner: person('u-2', 'chen') })
    expect([root.querySelectorAll('.held > .avatar.agent.drawn').length, root.querySelectorAll('.held > .corner.user').length]).toEqual([1, 1])
  })
})

describe('the dialog', () => {
  async function dialog(worn: AgentLook | null) {
    const sent: unknown[] = []
    fakeFetch({ 'PATCH /agents/a-1': (_url, body) => void sent.push(body) })
    const state = reactive({ open: false, agent: agent('a-1', { look: worn }) as AgentOut })
    const root = document.createElement('div')
    const saved = vi.fn()
    createApp(() => h(GroupIconDialog, { open: state.open, 'onUpdate:open': (open: boolean) => (state.open = open), agent: state.agent, onSaved: saved })).use(createPinia()).use(i18n).mount(root)
    state.open = true
    await nextTick()
    const choose = async (label: string) => {
      const radio = [...root.querySelectorAll<HTMLInputElement>('input[type=radio]')].find((one) => one.getAttribute('aria-label') === label)!
      radio.checked = true
      radio.dispatchEvent(new Event('change'))
      await nextTick()
    }
    const save = async () => {
      root.querySelector('form')!.dispatchEvent(new Event('submit'))
      await vi.waitFor(() => expect(state.open).toBe(false))
      return sent
    }
    const checked = () => [...root.querySelectorAll<HTMLInputElement>('input[type=radio]:checked')].map((one) => one.getAttribute('aria-label'))
    return { root, choose, save, checked, saved }
  }

  it('sends an icon with its colour, and nothing for what stayed', async () => {
    const one = await dialog(null)
    expect([one.root.querySelector('h2')!.textContent, one.checked()]).toEqual(['更換頭像', ['淺灰藍', 'CLI 圖示']])
    await one.choose('火箭')
    expect(await one.save()).toEqual([{ icon: 'rocket', color: 'slate' }])
    expect(one.saved).toHaveBeenCalledWith(false)
    // The colour belongs to an icon: alone it is no choice.
    const two = await dialog(null)
    await two.choose('深藍')
    expect(await two.save()).toEqual([])
    const three = await dialog(look({ icon: 'rocket', color: 'navy' }))
    expect(three.checked()).toEqual(['深藍', '火箭'])
    await three.choose('白色')
    expect(await three.save()).toEqual([{ color: 'white' }])
  })

  it('leaves what a later version stored, until something else is chosen in its place', async () => {
    const one = await dialog(look({ icon: 'rocket', color: 'ultraviolet' }))
    await one.choose('書本')
    expect(await one.save()).toEqual([{ icon: 'book' }])
    const two = await dialog(look({ icon: 'whale', color: 'navy' }))
    await two.choose('白色')
    expect(await two.save()).toEqual([{ color: 'white' }])
  })

  it('goes back to the mark of the CLI, from a picture too', async () => {
    const one = await dialog(look({ picture: '/api/agents/a-1/pictures/x' }))
    expect(one.checked()).toEqual(['淺灰藍', '上傳的圖片'])
    await one.choose('CLI 圖示')
    expect(await one.save()).toEqual([{ icon: null }])
    // The hub may still know a colour from before the picture: the one that is shown goes along.
    const two = await dialog(look({ picture: '/api/agents/a-1/pictures/x' }))
    await two.choose('書本')
    expect(await two.save()).toEqual([{ icon: 'book', color: 'slate' }])
  })
})

describe('beside what it wrote before', () => {
  beforeEach(() => setActivePinia(createPinia()))
  it('it wears what it wears now, and of one that is not seen what the hub says', () => {
    const directory = useDirectory()
    const said = look({ icon: 'rocket', color: 'navy' })
    expect(directory.worn({ id: 'a-1', look: said })).toEqual(said)
    directory.agents = [agent('a-1')]
    expect(directory.worn({ id: 'a-1', look: said })).toBeNull()
    expect(directory.worn({ id: null, look: null })).toBeNull()
  })
})

describe('the mock, as the hub', () => {
  it('lets its own user alone choose, and shows it to who sees the agent', () => {
    const world = seed()
    const mine = world.agents.find((one) => one.approved && !one.removed && one.kind === 'session' && !world.user(one.owner).is_admin)!
    const boss = world.users.find((user) => user.is_admin && user.status === 'active')!.id
    const code = (act: () => void) => {
      try {
        act()
      } catch (reason) {
        return (reason as { code: string }).code
      }
      return 'done'
    }
    if (world.seesAgent(mine, boss)) expect(code(() => world.setAgentLook(boss, mine.id, { icon: 'rocket' }))).toBe('FORBIDDEN')
    world.dressAgent(mine.name, 'hills')
    const address = world.agentOut(mine, mine.owner).look!.picture!
    expect(world.agentPicture(mine.owner, mine.id, address.split('/').at(-1)!).length).toBeGreaterThan(100)
    world.setAgentLook(mine.owner, mine.id, { color: 'navy' })
    expect(world.agentOut(mine, mine.owner).look!.picture).toBe(address)
    world.dressAgent(mine.name, 'rocket')
    expect(world.agentOut(mine, mine.owner).look).toEqual(look({ icon: 'rocket', color: 'navy' }))
    world.setAgentLook(mine.owner, mine.id, { icon: null })
    expect(world.agentOut(mine, mine.owner).look).toBeNull()
  })
})
