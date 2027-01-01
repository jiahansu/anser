/** Who is marked in the list behind "@" while people still arrive from the hub. */
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import type { GroupDetail } from '../../src/api/types.ts'
import MentionList from '../../src/components/MentionList.vue'
import { i18n } from '../../src/i18n/index.ts'
import { useDirectory } from '../../src/stores/directory.ts'
import { agent, person } from './samples.ts'

beforeEach(() => setActivePinia(createPinia()))

it('marks the first one, whoever comes before it, and keeps one that was chosen', async () => {
  // jsdom has none.
  const seen = (Element.prototype.scrollIntoView = vi.fn())
  const directory = useDirectory()
  directory.people = []
  const group = { public: true, members: [agent('software-dev'), agent('zwa')], people: null } as unknown as GroupDetail
  const list = ref<{ move: (step: number) => void }>()
  const root = document.createElement('div')
  createApp(() => h(MentionList, { ref: list, id: 'l', group, query: 'wa', making: false })).use(i18n).mount(root)
  const marked = () => root.querySelector('[aria-selected=true] strong')!.textContent
  expect(marked()).toBe('software-dev')
  directory.people = [person('u-3', 'wang')]
  await nextTick()
  expect(marked()).toBe('wang')
  list.value!.move(1)
  await nextTick()
  expect(marked()).toBe('software-dev')
  seen.mockClear()
  directory.people = [person('u-3', 'wang'), person('u-4', 'wade')]
  await nextTick()
  await nextTick()
  expect(marked()).toBe('software-dev')
  expect(seen).toHaveBeenCalled()
})
