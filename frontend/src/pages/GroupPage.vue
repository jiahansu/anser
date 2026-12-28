<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ApiError, errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { MessageOut } from '../api/types.ts'
import AnnouncementBar from '../components/AnnouncementBar.vue'
import AnnouncementDialog from '../components/AnnouncementDialog.vue'
import AppAvatar from '../components/AppAvatar.vue'
import AppIcon from '../components/AppIcon.vue'
import MessageComposer from '../components/MessageComposer.vue'
import MessageList from '../components/MessageList.vue'
import PaneHeader from '../components/PaneHeader.vue'
import { t } from '../i18n/index.ts'
import { useNow } from '../lib/clock.ts'
import { listTime, pauseReason } from '../lib/format.ts'
import { toast } from '../lib/toast.ts'
import { useChats } from '../stores/chats.ts'
import { useDirectory } from '../stores/directory.ts'
import { useDrafts } from '../stores/drafts.ts'

const props = defineProps<{ gid: string }>()
const route = useRoute()
const directory = useDirectory()
const chats = useChats()
const now = useNow()
const error = ref('')
const missing = ref(false)
const group = computed(() => directory.groups.get(props.gid))
const known = computed(() => group.value ?? chats.chats?.groups.find((item) => item.id === props.gid))
const name = computed(() => (known.value ? chats.label(known.value) : t('common.label.group')))
const subtitle = computed(() => {
  const now = group.value
  if (!now) return missing.value ? t('common.state.notFound') : t('common.loading')
  if (now.deleted) return t('group.subtitle.deleted')
  const counts = { online: now.online_count, members: now.member_count }
  if (!now.lead) return t('group.subtitle.noLead', counts)
  return t(now.lead_offline ? 'group.subtitle.leadOffline' : 'group.subtitle.lead', { ...counts, lead: now.lead.name })
})

async function load(): Promise<void> {
  error.value = ''
  missing.value = false
  try {
    await directory.loadGroup(props.gid)
  } catch (reason) {
    missing.value = reason instanceof ApiError && reason.status === 404
    error.value = errorText(reason)
    // Do not lead back here with the Chats tab.
    if (missing.value) chats.last = ''
  }
}
watch(() => props.gid, load, { immediate: true })

let marked = ''
async function seen(message: MessageOut): Promise<void> {
  if (marked === message.id) return
  marked = message.id
  chats.clearUnread(`g:${props.gid}`)
  if (group.value?.deleted) return
  await api.markRead(props.gid, message.id).catch(() => (marked = ''))
}

const resuming = ref(false)
const resumeError = ref('')
const banner = ref<HTMLElement>()
async function resume(): Promise<void> {
  if (resuming.value) return
  resuming.value = true
  resumeError.value = ''
  const inside = banner.value?.contains(document.activeElement) ?? false
  try {
    await directory.setPaused(props.gid, false)
    void toast(t('group.resumed'))
    await nextTick()
    // The button is gone with the banner.
    if (inside && !group.value?.paused) document.querySelector<HTMLElement>('.main .pane-head h2')?.focus()
  } catch (reason) {
    resumeError.value = errorText(reason)
  } finally {
    resuming.value = false
  }
}
/** Open at once with what was being written when the session had to be renewed. */
const announcing = ref(false)
const drafts = useDrafts()
/** The pressed button went away with the announcement. */
const settle = () => nextTick(() => void (group.value?.announcement || document.querySelector<HTMLElement>('.main .pane-head h2')?.focus()))
watch(
  () => props.gid,
  () => {
    resumeError.value = ''
    announcing.value = drafts.messages.has(`announcement:${props.gid}`)
  },
  { immediate: true },
)
</script>

<template>
  <PaneHeader :title="name" :subtitle="subtitle" :back="{ to: '/chats', label: t('common.back.chats') }">
    <template v-if="known" #mark><AppAvatar :group="known" :size="36" /></template>
    <RouterLink v-if="group" :to="`/g/${gid}/info`" class="btn plain icon-only to-info" :aria-label="t('group.infoLink')"
      ><AppIcon name="people"
    /></RouterLink>
  </PaneHeader>
  <div v-if="error && !group" class="pane-body paper pad">
    <div class="column">
      <div class="card">
        <p class="error" role="alert">{{ missing ? t('group.missing') : error }}</p>
        <button v-if="!missing" type="button" class="btn" @click="load">{{ t('common.action.retry') }}</button>
        <RouterLink v-else to="/chats" class="btn">{{ t('group.toChats') }}</RouterLink>
      </div>
    </div>
  </div>
  <template v-else>
    <p v-if="group?.deleted" class="deleted" role="status"><AppIcon name="info" />{{ t('group.deleted') }}</p>
    <section v-else-if="group?.paused" ref="banner" class="paused" :aria-label="t('group.paused.aria')">
      <AppIcon name="pause" />
      <div class="beside grow">
        <div class="grow" role="status">
          <p>
            <strong>{{ pauseReason(group) }}</strong> <time v-if="group.paused_at" class="small muted" :datetime="group.paused_at">{{ listTime(group.paused_at, now) }}</time>
          </p>
          <p class="small">{{ t('group.paused.body') }}</p>
        </div>
        <button type="button" class="btn primary" :disabled="resuming" @click="resume">{{ t('common.action.confirmResume') }}</button>
        <p v-if="resumeError" class="error small full" role="alert">{{ resumeError }}</p>
      </div>
    </section>
    <AnnouncementBar v-if="group?.announcement" :key="`a:${gid}`" :group="group" @edit="announcing = true" />
    <AnnouncementDialog v-if="group && !group.deleted" :key="`d:${gid}`" v-model:open="announcing" :group="group" @closed="settle" />
    <MessageList :key="gid" :class="{ low: group?.announcement }" :thread-key="`g:${gid}`" :name="name" context="group" :lead="group?.lead?.id" :target="String(route.query.m ?? '')" @seen="seen">
      <template v-if="group && !group.member_count && !group.deleted" #empty>
        <div class="card start">
          <h3>{{ t('common.empty.members') }}</h3>
          <p>{{ t('group.start.body') }}</p>
          <p class="code">{{ gid }}</p>
          <RouterLink :to="{ path: '/me/connect', query: { group: gid } }" class="btn">{{ t('group.start.connect') }}</RouterLink>
        </div>
      </template>
    </MessageList>
    <MessageComposer v-if="group && !group.deleted" :key="gid" :thread-key="`g:${gid}`" :group="group" />
  </template>
</template>

<style scoped>
.paused {
  flex: none;
  display: flex;
  gap: 0.75rem;
  padding: 0.625rem 1rem;
  border-bottom: 1px solid var(--gold-edge);
  background: var(--gold-tint);
}
.paused .beside > .grow {
  flex-basis: min(18rem, 100%);
}
.paused .full {
  flex-basis: 100%;
}
.deleted {
  flex: none;
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.625rem 1rem;
  border-bottom: 1px solid var(--line);
  background: var(--tint);
}
/* Below an announcement, and the note of a pause: else the message box leaves the window of a phone. */
.holder.low,
.holder.low :deep(.scroller) {
  min-height: 4rem;
}
.start {
  align-self: center;
  max-width: 28rem;
}
</style>
