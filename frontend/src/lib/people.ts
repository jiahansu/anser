/** The people somebody can write to in private, by what is typed. */
import { computed, onScopeDispose, shallowRef, watch, type ComputedRef } from 'vue'
import { api } from '../api/index.ts'
import type { UserRef } from '../api/types.ts'
import { byName } from '../i18n/index.ts'
import { useDirectory } from '../stores/directory.ts'
import { sought } from './sought.ts'

/** As many as the hub gives at once. With fewer everybody is in the list, and nothing more is asked. */
export const MOST = 200
const PAUSE_MS = 200

/** `needle`: `sought`. */
const isNamed = ({ name, email }: UserRef, needle: string) => [name, email].some((text) => sought(text).includes(needle))

export interface Found {
  people: ComputedRef<UserRef[]>
  /** As many as the hub gives: there may be more. */
  cut: ComputedRef<boolean>
  /** The hub is asked, for more than the list has; until it answers the list's own are in `people`. */
  waits: ComputedRef<boolean>
  failure: ComputedRef<unknown>
  retry: () => void
}
/** `needle`: `sought`; empty: all of them. The list is the directory's: whoever uses this has it read. */
export function usePeople(needle: () => string): Found {
  const directory = useDirectory()
  const answer = shallowRef<{ asked: string; users: UserRef[] } | null>(null)
  const failed = shallowRef<unknown>(null)
  const more = computed(() => (directory.people?.length ?? 0) >= MOST)
  const open = computed(() => more.value && !!needle() && answer.value?.asked !== needle())
  let timer: ReturnType<typeof setTimeout> | undefined
  async function ask(): Promise<void> {
    const asked = needle()
    failed.value = null
    try {
      const { items } = await api.writablePeople(asked)
      for (const user of items) directory.met.set(user.id, user)
      if (needle() === asked) answer.value = { asked, users: items }
    } catch (reason) {
      if (needle() === asked) failed.value = reason
    }
  }
  watch(
    [needle, more, () => directory.people],
    ([asked, many]) => {
      clearTimeout(timer)
      failed.value = null
      if (asked && many) timer = setTimeout(() => void ask(), PAUSE_MS)
    },
    { immediate: true },
  )
  onScopeDispose(() => clearTimeout(timer))
  const people = computed(() => {
    const asked = needle()
    const found = more.value && asked && !open.value ? answer.value!.users : (directory.people ?? []).filter((user) => isNamed(user, asked))
    return [...found].sort((a, b) => byName(a.name, b.name))
  })
  return {
    people,
    cut: computed(() => people.value.length >= MOST),
    waits: computed(() => open.value && !failed.value),
    failure: computed(() => (open.value ? failed.value : null)),
    retry: () => void ask(),
  }
}
