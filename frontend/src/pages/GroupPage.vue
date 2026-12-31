<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { MessageOut } from '../api/types.ts'
import ActionRow from '../components/ActionRow.ts'
import AnnouncementBar from '../components/AnnouncementBar.vue'
import AnnouncementDialog from '../components/AnnouncementDialog.vue'
import AppAvatar from '../components/AppAvatar.vue'
import AppIcon from '../components/AppIcon.vue'
import CopyButton from '../components/CopyButton.vue'
import FaceText from '../components/FaceText.vue'
import FailedNote from '../components/FailedNote.vue'
import IconButton from '../components/IconButton.vue'
import InviteDialog from '../components/InviteDialog.vue'
import MessageComposer from '../components/MessageComposer.vue'
import MessageList from '../components/MessageList.vue'
import PaneHeader from '../components/PaneHeader.vue'
import { t } from '../i18n/index.ts'
import { useNow } from '../lib/clock.ts'
import { faced } from '../lib/faces.ts'
import { isOwner, listTime, mayChange, pauseReason } from '../lib/format.ts'
import { toast } from '../lib/toast.ts'
import { useChats } from '../stores/chats.ts'
import { useDirectory } from '../stores/directory.ts'
import { useDrafts } from '../stores/drafts.ts'
import { useSession } from '../stores/session.ts'

const props = defineProps<{ gid: string }>()
const route = useRoute()
const directory = useDirectory()
const chats = useChats()
const drafts = useDrafts()
const session = useSession()
const now = useNow()
const error = ref('')
const group = computed(() => directory.groups.get(props.gid))
/** Not there, deleted before this user came, or not theirs: the hub does not say which, and it can happen while they read. */
const missing = computed(() => directory.lost.has(props.gid))
const may = computed(() => !!group.value && !group.value.deleted && mayChange(group.value, session.me?.id))
const mine = computed(() => !!group.value && isOwner(group.value, session.me?.id))
const inviting = ref(false)
const composer = ref<InstanceType<typeof MessageComposer>>()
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
  await directory.loadGroup(props.gid).catch((reason) => (error.value = errorText(reason)))
}
watch(() => props.gid, load, { immediate: true })
/** What was typed here and not sent when the group went away: shown to be copied, this once. */
const unsent = computed(() => (missing.value ? (drafts.messages.get(`lost:${props.gid}`)?.text ?? '') : ''))
const dropUnsent = (gid: string) => void drafts.messages.delete(`lost:${gid}`)
watch(() => props.gid, (_, before) => dropUnsent(before))
onBeforeUnmount(() => dropUnsent(props.gid))
watch(
  missing,
  async (now) => {
    if (!now) return
    // Do not lead back here with the Chats tab.
    chats.last = ''
    await nextTick()
    // The focus was in what is gone.
    if (document.activeElement === document.body) document.querySelector<HTMLElement>('.main .pane-head h2')?.focus()
  },
  { immediate: true },
)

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
/** The pressed button went away with the announcement, or with the right to change it. */
const settle = () => nextTick(() => void (document.activeElement === document.body && document.querySelector<HTMLElement>('.main .pane-head h2')?.focus()))
watch(
  () => props.gid,
  () => {
    resumeError.value = ''
    inviting.value = false
    announcing.value = drafts.messages.has(`announcement:${props.gid}`)
  },
  { immediate: true },
)
</script>

<template>
  <PaneHeader :title="name" :subtitle="subtitle" :back="{ to: '/chats', label: t('common.back.chats') }">
    <template v-if="known" #mark><AppAvatar :group="known" :size="36" /></template>
    <span v-if="known?.public" class="tag public">{{ t('status.openGroup') }}</span>
    <IconButton v-if="group" :to="`/g/${gid}/info`" class="plain to-info" icon="people" :label="t('group.infoLink')" />
  </PaneHeader>
  <div v-if="missing || (error && !group)" class="pane-body paper pad">
    <div class="column">
      <div class="card">
        <FailedNote v-if="!missing" :text="error" @retry="load" />
        <template v-else>
          <p class="error" role="alert">{{ t('errors.GROUP_NOT_FOUND') }}</p>
          <template v-if="unsent">
            <p>{{ t('group.unsent') }}</p>
            <pre class="code unsent">{{ unsent }}</pre>
            <CopyButton :text="unsent" :what="t('group.unsentWhat')" />
          </template>
          <RouterLink to="/chats" class="btn">{{ t('group.toChats') }}</RouterLink>
        </template>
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
            <strong><FaceText :say="(faces) => pauseReason(group!, faces)" /></strong> <time v-if="group.paused_at" class="small muted" :datetime="group.paused_at">{{ listTime(group.paused_at, now) }}</time>
          </p>
          <p v-if="!may && group.owner"><strong><FaceText :say="(faces) => t('status.pause.askOwner', { name: faced(group!.owner!.name, group!.owner, faces) })" /></strong></p>
          <p class="small">{{ may ? t('group.paused.body') : t('group.paused.askOwner') }}</p>
        </div>
        <button v-if="may" type="button" class="btn primary" :disabled="resuming" @click="resume">{{ t('common.action.confirmResume') }}</button>
        <p v-if="resumeError" class="error small full" role="alert">{{ resumeError }}</p>
      </div>
    </section>
    <AnnouncementBar v-if="group?.announcement" :key="`a:${gid}`" :group="group" @edit="announcing = true" />
    <AnnouncementDialog v-if="group && !group.deleted" :key="`d:${gid}`" v-model:open="announcing" :group="group" @closed="settle" />
    <MessageList :key="gid" :class="{ low: group?.announcement }" :thread-key="`g:${gid}`" :name="name" context="group" :lead="group?.lead?.id" :target="String(route.query.m ?? '')" :writable="!!group && !group.deleted" @seen="seen" @reply="composer?.answer($event)">
      <template v-if="group && !group.member_count && !group.deleted" #empty>
        <div class="card start">
          <h3>{{ t('common.empty.members') }}</h3>
          <p>{{ t(mine && !group.public ? 'group.start.own' : 'group.start.body') }}</p>
          <p class="code">{{ gid }}</p>
          <ActionRow>
            <button v-if="mine && !group.public" type="button" class="btn" @click="inviting = true">{{ t('common.action.inviteColleague') }}</button>
            <RouterLink :to="{ path: '/me/connect', query: { group: gid } }" class="btn">{{ t('group.start.connect') }}</RouterLink>
          </ActionRow>
        </div>
      </template>
    </MessageList>
    <InviteDialog v-if="group && mine" v-model:open="inviting" :group="group" @invited="load" />
    <MessageComposer v-if="group && !group.deleted" ref="composer" :key="gid" :thread-key="`g:${gid}`" :group="group" />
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
.unsent {
  max-height: 40vh;
  overflow-y: auto;
  white-space: pre-wrap;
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
