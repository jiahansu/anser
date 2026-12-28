<script setup lang="ts">
/** One step of a setup: its sentence, what is copied, and the button for that. What is copied and not read by most (whole
    files, words for Hermes) is folded. */
import type { ConnectStep } from '../api/types.ts'
import { stepTitle } from '../i18n/connect.ts'
import { t } from '../i18n/index.ts'
import CopyButton from './CopyButton.vue'
import FoldBox from './FoldBox.vue'

defineProps<{ step: ConnectStep }>()
const FOLDED: readonly ConnectStep['kind'][] = ['hermes_script', 'hermes_persona', 'hermes_cron', 'hermes_tools']
</script>

<template>
  <div class="rows step">
    <div class="has-acts">
      <p class="wrap">{{ stepTitle(step) }}</p>
      <CopyButton :text="step.text" :what="t('connect.add.copyStep', { title: stepTitle(step) })" />
    </div>
    <FoldBox v-if="FOLDED.includes(step.kind)" :label="t('connect.add.show')">
      <pre class="code">{{ step.text }}</pre>
    </FoldBox>
    <pre v-else class="code">{{ step.text }}</pre>
  </div>
</template>

<style scoped>
.step {
  row-gap: 0.375rem;
}
</style>
