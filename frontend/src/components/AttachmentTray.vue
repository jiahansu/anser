<script setup lang="ts">
/** The files attached to the next message: taken out again before it is sent; how far they are while it is. */
import { computed, nextTick, ref } from 'vue'
import { t } from '../i18n/index.ts'
import { fileSize } from '../lib/format.ts'
import { hasThumb } from '../lib/pictures.ts'
import { useOutbox, type Attachment } from '../stores/outbox.ts'
import type { ThreadKey } from '../stores/threads.ts'
import AppIcon from './AppIcon.vue'
import StillPicture from './StillPicture.vue'

const props = defineProps<{ threadKey: ThreadKey }>()
/** Taken out by hand: none is left. */
const emit = defineEmits<{ emptied: [] }>()
const outbox = useOutbox()
const parcel = computed(() => outbox.parcel(props.threadKey))
const list = ref<HTMLElement>()
/** Of these the browser could not draw what their type promises. */
const undrawn = ref(new Set<number>())
const percent = computed(() => {
  const { items } = parcel.value
  return Math.floor((100 * items.reduce((sum, item) => sum + item.sent, 0)) / Math.max(1, items.reduce((sum, item) => sum + item.file.size, 0)))
})

async function remove(item: Attachment): Promise<void> {
  const at = parcel.value.items.indexOf(item)
  outbox.remove(props.threadKey, item)
  // At once: this list is gone with its last file.
  if (!parcel.value.items.length) return emit('emptied')
  await nextTick()
  const others = list.value?.querySelectorAll('button') ?? []
  others[Math.min(at, others.length - 1)]?.focus()
}
</script>

<template>
  <div class="tray">
    <!-- While they travel there is no button inside that would let the keyboard scroll it. -->
    <ul ref="list" class="files" :aria-label="t('composer.files.list')" :tabindex="parcel.phase ? 0 : undefined">
      <li v-for="item in parcel.items" :key="item.key">
        <StillPicture v-if="!item.turning && hasThumb(item.file) && !undrawn.has(item.key)" class="thumb" :load="async () => item.file" :side="240" @failed="undrawn.add(item.key)" />
        <span v-else class="thumb"><AppIcon name="file" :size="24" :weight="1.6" /></span>
        <span class="about">
          <span class="name clip">{{ item.name }}</span>
          <span class="tiny muted">{{ item.turning ? t('composer.files.turning') : fileSize(item.file.size) }}</span>
        </span>
        <button v-if="!parcel.phase" type="button" class="btn plain icon-only" :aria-label="t('common.action.removeOne', { name: item.name })" @click="remove(item)"><AppIcon name="close" :size="20" /></button>
      </li>
    </ul>
    <div v-if="parcel.phase" class="beside going">
      <div class="grow row">
        <div class="bar" role="progressbar" :aria-label="t('composer.files.progress')" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100"><span :style="{ width: `${percent}%` }" /></div>
        <span class="small">{{ t('common.percent', { percent }) }}</span>
      </div>
      <button type="button" class="btn" :disabled="parcel.phase === 'message'" @click="outbox.cancel(threadKey)">{{ t('common.action.cancel') }}</button>
    </div>
  </div>
</template>

<style scoped>
.tray {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.files {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(14rem, 100%), 1fr));
  gap: 0.5rem;
  /* What is left beside the 12rem of the conversation and the rest of this form: the button to send stays in view. */
  max-height: clamp(4rem, 100dvh - 31.5rem, 11rem);
  overflow-y: auto;
}
/* Lines more: the bar, or what is said above. */
p ~ .tray .files,
.files:has(+ .going) {
  max-height: clamp(4rem, 100dvh - 35.75rem, 11rem);
}
li {
  container-type: inline-size;
  display: flex;
  align-items: center;
  gap: 0.625rem;
  min-width: 0;
  /* As high as with its button. */
  min-height: 3.375rem;
  box-sizing: border-box;
  padding: 0.25rem 0.25rem 0.25rem 0.375rem;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--tint);
}
.thumb {
  flex: none;
  display: grid;
  place-items: center;
  width: 2.5rem;
  height: 2.5rem;
  border-radius: 6px;
  color: var(--navy);
  object-fit: cover;
}
/* Large text on a phone: the name before the picture. */
@container (width < 12.5rem) {
  .thumb {
    display: none;
  }
}
.about {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.35;
}
.name {
  font-size: 0.875rem;
}
.bar {
  flex: 1;
  height: 0.5rem;
  border-radius: 0.25rem;
  background: var(--tile);
  overflow: hidden;
}
.bar span {
  display: block;
  height: 100%;
  background: var(--blue);
}
/* Two digits more must not move the bar. */
.going .small {
  font-variant-numeric: tabular-nums;
}
</style>
