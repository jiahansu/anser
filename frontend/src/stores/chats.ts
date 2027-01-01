import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { ApiError, errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { AgentLook, Brand, ChatsOut, TodoOut, UserRef } from '../api/types.ts'
import { byName, locale, t } from '../i18n/index.ts'
import { coalesce } from '../lib/coalesce.ts'
import type { Face } from '../lib/faces.ts'
import { preview, todoCount } from '../lib/format.ts'
import type { GroupLook } from '../lib/groupLook.ts'
import { current, sightChanged } from '../lib/lost.ts'
import { isShared, sought } from '../lib/sought.ts'
import { useDirectory } from './directory.ts'
import { useThreads } from './threads.ts'

export interface ChatEntry {
  key: string
  to: string
  name: string
  /** Last four characters of the id, for a group whose name another group has too. */
  twin: string
  /** The e-mail address of a person whose name somebody else in the list has too. */
  address: string
  /** Set for a group. */
  look: GroupLook | null
  /** Set for a private chat with an agent. */
  brand: Brand | null
  worn: AgentLook | null
  /** Set for one with a person. */
  person: UserRef | null
  public: boolean
  /** A group that everybody sees: marked, for a private one is the rule. */
  open: boolean
  time: string | null
  /** For `FaceText`. */
  last: (faces?: Face[]) => string
  unread: number
  /** Somebody called this user by name in what is unread. */
  mentioned: boolean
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
  /** Left the list: deleted, or lost. Each is asked, with every load, until the hub has said which. */
  const unsettled = new Set<string>()
  async function settle(id: string): Promise<void> {
    try {
      await useDirectory().loadGroup(id)
    } catch (reason) {
      if (!(reason instanceof ApiError && reason.status === 404)) return
    }
    unsettled.delete(id)
  }
  const load = coalesce(async () => {
    const now = await fetched(() => current(api.chats), () => chats.value)
    const before = chats.value?.groups
    const missing = (from: { id: string }[], id: string) => !from.some((group) => group.id === id)
    for (const { id } of before ?? []) if (missing(now.groups, id)) unsettled.add(id)
    chats.value = now
    for (const { id } of now.groups) unsettled.delete(id)
    for (const id of unsettled) void settle(id)
    if (before && now.groups.some(({ id }) => missing(before, id))) sightChanged()
    for (const { id, owner, public: open } of now.groups) {
      const old = before?.find((group) => group.id === id)
      if (old && (old.public !== open || old.owner?.id !== owner?.id)) void useThreads().refreshFiles(id).catch(() => {})
    }
  })
  const loadTodo = coalesce(async () => void (todo.value = await fetched(() => current(api.todo), () => todo.value)))

  const count = computed(() => (todo.value ? todoCount(todo.value) : (chats.value?.todo_count ?? 0)))

  const same = (a: string, b: string) => sought(a) === sought(b)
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
      address: '',
      look: group,
      brand: null,
      worn: null,
      person: null,
      public: false,
      open: group.public,
      time: group.last_message?.created_at ?? null,
      last: (faces?: Face[]) => (group.last_message ? preview(group.last_message, false, faces) : group.member_count ? t('common.empty.messages') : t('common.empty.members')),
      unread: group.unread,
      mentioned: !!group.mentioned,
      paused: group.paused,
    }))
    const directs = chats.value.directs.map(({ agent, last_message, unread }) => ({
      key: `d:${agent.id}`,
      to: `/a/${agent.id}`,
      name: agent.name,
      twin: '',
      address: '',
      look: null,
      brand: agent.brand,
      worn: agent.look,
      person: null,
      public: agent.public,
      open: false,
      time: last_message.created_at,
      last: (faces?: Face[]) => preview(last_message, true, faces),
      unread,
      mentioned: false,
      paused: false,
    }))
    const people = chats.value.people.map(({ person, last_message, unread }) => ({
      key: `p:${person.id}`,
      to: `/p/${person.id}`,
      name: person.name,
      twin: '',
      address: isShared(person, chats.value!.people) ? person.email : '',
      look: null,
      brand: null,
      worn: null,
      person,
      public: false,
      open: false,
      time: last_message.created_at,
      last: (faces?: Face[]) => preview(last_message, true, faces),
      unread,
      mentioned: false,
      paused: false,
    }))
    const at = (entry: ChatEntry) => (entry.time ? Date.parse(entry.time) : 0)
    return [...groups, ...directs, ...people].sort((a, b) => at(b) - at(a) || byName(a.name, b.name))
  })

  function clearUnread(key: string): void {
    const { groups = [], directs = [], people = [] } = chats.value ?? {}
    const target = groups.find(({ id }) => `g:${id}` === key) ?? directs.find(({ agent }) => `d:${agent.id}` === key) ?? people.find(({ person }) => `p:${person.id}` === key)
    if (!target) return
    target.unread = 0
    if ('mentioned' in target) target.mentioned = null
  }

  /** Only `forgetGroup` calls this. */
  function lose(gid: string): void {
    if (last.value === `/g/${gid}`) last.value = ''
    if (chats.value) chats.value.groups = chats.value.groups.filter((group) => group.id !== gid)
    const list = todo.value
    if (!list) return
    for (const item of list.offline_agents) item.groups = item.groups.filter(({ id }) => id !== gid)
    list.joins = list.joins.filter(({ group }) => group?.id !== gid)
    list.invites = list.invites.filter(({ group }) => group.id !== gid)
    list.questions = list.questions.filter(({ group }) => group?.id !== gid)
    for (const key of ['paused_groups', 'leaderless_groups', 'lead_offline_groups'] as const) list[key] = list[key].filter(({ id }) => id !== gid) as never
  }

  function reset(): void {
    chats.value = null
    todo.value = null
    error.value = ''
    last.value = ''
    unsettled.clear()
  }

  return { chats, todo, error, last, count, entries, twin, label, look, taken, load, loadTodo, clearUnread, lose, reset }
})
