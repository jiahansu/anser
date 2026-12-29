<script setup lang="ts">
/** The group's announcement above its conversation: a line or two, and the whole of it on request. */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { GroupDetail } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { useNow } from '../lib/clock.ts'
import { announcedBy, folded, mayChange } from '../lib/format.ts'
import { holdsMore, parse, plain } from '../lib/markdown.ts'
import { useSession } from '../stores/session.ts'
import ActionRow from './ActionRow.ts'
import AppIcon from './AppIcon.vue'
import MessageText from './MessageText.vue'

const props = defineProps<{ group: GroupDetail }>()
defineEmits<{ edit: [] }>()
const session = useSession()
const now = useNow()
const held = computed(() => props.group.announcement!)
const tree = computed(() => parse(held.value.text))
const open = ref(false)
/** Folded there is more of it than shows: cut, or an address that only the whole of it lets press. While it is open the button stays, whatever the width does. */
const more = ref(false)
const box = ref<HTMLElement>()
const measure = () => {
  if (box.value && !open.value) more.value = box.value.scrollHeight > box.value.clientHeight + 1 || holdsMore(tree.value)
}
const watcher = new ResizeObserver(measure)
watch(box, (now, before) => {
  if (before) watcher.unobserve(before)
  if (now) watcher.observe(now)
})
watch([() => held.value.id, open], measure, { flush: 'post' })
watch(() => held.value.id, () => (open.value = false))
onBeforeUnmount(() => watcher.disconnect())
</script>

<template>
  <section class="announcement" :aria-label="t('announcement.title')">
    <AppIcon name="megaphone" />
    <p class="head">
      <strong>{{ t('announcement.short') }}</strong> <span class="small muted">{{ announcedBy(held, session.me?.id, now) }}</span>
    </p>
    <ActionRow>
      <button v-if="more || open" type="button" class="btn plain fold" :data-other="open ? t('announcement.openShort') : t('announcement.foldShort')" :aria-expanded="open" :aria-label="open ? t('announcement.fold') : t('announcement.open')" @click="open = !open">
        {{ open ? t('announcement.foldShort') : t('announcement.openShort') }}
      </button>
      <button v-if="!group.deleted && mayChange(group, session.me?.id)" type="button" class="btn plain" :aria-label="t('announcement.edit')" @click="$emit('edit')">{{ t('announcement.editShort') }}</button>
    </ActionRow>
    <div ref="box" class="text" :class="{ open, low: group.paused }" :tabindex="open ? 0 : undefined">
      <MessageText v-if="open" :text="held.text" />
      <template v-else>{{ folded(plain(tree)) }}</template>
    </div>
  </section>
</template>

<style scoped>
.announcement {
  flex: none;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 0 0.75rem;
  padding: 0.25rem 1rem 0.625rem;
  border-bottom: 1px solid var(--line);
  background: var(--white);
}
.head {
  overflow-wrap: anywhere;
}
.head strong {
  overflow-wrap: normal;
}
/* As wide as after the press from the start (CopyButton.vue). */
.fold {
  flex-direction: column;
  gap: 0;
}
.fold::after {
  content: attr(data-other);
  height: 0;
  overflow: hidden;
  visibility: hidden;
}
.text {
  grid-column: 2 / -1;
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.text.open {
  display: block;
  /* What the header, twelve lines of the chat and the message box need stays free. */
  max-height: clamp(5rem, 100dvh - 30.5rem, 40dvh);
  overflow-y: auto;
}
/* And what the note of a pause needs on a phone. */
.text.open.low {
  max-height: clamp(5rem, 100dvh - 43.5rem, 40dvh);
}
@container app (width < 47.5rem) {
  .text {
    grid-column: 1 / -1;
    -webkit-line-clamp: 1;
  }
}
@container app (width < 22rem) {
  .announcement {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .announcement > .icon {
    display: none;
  }
}
/* A phone with large text: beside the buttons a name would have the room of one letter. */
@container app (width < 19rem) {
  .announcement {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
