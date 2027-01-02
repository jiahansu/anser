<script setup lang="ts">
/** Three codes, one of which stands on the screen of whoever asks. Each button is named by its code alone; nothing here singles one out. */
import { useId } from 'vue'
import { t } from '../i18n/index.ts'
import ActionRow from './ActionRow.ts'

defineProps<{ ask: string; codes: string[]; busy?: boolean }>()
defineEmits<{ tap: [code: string] }>()
const id = useId()
</script>

<template>
  <!-- The names of the three buttons are the codes themselves; the group says whose they are and what a tap does. -->
  <div class="code-box" role="group" :aria-labelledby="`ask-${id}`" :aria-describedby="`rule-${id}`">
    <p :id="`ask-${id}`" class="ask">{{ ask }}</p>
    <ActionRow>
      <button v-for="code in codes" :key="code" type="button" class="btn code" :disabled="busy" @click="$emit('tap', code)">
        <span class="join-code">{{ code }}</span>
      </button>
    </ActionRow>
    <p :id="`rule-${id}`" class="small">{{ t('todo.joins.rule') }}</p>
  </div>
</template>

<style scoped>
.code-box {
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
  padding: 0.75rem;
  border-radius: 10px;
  background: var(--gold-tint);
}
.ask {
  font-weight: 700;
  overflow-wrap: anywhere;
}
.code {
  container-type: inline-size;
  /* What it asks for beside the other two. */
  contain-intrinsic-inline-size: 9rem;
  min-height: 3.5rem;
  padding: 0.25rem;
  border: 2px solid var(--navy);
}
.join-code {
  /* On one line even at 200% text on a phone: it is there to be compared. */
  font-size: min(1.625rem, 17cqi);
  white-space: nowrap;
  line-height: 1.3;
  letter-spacing: 0.05em;
}
</style>
