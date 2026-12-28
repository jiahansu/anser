<script setup lang="ts">
import { computed } from 'vue'
import type { MessageOut } from '../api/types.ts'
import { eventText } from '../i18n/events.ts'
import { t } from '../i18n/index.ts'
import { behind as standsBehind, clock, oneLine, receiptText, senderName } from '../lib/format.ts'
import { useDirectory } from '../stores/directory.ts'
import { useSession } from '../stores/session.ts'
import AppAvatar from './AppAvatar.vue'
import FileCard from './FileCard.vue'
import FormAnswers from './FormAnswers.vue'
import LeadBadge from './LeadBadge.vue'
import PublicBadge from './PublicBadge.vue'
import QuestionCard from './QuestionCard.vue'

const props = defineProps<{
  message: MessageOut
  /** `direct`: a private chat, where both sides are known and nothing needs a mark. `history`: an agent's messages from everywhere. */
  context: 'group' | 'direct' | 'history'
  /** Current lead of the open group; other contexts use what the message says. */
  lead?: string | null
}>()
const session = useSession()
const directory = useDirectory()

const isLead = computed(() =>
  props.context === 'group' ? !!props.lead && props.message.sender.id === props.lead : props.message.sender.is_lead,
)
/** In a private chat the header of the page already says who the other side is. */
const behind = computed(() => (props.context === 'direct' ? '' : standsBehind(props.message.sender, session.me?.id)))
const progress = computed(() => props.message.kind === 'progress')
/** Delivered to one agent, but every user of the group reads it: a mark, never a lock. Questions carry their own state. */
const only = computed(() => {
  const { audience, kind, to } = props.message
  if (props.context === 'direct' || audience !== 'direct' || kind === 'progress' || kind === 'question' || !to) return ''
  return to.id === session.me?.id ? t('messages.onlyToYou') : t('messages.onlyTo', { name: to.name })
})
const receipt = computed(() => (props.message.mine ? receiptText(props.message) : ''))
const question = computed(() => (props.message.kind === 'question' ? props.message.question : null))
/** Whom a question is put to: without a name, the agent's own user. */
const asks = computed(() => {
  const { to } = props.message
  if (!to) return t('messages.asks.owner')
  return to.id === session.me?.id ? t('messages.asks.you') : t('messages.asks.other', { name: to.name })
})
const quoted = computed(() => (props.message.kind === 'answer' ? props.message.question : null))
/** The answers to a form, drawn from the question: the message's text holds codes. */
const answers = computed(() => (quoted.value?.form && quoted.value.answers ? { form: quoted.value.form, answers: quoted.value.answers } : null))
const file = computed(() => (props.message.kind === 'file' ? props.message.file : null))
</script>

