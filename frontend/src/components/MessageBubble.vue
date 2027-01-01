<script setup lang="ts">
import { computed } from 'vue'
import type { MessageOut } from '../api/types.ts'
import { eventText } from '../i18n/events.ts'
import { t } from '../i18n/index.ts'
import { useNow } from '../lib/clock.ts'
import { faced, type Face } from '../lib/faces.ts'
import { behind as standsBehind, clock, inShort, lineOf, readSoon, receiptText, senderName } from '../lib/format.ts'
import { useDirectory } from '../stores/directory.ts'
import { useSession } from '../stores/session.ts'
import AppAvatar from './AppAvatar.vue'
import FaceText from './FaceText.vue'
import FileCard from './FileCard.vue'
import FormAnswers from './FormAnswers.vue'
import LeadBadge from './LeadBadge.vue'
import MessageText from './MessageText.vue'
import PublicBadge from './PublicBadge.vue'
import QuestionCard from './QuestionCard.vue'

const props = defineProps<{
  message: MessageOut
  /** `direct`: a private chat, where both sides are known and nothing needs a mark. `history`: an agent's messages from everywhere. */
  context: 'group' | 'direct' | 'history'
  /** Current lead of the open group; other contexts use what the message says. */
  lead?: string | null
  /** There is something in its menu (`MessageMenu.vue`): it has the hidden button for keys and screen readers. */
  menu?: boolean
  /** The menu is open. */
  opened?: boolean
  /** Its button is the one stop of the conversation for the Tab key (MessageList.vue). */
  stop?: boolean
  /** Its text is being selected by hand. */
  selecting?: boolean
  /** The other person of a private chat has read it. */
  read?: boolean
}>()
const emit = defineEmits<{ original: [id: string] }>()
const session = useSession()
const directory = useDirectory()
const now = useNow()

const isLead = computed(() =>
  props.context === 'group' ? !!props.lead && props.message.sender.id === props.lead : props.message.sender.is_lead,
)
/** In a private chat the header of the page already says who the other side is. */
const behind = computed(() => (props.context === 'direct' ? '' : standsBehind(props.message.sender, session.me?.id)))
/** To the lead, or from the lead to the group's owner: only an agent has a brand. */
const progress = computed(() => {
  const { kind, to } = props.message
  if (kind !== 'progress') return ''
  return to && 'brand' in to ? t('messages.progress.toLead') : t('messages.progress.plain')
})
/** Delivered to one agent, but every user of the group reads it: a mark, never a lock. Questions carry their own state. */
const only = computed(() => {
  const { audience, kind, to } = props.message
  return props.context !== 'direct' && audience === 'direct' && kind !== 'progress' && kind !== 'question' ? to : null
})
function onlyTo(faces: Face[]): string {
  const to = only.value!
  return to.id === session.me?.id ? t('messages.onlyToYou', { face: faced('', person.value, faces) }) : t('messages.onlyTo', { name: faced(to.name, person.value, faces) })
}
/** Whom it is for, when that is a person. */
const person = computed(() => (props.message.to && 'email' in props.message.to ? props.message.to : null))
const receipt = computed(() => {
  if (props.read) return t('status.receipt.read')
  const { mine, to } = props.message
  return mine ? receiptText(props.message, !!to && readSoon(props.message, directory.agent(to.id), now.value)) : ''
})
const question = computed(() => (props.message.kind === 'question' ? props.message.question : null))
/** Whom a question is put to: without a name, the agent's own user. */
function asks(faces: Face[]): string {
  const to = person.value
  if (!to) return t('messages.asks.owner')
  return to.id === session.me?.id ? t('messages.asks.you', { face: faced('', to, faces) }) : t('messages.asks.other', { name: faced(to.name, to, faces) })
}
const quoted = computed(() => (props.message.kind === 'answer' ? props.message.question : null))
/** The answers to a form, drawn from the question: the message's text holds codes. */
const answers = computed(() => (quoted.value?.form && quoted.value.answers ? { form: quoted.value.form, answers: quoted.value.answers } : null))
const file = computed(() => (props.message.kind === 'file' ? props.message.file : null))
</script>

