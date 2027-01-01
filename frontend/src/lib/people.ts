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

/** `needle`: `sought`; empty: all of them. The list is the directory's: whoever uses this has it read. */
export function usePeople(needle: () => string): ComputedRef<UserRef[]> {
  const directory = useDirectory()
  const answer = shallowRef<{ asked: string; users: UserRef[] }>({ asked: '', users: [] })
  const more = computed(() => (directory.people?.length ?? 0) >= MOST)
  let timer: ReturnType<typeof setTimeout> | undefined
  watch([needle, more, () => directory.people], ([asked, many]) => {
    clearTimeout(timer)
    if (!asked || !many) return
    // A failure leaves what the list has.
    timer = setTimeout(async () => {
      const found = await api.writablePeople(asked).catch(() => null)
      if (found && needle() === asked) answer.value = { asked, users: found.items }
    }, PAUSE_MS)
  })
  onScopeDispose(() => clearTimeout(timer))
  return computed(() => {
    const asked = needle()
    const { users } = answer.value
    const found = more.value && asked && answer.value.asked === asked ? users : (directory.people ?? []).filter((user) => isNamed(user, asked))
    return [...found].sort((a, b) => byName(a.name, b.name))
  })
}
