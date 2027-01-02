<script setup lang="ts">
/** One line: how an agent on a computer is. The words say it, the mark repeats it. Where it waits for an answer the line opens
    what tells how to give one (`AnswerHere.vue`, its id is `panel`); a press anywhere on its `.row` does, too. */
import { computed } from 'vue'
import type { Standing } from '../lib/launch.ts'
import AppIcon from './AppIcon.vue'

const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{ standing: Standing; panel?: string }>()
const opens = computed(() => !!props.standing.waits && !!props.panel)
const toggle = computed(() => (opens.value ? { type: 'button', 'aria-expanded': open.value, 'aria-controls': props.panel, onClick: () => (open.value = !open.value) } : {}))
</script>

<template>
  <component :is="opens ? 'button' : 'span'" class="state" :class="standing.kind" v-bind="toggle"
    ><span class="dot" aria-hidden="true" /><span>{{ standing.text }}</span
    ><AppIcon v-if="opens" name="forward" :size="16" class="turn"
  /></component>
</template>

<style scoped>
.state {
  display: inline-flex;
  align-items: baseline;
  gap: 0.375rem;
  font-size: 0.8125rem;
  overflow-wrap: anywhere;
}
/* As high as a finger needs; the line stays where it is. */
button.state {
  padding: 0.75rem 0;
  margin: -0.75rem 0;
  border: 0;
  background: none;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
button.state::after {
  content: '';
  position: absolute;
  inset: 0;
}
.turn {
  flex: none;
  align-self: center;
  transition: transform 0.15s;
}
[aria-expanded='true'] > .turn {
  transform: rotate(90deg);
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
