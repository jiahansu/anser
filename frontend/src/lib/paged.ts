import { ref, watch, type Ref } from 'vue'
import { errorText } from '../api/client.ts'
import type { List } from '../api/types.ts'
import { locale } from '../i18n/index.ts'
import { current, onLost, onSight } from './lost.ts'

export interface Paged<T> {
  items: Ref<T[]>
  next: Ref<string | null>
  loading: Ref<boolean>
  loaded: Ref<boolean>
  error: Ref<string>
  reload(): Promise<void>
  more(): Promise<void>
  clear(): void
}

/** A list read page by page. An answer that a newer request has overtaken is dropped. `groupOf`: the id of the group an entry is
    from, where it shows one: it goes with the group, and the list is read again when others come into sight. */
export function usePaged<T>(fetchPage: (before: string | null) => Promise<List<T>>, groupOf?: (item: T) => string | undefined): Paged<T> {
  const items = ref([]) as Ref<T[]>
  const next = ref<string | null>(null)
  const loading = ref(false)
  const loaded = ref(false)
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
  if (groupOf) {
    onLost((gid) => (items.value = items.value.filter((item) => groupOf(item) !== gid)))
    onSight(() => void ((loaded.value || loading.value) && load(null)))
  }
  let turn = 0

  async function load(before: string | null): Promise<void> {
    const mine = ++turn
    loading.value = true
    error.value = ''
    try {
      const page = await current(() => fetchPage(before))
      if (mine !== turn) return
      items.value = before ? [...items.value, ...page.items] : page.items
      next.value = page.next
      loaded.value = true
    } catch (reason) {
      if (mine !== turn) return
      failure = reason
      error.value = errorText(reason)
    } finally {
      if (mine === turn) loading.value = false
    }
  }

  return {
    items,
    next,
    loading,
    loaded,
    error,
    reload: () => load(null),
    more: () => (next.value && !loading.value ? load(next.value) : Promise.resolve()),
    clear() {
      turn++
      items.value = []
      next.value = null
      loading.value = loaded.value = false
      error.value = ''
    },
  }
}