<template>
  <div v-if="message.kind === 'system'" class="system"><FaceText :say="(faces) => eventText(message, faces)" /><span v-if="context === 'history' && message.group" class="place tiny">{{ t('messages.inGroup', { group: message.group.name }) }}</span></div>
  <!-- The one that holds stands above the conversation: here only that it changed, and on request to what. -->
  <details v-else-if="message.kind === 'announcement' && message.text" class="system announced">
    <summary><FaceText :say="(faces) => t('announcement.event.changed', { who: senderName(message, faces) })" /><span v-if="context === 'history' && message.group" class="place tiny">{{ t('messages.inGroup', { group: message.group.name }) }}</span></summary>
    <MessageText :text="message.text" />
  </details>
  <div v-else-if="message.kind === 'announcement'" class="system"><FaceText :say="(faces) => t('announcement.event.removed', { who: senderName(message, faces) })" /><span v-if="context === 'history' && message.group" class="place tiny">{{ t('messages.inGroup', { group: message.group.name }) }}</span></div>
  <article v-else class="message" :class="{ mine: message.mine, only: !!only, selecting }">
    <template v-if="!message.mine">
      <AppAvatar v-if="message.sender.type === 'agent'" :brand="message.sender.brand" :worn="directory.worn(message.sender)" :owner="behind ? message.sender.owner : null" :size="36" />
      <AppAvatar v-else :user="message.sender" :size="36" />
    </template>
    <div class="bubble" :class="{ wide: question || file || (answers && answers.form.length > 1), opened }">
      <button v-if="menu" type="button" class="opener sr-only" :tabindex="stop ? 0 : -1" aria-haspopup="menu" :aria-expanded="!!opened">{{ t('messages.menu.open') }}</button>
      <header>
        <strong class="wrap"><FaceText v-if="message.mine" :say="(faces) => senderName(message, faces)" :size="20" /><template v-else>{{ senderName(message) }}</template></strong>
        <LeadBadge v-if="isLead" />
        <PublicBadge v-if="directory.isPublic(message.sender.id, message.sender.public)" />
        <span v-if="behind" class="sub wrap">{{ behind }}</span>
        <span v-if="progress" class="sub">{{ progress }}</span>
        <span v-if="question" class="sub"><FaceText :say="asks" :size="20" /></span>
        <span v-if="only" class="sub only-to"><FaceText :say="onlyTo" /></span>
      </header>
      <component :is="context === 'history' ? 'div' : 'button'" v-if="message.reply_to" :type="context === 'history' ? undefined : 'button'" class="original" @click="context === 'history' || emit('original', message.reply_to.id)">
        <span class="sr-only">{{ t('messages.replyTo') }}</span>
        <strong class="wrap"><FaceText :say="(faces) => senderName(message.reply_to!, faces)" /></strong>
        <span class="words">{{ lineOf(message.reply_to) }}</span>
      </component>
      <QuestionCard v-if="question" :question="question" />
      <template v-else>
        <p v-if="quoted" class="quote small sub">{{ t('messages.answerTo', { question: inShort(quoted.text) }) }}</p>
        <FileCard v-if="file" :file="file" />
        <FormAnswers v-if="answers" v-bind="answers" />
        <!-- A choice as it stood on its button. -->
        <p v-else-if="quoted?.options.includes(message.text)" class="text">{{ message.text }}</p>
        <!-- A file's text is the sender's note, which may be empty. -->
        <MessageText v-else-if="message.text || !file" class="text" :text="message.text" :mentions="message.mentions" :me="session.me?.id" />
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
.announced {
  --text-code: var(--navy-raised);
  --text-line: var(--edge);
  --text-quiet: var(--navy-text);
  --text-link: var(--white);
}
.announced .message-text {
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
  position: relative;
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
  --text-code: var(--navy-raised);
  --text-line: var(--edge);
  --text-quiet: var(--navy-text);
  --text-link: var(--white);
}
/* On its own tint the bubble to one agent needs another one for code. */
.only .bubble {
  --text-code: var(--white);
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
/* Its button is nowhere to be seen: the whole message is what the keys went to. */
.bubble:has(> .opener:focus-visible),
.bubble.opened {
  outline: 3px solid var(--blue);
  outline-offset: 2px;
}
.original {
  display: flex;
  flex-direction: column;
  justify-content: center;
  width: 100%;
  min-height: 2.75rem;
  box-sizing: border-box;
  margin: 0.25rem 0 0.375rem;
  padding: 0.25rem 0.625rem;
  border: 0;
  border-left: 3px solid var(--text-quiet, var(--edge));
  border-radius: 4px 8px 8px 4px;
  background: var(--text-code, var(--tint));
  color: inherit;
  font-size: 0.875rem;
  text-align: start;
}
button.original {
  cursor: pointer;
}
button.original:hover {
  border-left-color: currentColor;
}
.original .words {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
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
.bubble :deep(.question) + footer {
  margin-top: 0.75rem;
}
.mine:not(.only) footer {
  --muted: var(--navy-text);
  --navy: var(--white);
  --ok: #7fd1a3;
  --danger: #ffb4ab;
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
