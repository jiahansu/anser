<script setup lang="ts">
/** The option that makes a new agent public (contract section 2, "Public agents"). Off until somebody ticks it. */
import { useId } from 'vue'
import { t } from '../i18n/index.ts'

const on = defineModel<boolean>({ required: true })
defineProps<{ about: string }>()
const aboutId = useId()
</script>

<template>
  <div>
    <label class="check"><input v-model="on" type="checkbox" :aria-describedby="aboutId" />{{ t('connect.box.label') }}</label>
    <p :id="aboutId" class="small muted">{{ about }}</p>
  </div>
</template>

<style scoped>
/* Its sentence belongs to it: under the words, not under the box. */
p {
  padding-left: 2rem;
}
</style>
