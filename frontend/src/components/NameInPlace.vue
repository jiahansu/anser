<script setup lang="ts">
/** A name that is changed where it stands: a press on it makes it a field. Enter or "Save" saves; Esc or "Cancel" leaves it as
    it was. Leaving the field does neither: a new name is told to every agent of a group. */
import { nextTick, ref, useId } from 'vue'
import { t } from '../i18n/index.ts'
import { MAX_NAME, useNaming, type Naming } from '../lib/naming.ts'
import ActionRow from './ActionRow.ts'
import AppIcon from './AppIcon.vue'

/** `action`: what a press does, with the name in it. */
const props = defineProps<Naming & { shown: string; action: string }>()
const editing = ref(false)
const opener = ref<HTMLElement>()
const id = useId()
const field = ref<HTMLInputElement>()
const { name, warning, busy, problem, error, way, begin, submit, finish } = useNaming(props, field, () => void close())

async function edit(): Promise<void> {
  begin()
  editing.value = true
  await nextTick()
  field.value?.select()
}
async function close(): Promise<void> {
  editing.value = false
  await nextTick()
  opener.value?.focus()
}
function onEscape(event: KeyboardEvent): void {
  // Esc that ends the composing of a character is not meant for the name.
  if (event.isComposing || event.keyCode === 229 || busy.value) return
  void close()
}
</script>

<template>
  <form v-if="editing" class="stack" novalidate @submit.prevent="submit" @keydown.esc="onEscape">
    <label class="field">
      {{ label }}
      <input
        ref="field"
        v-model="name"
        class="input"
        type="text"
        :maxlength="MAX_NAME"
        autocomplete="off"
        enterkeyhint="done"
        :aria-invalid="problem?.ofName ? 'true' : undefined"
        :aria-describedby="`${id}-hint ${id}-note`"
      />
    </label>
    <p :id="`${id}-note`" class="error small" role="alert">{{ error }}</p>
    <RouterLink v-if="way" :to="way.to" class="link-btn way">{{ way.label }}</RouterLink>
    <p v-if="warning" class="small note" role="status">{{ warning }}</p>
    <p :id="`${id}-hint`" class="tiny muted">{{ hint }}</p>
    <ActionRow decision>
      <button type="button" class="btn" :disabled="busy" @click="close">{{ t('common.action.cancel') }}</button>
      <button type="submit" class="btn primary" :disabled="busy">{{ t('common.action.save') }}</button>
    </ActionRow>
    <!-- Not in the row: one tap does it, and beside or under "Cancel" it would be hit by mistake. -->
    <button v-if="away" type="button" class="btn danger" :disabled="busy" @click="finish(away.run)">{{ away.label }}</button>
  </form>
  <button v-else ref="opener" type="button" class="in-place" :aria-label="action" @click="edit">
    <strong class="wrap">{{ shown }}</strong><AppIcon name="pencil" :size="17" />
  </button>
</template>

<style scoped>
.stack {
  gap: 0.5rem;
}
.error:empty {
  display: none;
}
.stack > .danger {
  margin-top: 0.375rem;
}
</style>
