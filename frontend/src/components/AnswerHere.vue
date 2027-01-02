<script setup lang="ts">
/** How to answer what a CLI asks on a computer: no answer goes through the hub. */
import type { Brand } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { openLine } from '../lib/launch.ts'
import CopyButton from './CopyButton.vue'

/** `what`: the agent's id, or that of its start while it has not joined. Null: its user opened it, and the launcher has no window of it. */
defineProps<{ what: string | null; brand: Brand | null; waits: string }>()
/** The others come before the conversation is there, so a phone does not see it yet. */
const ON_PHONE = ['permission', 'question']
</script>

<template>
  <div class="ways">
    <p v-if="brand === 'claude-code' && ON_PHONE.includes(waits)" class="small">{{ t('computer.answer.phone') }}</p>
    <p class="small">{{ t(what ? 'computer.answer.here' : 'computer.answer.own') }}</p>
    <div v-if="what" class="beside told">
      <code class="code grow">{{ openLine(what) }}</code>
      <CopyButton small :text="openLine(what)" :what="t('computer.answer.copy')" />
    </div>
  </div>
</template>

<style scoped>
.ways {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  padding: 0.25rem 0 0.5rem;
}
/* The line of one agent fits a phone. */
.code {
  padding-inline: 0.625rem;
  font-size: 0.8125rem;
}
</style>
