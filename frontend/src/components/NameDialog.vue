<script setup lang="ts">
/** One name to type: create or rename a group, an agent's alias. */
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { ApiError, errorText } from '../api/client.ts'
import { t } from '../i18n/index.ts'
import ActionRow from './ActionRow.ts'
import AppDialog from './AppDialog.vue'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{
  title: string
  label: string
  action: string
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
}>()
/** `done`: closed after `run` went through, and off the screen: the moment to go somewhere else. */
const emit = defineEmits<{ done: [] }>()
/** Section 2: names of groups and agents. */
const MAX = 40
defineSlots<{ default?(props: { typed: string }): unknown }>()
let succeeded = false
function onClosed(): void {
  if (succeeded) emit('done')
  succeeded = false
}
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
const field = ref<HTMLInputElement>()
/** About the name ⇒ beside its field and back to it: with more to choose below, it may be out of sight. */
async function refuse(text: () => string, ofName: boolean): Promise<void> {
  problem.value = { text, ofName }
  if (!ofName) return
  await nextTick()
  field.value?.focus()
}
/** The rule every name follows, after what the caller has to say about this one. */
const note = computed(() => {
  const rule = t('components.name.rule', { n: MAX })
  return props.hint ? t('common.sentences', { first: props.hint, second: rule }) : rule
})
watch(open, (now) => {
  if (now) succeeded = false
  if (now) name.value = props.initial ?? ''
  if (now) held.value = null
  problem.value = refusal.value = null
})

async function submit(): Promise<void> {
  const text = name.value.trim()
  if (busy.value) return
  if (!text) {
    refusal.value = null
    return refuse(() => props.missing ?? t('components.name.missing', { label: props.label }), true)
  }
  await finish(() => props.run(text))
}
/** The fields of the requests that send this name. */
const NAMES: unknown[] = ['name', 'alias']
async function finish(run: () => Promise<unknown>): Promise<void> {
  if (busy.value) return
  held.value = warning.value
  busy.value = true
  problem.value = refusal.value = null
  try {
    await run()
    succeeded = true
    open.value = false
  } catch (reason) {
    refusal.value = reason
    held.value = null
    void refuse(() => errorText(reason), reason instanceof ApiError && NAMES.includes(reason.detail.field))
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AppDialog v-model:open="open" :title="title" @closed="onClosed">
    <form class="stack" novalidate @submit.prevent="submit">
      <label class="field">
        {{ label }}
        <input
          ref="field"
          v-model="name"
          class="input"
          type="text"
          :maxlength="MAX"
          autocomplete="off"
          :aria-invalid="problem?.ofName ? 'true' : undefined"
          aria-describedby="name-dialog-hint name-dialog-note"
        />
      </label>
      <p id="name-dialog-note" class="error" role="alert">{{ problem?.ofName ? error : '' }}</p>
      <RouterLink v-if="way" :to="way.to" class="link-btn way" @click="open = false">{{ way.label }}</RouterLink>
      <p id="name-dialog-hint" class="small muted">{{ note }}</p>
      <p v-if="warning" class="small note" role="status">{{ warning }}</p>
      <!-- More to choose for what gets the name. -->
      <slot :typed="name.trim()" />
      <div class="dialog-foot">
        <p class="error" role="alert">{{ problem?.ofName ? '' : error }}</p>
        <ActionRow decision>
          <button type="button" class="btn" @click="open = false">{{ t('common.action.cancel') }}</button>
          <button type="submit" class="btn primary" :disabled="busy">{{ action }}</button>
        </ActionRow>
      </div>
      <!-- Not in the row: one tap does it, and beside or under "Cancel" it would be hit by mistake. -->
      <button v-if="away" type="button" class="btn danger" :disabled="busy" @click="finish(away.run)">{{ away.label }}</button>
    </form>
  </AppDialog>
</template>

<style scoped>
.error:empty {
  display: none;
}
</style>
