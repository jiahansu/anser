<script setup lang="ts">
import { onScopeDispose, ref } from 'vue'
import { t } from '../i18n/index.ts'
import { announce } from '../lib/a11y.ts'
import { copyText } from '../lib/clipboard.ts'
import { toast } from '../lib/toast.ts'
import AppIcon from './AppIcon.vue'

/** `what`: what is copied, as it follows the verb in the language in use (in Chinese with its own space or colon,
    in English a noun phrase without one). `small`: an icon right behind the value, where copying is not what the page is for. */
const props = defineProps<{ text: string; what: string; small?: boolean }>()
const state = ref<'idle' | 'done' | 'failed'>('idle')
/** What is seen, and the name that holds it unbroken with the object after it. */
const LABEL = { idle: 'components.copy.idle', done: 'components.copy.done', failed: 'components.copy.failed' } as const
const NAMED = { idle: 'components.copy.what.idle', done: 'components.copy.what.done', failed: 'components.copy.what.failed' } as const
const ICON = { idle: 'copy', done: 'check', failed: 'close' } as const
let timer: ReturnType<typeof setTimeout> | undefined

async function copy(): Promise<void> {
  state.value = (await copyText(props.text)) ? 'done' : 'failed'
  const said = t(NAMED[state.value], { what: props.what })
  // A cross alone says too little to somebody who sees it; the toast is read out too.
  if (props.small && state.value === 'failed') void toast(said)
  else announce(said)
  clearTimeout(timer)
  timer = setTimeout(() => (state.value = 'idle'), 3000)
}
onScopeDispose(() => clearTimeout(timer))
</script>

<template>
  <button v-if="small" type="button" class="btn plain icon-only" :class="state" :aria-label="t(NAMED[state], { what })" :title="t(NAMED[state], { what })" @click="copy">
    <AppIcon :name="ICON[state]" :size="20" />
  </button>
  <button v-else type="button" class="btn word" :data-done="t('components.copy.done')" :aria-label="t(NAMED[state], { what })" @click="copy">{{ t(LABEL[state]) }}</button>
</template>

<style scoped>
/* As wide as after the press from the start: neither the column it stands in nor a row of actions moves then. */
.word {
  flex-direction: column;
  gap: 0;
}
.word::after {
  content: attr(data-done);
  height: 0;
  overflow: hidden;
  visibility: hidden;
}
.btn.icon-only.done {
  color: var(--ok);
}
.btn.icon-only.failed {
  color: var(--danger);
}
</style>
