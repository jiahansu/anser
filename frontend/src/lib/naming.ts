/** One name to type, in a dialog (`NameDialog.vue`) or where it stands (`NameInPlace.vue`): what is wrong with it, what is only
    warned of, and the request. */
import { computed, nextTick, ref, shallowRef, type Ref } from 'vue'
import { ApiError, errorText } from '../api/client.ts'
import { t } from '../i18n/index.ts'

/** Section 2: names of groups and agents. No `maxlength` of a field: that counts an emoji as two and more, and cuts it in the middle. */
export const MAX_NAME = 40
/** The fields of the requests that send this name. */
const NAMES: unknown[] = ['name', 'alias']

export interface Naming {
  label: string
  hint?: string
  /** What is said when nothing was typed. Without it the sentence is put together from `label`. */
  missing?: string
  initial?: string
  /** A second button: to have no such name any more. An empty field stays a mistake. */
  away?: { label: string; run: () => Promise<unknown> }
  /** Where a refusal can be settled: a link under it. */
  next?: (reason: unknown) => { to: string; label: string } | null
  /** A warning about the name as typed, such as "already in use"; it does not stop the action. */
  warn?: (name: string) => string
  run: (name: string) => Promise<unknown>
}

/** `done`: after `run` or `away.run` went through. */
export function useNaming(props: Readonly<Naming>, field: Ref<HTMLInputElement | undefined>, done: () => void) {
  const name = ref('')
  /** The warning as it stood at the press: afterwards the list knows the new name, and `warn` would call it taken. */
  const held = ref<string | null>(null)
  const warning = computed(() => {
    if (held.value !== null) return held.value
    const text = name.value.trim()
    return text && text !== (props.initial ?? '') ? (props.warn?.(text) ?? '') : ''
  })
  const busy = ref(false)
  /** What is wrong, worded when shown, so that the sentence is in the language in use. */
  const problem = shallowRef<{ text: () => string; ofName: boolean } | null>(null)
  const error = computed(() => problem.value?.text() ?? '')
  const refusal = shallowRef<unknown>(null)
  const way = computed(() => (refusal.value ? (props.next?.(refusal.value) ?? null) : null))
  /** About the name ⇒ beside its field and back to it: with more to choose below, it may be out of sight. */
  async function refuse(text: () => string, ofName: boolean): Promise<void> {
    problem.value = { text, ofName }
    if (!ofName) return
    await nextTick()
    field.value?.focus()
  }
  const settle = () => void (problem.value = refusal.value = null)
  function begin(): void {
    name.value = props.initial ?? ''
    held.value = null
    settle()
  }

  async function submit(): Promise<void> {
    const text = name.value.trim()
    if (busy.value) return
    if (!text) {
      refusal.value = null
      return refuse(() => props.missing ?? t('components.name.missing', { label: props.label }), true)
    }
    await finish(() => props.run(text))
  }
  async function finish(run: () => Promise<unknown>): Promise<void> {
    if (busy.value) return
    held.value = warning.value
    busy.value = true
    settle()
    try {
      await run()
      done()
    } catch (reason) {
      refusal.value = reason
      held.value = null
      void refuse(() => errorText(reason), reason instanceof ApiError && NAMES.includes(reason.detail.field))
    } finally {
      busy.value = false
    }
  }
  return { name, warning, busy, problem, error, way, begin, settle, submit, finish }
}
