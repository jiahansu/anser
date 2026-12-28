<script setup lang="ts">
import { onScopeDispose, ref } from 'vue'
import { t } from '../i18n/index.ts'
import { announce } from '../lib/a11y.ts'
import { copyText } from '../lib/clipboard.ts'

/** `what`: what is copied, as it follows the verb in the language in use (in Chinese with its own space or colon,
    in English a noun phrase without one). */
const props = defineProps<{ text: string; what: string }>()
const state = ref<'idle' | 'done' | 'failed'>('idle')
/** What is seen, and the name that holds it unbroken with the object after it. */
const LABEL = { idle: 'components.copy.idle', done: 'components.copy.done', failed: 'components.copy.failed' } as const
const NAMED = { idle: 'components.copy.what.idle', done: 'components.copy.what.done', failed: 'components.copy.what.failed' } as const
let timer: ReturnType<typeof setTimeout> | undefined

async function copy(): Promise<void> {
  state.value = (await copyText(props.text)) ? 'done' : 'failed'
  announce(t(NAMED[state.value], { what: props.what }))
  clearTimeout(timer)
  timer = setTimeout(() => (state.value = 'idle'), 3000)
}
onScopeDispose(() => clearTimeout(timer))
</script>

<template>
  <button type="button" class="btn" :data-done="t('components.copy.done')" :aria-label="t(NAMED[state], { what })" @click="copy">{{ t(LABEL[state]) }}</button>
</template>

<style scoped>
/* As wide as after the press from the start: neither the column it stands in nor a row of actions moves then. */
.btn {
  flex-direction: column;
  gap: 0;
}
.btn::after {
  content: attr(data-done);
  height: 0;
  overflow: hidden;
  visibility: hidden;
}
</style>
