import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { Brand, ChatsOut, TodoOut } from '../api/types.ts'
import { byName, locale, t } from '../i18n/index.ts'
import { coalesce } from '../lib/coalesce.ts'
import { preview, todoCount } from '../lib/format.ts'
import type { GroupLook } from '../lib/groupLook.ts'

export interface ChatEntry {
  key: string
  to: string
  name: string
  /** Last four characters of the id, for a group whose name another group has too. */
  twin: string
  /** Set for a group. */
  look: GroupLook | null
  /** Set for a private chat. */
  brand: Brand | null
  public: boolean
  time: string | null
  last: string
  unread: number
  paused: boolean
}

/** Left column and to-do: both are shown on every screen. */
export const useChats = defineStore('chats', () => {
  const chats = ref<ChatsOut | null>(null)
  const todo = ref<TodoOut | null>(null)
  /** Why the left column is empty: set only while there is nothing to show instead. */
  const error = ref('')
  /** What `error` words: kept, so that the sentence follows a change of language. */
  let failure: unknown = null
  watch(
    locale,
    () => {
      if (error.value) error.value = errorText(failure)
    },
    { flush: 'sync' },
  )
  /** Path of the chat to come back to with the chats tab. */
  const last = ref('')

  async function fetched<T>(run: () => Promise<T>, have: () => unknown): Promise<T> {
    try {
      const value = await run()
      error.value = ''
      return value
    } catch (reason) {
      if (!have()) {
        failure = reason
        error.value = errorText(reason)
      }
      throw reason
    }
  }
  const load = coalesce(async () => void (chats.value = await fetched(api.chats, () => chats.value)))
  const loadTodo = coalesce(async () => void (todo.value = await fetched(api.todo, () => todo.value)))

  const count = computed(() => (todo.value ? todoCount(todo.value) : (chats.value?.todo_count ?? 0)))

  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
  /** Duplicate names are allowed: the end of the id tells such groups apart. Empty when the name is the only one. */
  function twin(group: { id: string; name: string }): string {
    return chats.value?.groups.some((other) => other.id !== group.id && same(other.name, group.name)) ? group.id.slice(-4) : ''
  }
  const label = (group: { id: string; name: string }) => (twin(group) ? t('status.group.twin', { name: group.name, twin: twin(group) }) : group.name)
  /** For a reference, which has no icon: every group that is not deleted is in this list. */
  const look = (group: { id: string; name: string }): GroupLook => chats.value?.groups.find((item) => item.id === group.id) ?? { name: group.name, icon: null, color: 'slate' }
  const taken = (name: string, but = '') => !!chats.value?.groups.some((group) => group.id !== but && same(group.name, name))

  const entries = computed<ChatEntry[]>(() => {
    if (!chats.value) return []
    const groups = chats.value.groups.map((group) => ({
      key: `g:${group.id}`,
      to: `/g/${group.id}`,
      name: group.name,
      twin: twin(group),
      look: group,
      brand: null,
      public: false,
      time: group.last_message?.created_at ?? null,
      last: group.last_message ? preview(group.last_message) : group.member_count ? t('common.empty.messages') : t('common.empty.members'),
      unread: group.unread,
      paused: group.paused,
    }))
    const directs = chats.value.directs.map(({ agent, last_message, unread }) => ({
      key: `d:${agent.id}`,
      to: `/a/${agent.id}`,
      name: agent.name,
      twin: '',
      look: null,
      brand: agent.brand,
      public: agent.public,
      time: last_message.created_at,
      last: preview(last_message, true),
      unread,
      paused: false,
    }))
    const at = (entry: ChatEntry) => (entry.time ? Date.parse(entry.time) : 0)
    return [...groups, ...directs].sort((a, b) => at(b) - at(a) || byName(a.name, b.name))
  })

  function clearUnread(key: string): void {
    const target = key.startsWith('g:')
      ? chats.value?.groups.find((group) => `g:${group.id}` === key)
      : chats.value?.directs.find((direct) => `d:${direct.agent.id}` === key)
    if (target) target.unread = 0
  }

  function reset(): void {
    chats.value = null
    todo.value = null
    error.value = ''
    last.value = ''
  }

  return { chats, todo, error, last, count, entries, twin, label, look, taken, load, loadTodo, clearUnread, reset }
})
