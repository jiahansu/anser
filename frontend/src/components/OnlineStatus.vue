<script setup lang="ts">
import type { AgentOut } from '../api/types.ts'
import { useNow } from '../lib/clock.ts'
import { presence } from '../lib/format.ts'

defineProps<{ agent: Pick<AgentOut, 'presence' | 'last_seen_at'> }>()
const now = useNow()
</script>

<template>
  <span class="presence"><span class="dot" :class="agent.presence" aria-hidden="true" />{{ presence(agent, now) }}</span>
</template>

<style scoped>
.presence {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  font-size: 0.8125rem;
}
/* The words carry the state; the dot only repeats it: full, ring, grey ring. */
.dot {
  flex: none;
  width: 0.625rem;
  height: 0.625rem;
  box-sizing: border-box;
  border: 2px solid var(--off);
  border-radius: 50%;
}
.dot.idle {
  border-color: var(--ok);
}
.dot.listening {
  border-color: var(--ok);
  background: var(--ok);
}
</style>
