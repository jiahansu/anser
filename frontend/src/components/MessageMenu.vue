<script setup lang="ts">
/** What can be done with one message: one menu for the whole conversation, at the pointer, the finger or the message
    (`lib/press.ts`). The browser would close a popover of its own kind when the mouse button or the finger that opened it is
    lifted, so this one closes itself. */
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import type { MessageOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { copyText } from '../lib/clipboard.ts'
import { answerable, copiedText } from '../lib/format.ts'
import { useMenu, type Spot } from '../lib/menu.ts'
import { toast } from '../lib/toast.ts'
import AppIcon, { type IconName } from './AppIcon.vue'

/** `writable`: a reply can be sent from here. */
const props = defineProps<{ writable?: boolean }>()
const emit = defineEmits<{ reply: [message: MessageOut]; select: [message: MessageOut] }>()

const opener = ref<HTMLElement>()
const menu = ref<HTMLElement>()
const of = ref<MessageOut>()
const spot: Spot = { left: 0, top: 0, bottom: 0 }
/** Where text cannot be selected with a mouse. */
const byHand = ref(false)

interface Item {
  icon: IconName
  label: string
  run: () => unknown
}
const items = computed(() => {
  const message = of.value
  if (!message) return []
  const all: Item[] = []
  if (props.writable && answerable(message)) all.push({ icon: 'reply', label: t('messages.menu.reply'), run: () => emit('reply', message) })
  if (copiedText(message)) {
    all.push({ icon: 'copy', label: t('components.copy.idle'), run: () => copy(message) })
    if (byHand.value) all.push({ icon: 'select', label: t('messages.menu.select'), run: () => emit('select', message) })
  }
  return all
})
const { open: shown, show, close, onBefore, onToggle, onKey } = useMenu(opener, menu, { count: () => items.value.length, spot: () => spot })

async function open(message: MessageOut, from: HTMLElement, at: Spot, held: boolean): Promise<void> {
  leave()
  Object.assign(spot, at)
  opener.value = from
  byHand.value = held
  of.value = message
  await nextTick()
  if (!items.value.length) return
  show()
  for (const name of AWAY) addEventListener(name, onAway, true)
}
async function copy(message: MessageOut): Promise<void> {
  const what = t('messages.copyWhat')
  void toast((await copyText(copiedText(message))) ? t('components.copy.what.done', { what }) : t('components.copy.what.failed', { what }))
}

const AWAY = ['pointerdown', 'wheel', 'keydown'] as const
function onAway(event: Event): void {
  // Gone with the Tab key: this is for something else.
  if (!menu.value?.matches(':popover-open')) return leave()
  if (event instanceof KeyboardEvent) {
    if (event.key !== 'Escape') return
    // Of this menu alone, not of what else ends with it.
    event.preventDefault()
    event.stopPropagation()
    end()
  } else if (!menu.value?.contains(event.target as Node)) leave()
}
function leave(): void {
  for (const name of AWAY) removeEventListener(name, onAway, true)
  if (menu.value?.matches(':popover-open')) menu.value.hidePopover()
}
function end(): void {
  close()
  leave()
}
function choose(run: () => unknown): void {
  // First: what comes then takes the focus.
  end()
  run()
}
onBeforeUnmount(leave)
defineExpose({ open, of: computed(() => (shown.value ? of.value?.id : undefined)) })
</script>

<template>
  <div ref="menu" class="pop-menu message-menu" popover="manual" role="menu" :aria-label="t('messages.menu.open')" @beforetoggle="onBefore" @toggle="onToggle" @keydown="onKey">
    <button v-for="{ icon, label, run } in items" :key="icon" type="button" class="option" role="menuitem" tabindex="-1" @click="choose(run)">
      <AppIcon :name="icon" :size="20" />{{ label }}
    </button>
  </div>
</template>

<style scoped>
.message-menu {
  min-width: 9.5rem;
}
.option {
  gap: 0.75rem;
  padding-inline: 0.75rem;
  color: var(--navy);
  font-weight: 700;
}
</style>
