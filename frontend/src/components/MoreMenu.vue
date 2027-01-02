<script setup lang="ts">
/** What is seldom done with one entry of a list, behind "⋯" at the end of its row. What waits for a decision stays a button.
    `icon`: another picture, where one press leads to a choice of ways (`NewAgentButton.vue`). */
import { onBeforeUnmount, ref, useId } from 'vue'
import { useMenu } from '../lib/menu.ts'
import AppIcon, { type IconName } from './AppIcon.vue'

/** `name`: the whole of what it does and to whom, for a screen reader; it holds the words of `label`. */
const props = defineProps<{ label: string; disabled?: boolean; icon?: IconName; size?: number; items: { label: string; name: string; danger?: boolean; run: () => unknown }[] }>()
/** Open, or about to be: until it is closed its row must stay where it is, for the browser closes a menu that is moved. */
const emit = defineEmits<{ hold: [on: boolean] }>()
const id = useId()
const button = ref<HTMLElement>()
const menu = ref<HTMLElement>()
const { open, show, close, onBefore, onToggle, onKey } = useMenu(button, menu, { count: () => props.items.length, end: true })
const opens = (event: Event) => (event as ToggleEvent).newState === 'open'
function before(event: Event): void {
  onBefore(event)
  // At once: another menu that closes with this press tells so later.
  if (opens(event)) emit('hold', true)
}
function toggled(event: Event): void {
  onToggle(event)
  if (!opens(event)) emit('hold', false)
}
onBeforeUnmount(() => emit('hold', false))
function choose(run: () => unknown): void {
  // First: a dialog brings the focus back to where it was.
  close()
  run()
}
</script>

<template>
  <div class="more">
    <button ref="button" type="button" class="btn icon-only" :class="{ plain: !icon }" :disabled="disabled" :popovertarget="id" :aria-label="label" :title="label" aria-haspopup="menu" :aria-expanded="open" @keydown.down.prevent="show">
      <AppIcon v-if="icon" :name="icon" :size="size" />
      <AppIcon v-else name="more" :size="24" :weight="3.4" />
    </button>
    <div :id="id" ref="menu" class="pop-menu" popover role="menu" :aria-label="label" @beforetoggle="before" @toggle="toggled" @keydown="onKey">
      <button v-for="item in items" :key="item.label" type="button" class="option" :class="{ danger: item.danger }" role="menuitem" tabindex="-1" :aria-label="item.name" @click="choose(item.run)">
        {{ item.label }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.more {
  flex: none;
}
.btn[aria-expanded='true'] {
  background: var(--tint);
}
.pop-menu {
  min-width: min(11rem, 50vw);
}
.option {
  padding-inline: 0.75rem;
  color: var(--navy);
  font-weight: 700;
}
.option.danger {
  color: var(--danger);
}
</style>