<template>
  <div v-if="message.kind === 'system'" class="system">{{ eventText(message) }}<span v-if="context === 'history' && message.group" class="place tiny">{{ t('messages.inGroup', { group: message.group.name }) }}</span></div>
  <!-- The one that holds stands above the conversation: here only that it changed, and on request to what. -->
  <details v-else-if="message.kind === 'announcement' && message.text" class="system announced">
    <summary>{{ t('announcement.event.changed', { who: senderName(message) }) }}<span v-if="context === 'history' && message.group" class="place tiny">{{ t('messages.inGroup', { group: message.group.name }) }}</span></summary>
    <p>{{ message.text }}</p>
  </details>
  <div v-else-if="message.kind === 'announcement'" class="system">{{ t('announcement.event.removed', { who: senderName(message) }) }}<span v-if="context === 'history' && message.group" class="place tiny">{{ t('messages.inGroup', { group: message.group.name }) }}</span></div>
  <article v-else class="message" :class="{ mine: message.mine, only: !!only }">
    <template v-if="!message.mine">
      <AppAvatar v-if="message.sender.type === 'agent'" :brand="message.sender.brand" :size="36" />
      <AppAvatar v-else :user="message.sender.name" :size="36" />
    </template>
    <div class="bubble" :class="{ wide: question || file || (answers && answers.form.length > 1) }">
      <header>
        <strong class="wrap">{{ senderName(message) }}</strong>
        <LeadBadge v-if="isLead" />
        <PublicBadge v-if="directory.isPublic(message.sender.id, message.sender.public)" />
        <span v-if="behind" class="sub wrap">{{ behind }}</span>
        <span v-if="progress" class="sub">{{ message.to ? t('messages.progress.toLead') : t('messages.progress.plain') }}</span>
        <span v-if="question" class="sub">{{ asks }}</span>
        <span v-if="only" class="sub only-to">{{ only }}</span>
      </header>
      <QuestionCard v-if="question" :question="question" />
      <template v-else>
        <p v-if="quoted" class="quote small sub">{{ t('messages.answerTo', { question: oneLine(quoted.text) }) }}</p>
        <FileCard v-if="file" :file="file" />
        <FormAnswers v-if="answers" v-bind="answers" />
        <!-- A file's text is the sender's note, which may be empty. -->
        <p v-else-if="message.text || !file" class="text">{{ message.text }}</p>
      </template>
      <footer class="sub">
        <span v-if="context === 'history' && message.group" class="grow wrap">{{ t('messages.inGroup', { group: message.group.name }) }}</span>
        <span v-else-if="context === 'history'" class="grow">{{ t('common.label.privateChat') }}</span>
        <span v-if="receipt">{{ receipt }}</span>
        <time :datetime="message.created_at">{{ clock(message.created_at) }}</time>
      </footer>
    </div>
  </article>
</template>

<style scoped>
.system {
  align-self: center;
  max-width: 90%;
  box-sizing: border-box;
  padding: 0.3125rem 1rem;
  border-radius: 14px;
  background: var(--navy);
  color: var(--white);
  font-size: 0.875rem;
  text-align: center;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.system .place {
  display: block;
}
.announced summary {
  cursor: pointer;
}
.announced p {
  margin: 0.375rem 0;
  text-align: start;
}
.message {
  display: flex;
  align-items: flex-end;
  gap: 0.5rem;
}
.message.mine {
  justify-content: flex-end;
}
.bubble {
  max-width: min(36.25rem, 84%);
  min-width: 0;
  box-sizing: border-box;
  padding: 0.5625rem 0.875rem 0.5rem;
  border: 1px solid var(--white);
  border-radius: 16px 16px 16px 4px;
  background: var(--white);
}
.bubble.wide {
  flex: 0 1 36.25rem;
}
.sub {
  color: var(--muted);
}
.only .bubble {
  border: 1px dashed var(--edge);
  background: var(--tint);
}
.mine .bubble {
  border-color: var(--navy);
  border-radius: 16px 16px 4px;
  background: var(--navy);
  color: var(--white);
}
.mine .sub {
  color: var(--navy-text);
}
.mine:not(.only) .bubble {
  --pair-ask: var(--navy-text);
  --pair-said: var(--white);
  --line: var(--navy-raised);
}
.mine header strong {
  color: var(--gold-bright);
}
.mine.only .bubble {
  border-color: var(--gold-edge);
  background: var(--gold-tint);
  color: var(--ink);
}
.mine.only .sub {
  color: var(--muted);
}
header strong,
.mine.only header strong {
  color: var(--navy);
}
header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0 0.625rem;
  font-size: 0.875rem;
}
.text {
  margin-top: 2px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.quote {
  margin-top: 0.25rem;
  padding-left: 0.625rem;
  border-left: 3px solid currentColor;
  overflow-wrap: anywhere;
}
footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0 0.625rem;
  margin-top: 2px;
  font-size: 0.8125rem;
}
.bubble.wide header {
  margin-bottom: 0.375rem;
}
.bubble :deep(.file) + .text {
  margin-top: 0.375rem;
}
/* The dashed bubble has the file's own tint. */
.only .bubble :deep(.file .box) {
  background: var(--white);
}
</style>
