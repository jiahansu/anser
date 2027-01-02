<script setup lang="ts">
/** One line: how an agent on a computer is. The words say it, the mark repeats it. */
import type { Standing } from '../lib/launch.ts'

defineProps<{ standing: Standing }>()
</script>

<template>
  <span class="state" :class="standing.kind"><span class="dot" aria-hidden="true" />{{ standing.text }}</span>
</template>

<style scoped>
.state {
  display: inline-flex;
  align-items: baseline;
  gap: 0.375rem;
  font-size: 0.8125rem;
  overflow-wrap: anywhere;
}
.dot {
  flex: none;
  width: 0.625rem;
  height: 0.625rem;
  box-sizing: border-box;
  border: 2px solid var(--off);
  border-radius: 50%;
}
.back .dot {
  border-color: var(--ok);
  background: var(--ok);
}
.busy .dot {
  border-color: var(--ok);
}
.you {
  font-weight: 700;
}
.you .dot {
  border-color: var(--gold-edge);
  background: var(--gold);
}
@media (prefers-reduced-motion: no-preference) {
  .busy .dot {
    animation: wait 1.2s ease-in-out infinite alternate;
  }
}
@keyframes wait {
  to {
    opacity: 0.25;
  }
}
</style>
