<script setup lang="ts">
/** A part that is folded until it is asked for: the browser's own `<details>`, so keyboard, screen reader and "find on the
    page" know it. A link that leads into it sets `open`. */
import AppIcon from './AppIcon.vue'

const open = defineModel<boolean>('open', { default: false })
defineProps<{ label: string; about?: string }>()
</script>

<template>
  <details :open="open" @toggle="open = ($event.target as HTMLDetailsElement).open">
    <summary>
      <AppIcon name="forward" :size="18" class="turn" />
      <span class="grow wrap"
        ><strong>{{ label }}</strong
        ><span v-if="about" class="small muted about">{{ about }}</span></span
      >
    </summary>
    <div class="stack inside"><slot /></div>
  </details>
</template>

<style scoped>
summary {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 2.75rem;
  color: var(--navy);
  list-style: none;
  cursor: pointer;
}
summary::-webkit-details-marker {
  display: none;
}
.about {
  display: block;
}
.turn {
  transition: transform 0.15s;
}
details[open] > summary > .turn {
  transform: rotate(90deg);
}
.inside {
  padding-top: 0.5rem;
}
</style>
