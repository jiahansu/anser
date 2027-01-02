<script setup lang="ts">
/** What an agent is for, written by its own user where it stands: a press on it makes it a field. One paragraph: Enter or "Save"
    saves, Esc or "Cancel" leaves it as it was. An empty field: none. */
import { computed, nextTick, ref, useId } from 'vue'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { AgentOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { isLong } from '../lib/purpose.ts'
import ActionRow from './ActionRow.ts'
import AppIcon from './AppIcon.vue'

const props = defineProps<{ agent: Pick<AgentOut, 'id' | 'purpose'> }>()
const emit = defineEmits<{ saved: [] }>()
const id = useId()
const editing = ref(false)
const text = ref('')
const busy = ref(false)
const refusal = ref<unknown>(null)
const long = computed(() => isLong(text.value))
const error = computed(() => (long.value ? t('errors.INVALID_INPUT.purpose') : refusal.value ? errorText(refusal.value) : ''))
const shown = computed(() => props.agent.purpose ?? t('agentInfo.purpose.none'))
const opener = ref<HTMLElement>()
const field = ref<HTMLTextAreaElement>()

async function edit(): Promise<void> {
  text.value = props.agent.purpose ?? ''
  refusal.value = null
  editing.value = true
  await nextTick()
  field.value?.focus()
}
async function close(): Promise<void> {
  editing.value = false
  await nextTick()
  opener.value?.focus()
}
/** Enter and Esc that end the composing of a character are not meant for the field. */
const composing = (event: KeyboardEvent) => event.isComposing || event.keyCode === 229
function onKey(event: KeyboardEvent): void {
  if (composing(event) || busy.value) return
  if (event.key === 'Escape') void close()
  else if (event.key === 'Enter') {
    event.preventDefault()
    void save()
  }
}
async function save(): Promise<void> {
  if (busy.value) return
  if (long.value) return field.value?.focus()
  busy.value = true
  refusal.value = null
  try {
    await api.setPurpose(props.agent.id, text.value.trim() || null)
    emit('saved')
    await close()
  } catch (reason) {
    refusal.value = reason
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <form v-if="editing" class="stack" novalidate @submit.prevent="save" @keydown="onKey">
    <textarea
      ref="field"
      v-model="text"
      class="input"
      rows="3"
      autocomplete="off"
      enterkeyhint="done"
      :aria-label="t('agentInfo.purpose.label')"
      :aria-invalid="long ? 'true' : undefined"
      :aria-describedby="`${id}-note`"
    ></textarea>
    <p :id="`${id}-note`" class="error small" role="alert">{{ error }}</p>
    <ActionRow decision>
      <button type="button" class="btn" :disabled="busy" @click="close">{{ t('common.action.cancel') }}</button>
      <button type="submit" class="btn primary" :disabled="busy">{{ t('common.action.save') }}</button>
    </ActionRow>
  </form>
  <button v-else ref="opener" type="button" class="in-place" :aria-label="t('agentInfo.purpose.changeAria', { text: shown })" @click="edit">
    <span class="wrap" :class="{ muted: !agent.purpose }">{{ shown }}</span><AppIcon name="pencil" :size="17" />
  </button>
</template>

<style scoped>
.stack {
  gap: 0.5rem;
  /* The ring of the field clears the label. */
  margin-top: 0.375rem;
}
.error:empty {
  display: none;
}
</style>
