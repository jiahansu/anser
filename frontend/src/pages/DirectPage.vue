<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { api } from '../api/index.ts'
import type { MessageOut } from '../api/types.ts'
import AppIcon from '../components/AppIcon.vue'
import FaceText from '../components/FaceText.vue'
import FailedNote from '../components/FailedNote.vue'
import IconButton from '../components/IconButton.vue'
import MessageComposer from '../components/MessageComposer.vue'
import MessageList from '../components/MessageList.vue'
import PaneHeader from '../components/PaneHeader.vue'
import { t } from '../i18n/index.ts'
import { faced, type Face } from '../lib/faces.ts'
import { canChat, whose } from '../lib/format.ts'
import { useChats } from '../stores/chats.ts'
import { useDirectory } from '../stores/directory.ts'
import { useSession } from '../stores/session.ts'

const props = defineProps<{ aid: string }>()
const route = useRoute()
const directory = useDirectory()
const session = useSession()
const chats = useChats()
const composer = ref<InstanceType<typeof MessageComposer>>()
/** Also when it goes out of sight while this page is open. */
const error = computed(() => directory.failures.get(`a:${props.aid}`) ?? '')
/** No group in common any more: the hub answers for this chat alone, and nothing of the agent but its name is known. */
const hidden = computed(() => chats.chats?.directs.find((direct) => direct.agent.id === props.aid && direct.hidden)?.agent)
const agent = computed(() => hidden.value ?? directory.agent(props.aid))
const mine = computed(() => agent.value?.owner.id === session.me?.id)
const allowed = computed(() => !!agent.value && !hidden.value && canChat(agent.value, session.me?.id))
/** Nothing is said before it is known: that it leads a group of the reader's stands in no list. */
const unread = computed(() => !!agent.value && !hidden.value && !allowed.value && !directory.single.has(props.aid))
/** What was written while it was public, or led a group of the reader's, stays readable. */
const closed = computed(() => !!agent.value && !allowed.value && !unread.value && !!chats.chats?.directs.some((direct) => direct.agent.id === props.aid))
function subtitle(faces: Face[]): string {
  const now = agent.value
  if (!now) return error.value ? t('common.state.notFound') : t('common.loading')
  if (unread.value) return error.value ? '' : t('common.loading')
  if (hidden.value) return t('direct.subtitle.hidden')
  if (closed.value) return t('direct.subtitle.closed')
  if (!allowed.value) return whose(now.owner, session.me?.id, faces)
  if (mine.value) return t('direct.subtitle.own')
  return now.public ? t('direct.subtitle.public') : t('direct.subtitle.lead')
}

const load = () => directory.loadAgent(props.aid).catch(() => {})
watch(() => props.aid, load, { immediate: true })

/* The marker moves only for a message that was really in view: a refetch in the background reads nothing. */
let marked = ''
async function seen(message: MessageOut): Promise<void> {
  if (marked === message.id) return
  marked = message.id
  chats.clearUnread(`d:${props.aid}`)
  await api.markDirectRead(props.aid, message.id).catch(() => (marked = ''))
}
watch(() => props.aid, () => (marked = ''))
</script>

<template>
  <PaneHeader :title="agent?.name ?? t('common.label.agent')" :back="{ to: '/chats', label: t('common.back.chats') }">
    <template #subtitle><AppIcon v-if="agent && (allowed || closed)" name="lock" :size="15" class="lock" /><FaceText :say="subtitle" /></template>
    <IconButton v-if="agent && !hidden" :to="`/a/${aid}/info`" class="plain to-info" icon="info" :label="t('common.action.viewAgent')" />
  </PaneHeader>
  <div v-if="error && (!agent || unread)" class="pane-body paper pad">
    <div class="column">
      <div class="card">
        <FailedNote :text="error" @retry="load" />
      </div>
    </div>
  </div>
  <div v-else-if="unread" class="pane-body paper" />
  <div v-else-if="agent && !allowed && !closed" class="pane-body paper pad">
    <div class="column">
      <div class="card">
        <p>{{ t('direct.notAllowed', { name: agent.name }) }}</p>
        <RouterLink :to="`/agents/${aid}`" class="btn">{{ t('direct.toHistory') }}</RouterLink>
      </div>
    </div>
  </div>
  <template v-else-if="agent">
    <MessageList :key="aid" :thread-key="`d:${aid}`" :name="agent.name" context="direct" :target="String(route.query.m ?? '')" :writable="!closed" @seen="seen" @reply="composer?.answer($event)">
      <template v-if="!mine || agent.kind === 'standing'" #empty>
        <div class="card start">
          <h3>{{ t('direct.start.title', { name: agent.name }) }}</h3>
          <!-- Without a session each run knows one conversation only; an open one has them all. -->
          <p v-if="!mine"><FaceText :say="(faces) => (agent!.kind === 'standing' ? t('direct.start.privacy') : t('direct.start.shared', { owner: faced(agent!.owner.name, agent!.owner, faces) }))" /></p>
          <p v-if="agent.brand === 'hermes'">{{ t('direct.start.rules') }}</p>
          <p v-if="agent.kind === 'standing'">{{ t('direct.start.pace') }}</p>
        </div>
      </template>
    </MessageList>
    <p v-if="closed" class="closed small muted">{{ hidden ? t('direct.hidden', { name: agent.name }) : t('direct.closed', { name: agent.name }) }}</p>
    <MessageComposer
      v-else
      ref="composer"
      :key="aid"
      :thread-key="`d:${aid}`"
      :agent="agent"
      :note="agent.ended ? t('direct.ended', { name: agent.name }) : undefined"
    />
  </template>
</template>

<style scoped>
.lock {
  margin-right: 0.25rem;
  vertical-align: -0.125em;
}
.closed {
  padding: 0.75rem 1rem;
  border-top: 1px solid var(--line);
}
.start {
  align-self: center;
  max-width: 28rem;
}
</style>
