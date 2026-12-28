<script setup lang="ts">
/** One name to type in a dialog of its own: create a group, rename an always-on agent. */
import { computed, ref, watch } from 'vue'
import { t } from '../i18n/index.ts'
import { MAX_NAME, useNaming, type Naming } from '../lib/naming.ts'
import ActionRow from './ActionRow.ts'
import AppDialog from './AppDialog.vue'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<Naming & { title: string; action: string }>()
/** `done`: closed after `run` went through, and off the screen: the moment to go somewhere else. */
const emit = defineEmits<{ done: [] }>()
defineSlots<{ default?(props: { typed: string }): unknown }>()
let succeeded = false
function onClosed(): void {
  if (succeeded) emit('done')
  succeeded = false
}
const field = ref<HTMLInputElement>()
const { name, warning, busy, problem, error, way, begin, settle, submit, finish } = useNaming(props, field, () => {
  succeeded = true
  open.value = false
})
/** The rule every name follows, after what the caller has to say about this one. */
const note = computed(() => {
  const rule = t('components.name.rule', { n: MAX_NAME })
  return props.hint ? t('common.sentences', { first: props.hint, second: rule }) : rule
})
watch(open, (now) => {
  if (now) succeeded = false
  if (now) begin()
  else settle()
})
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
          :maxlength="MAX_NAME"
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
