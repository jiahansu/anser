<script setup lang="ts">
/** One question of an agent, or a form of several: state, who asks, the answer, and a race that was lost. Used in a
    conversation bubble and in the to-do. A plain question is answered here, a form in `QuestionForm.vue`. */
import { computed, nextTick, ref, useId, watch } from 'vue'
import { I18nT } from 'vue-i18n'
import { ApiError, errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { FormAnswer, QuestionOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { announce } from '../lib/a11y.ts'
import type { Face } from '../lib/faces.ts'
import { dateTime, formText, lengthNote, questionState } from '../lib/format.ts'
import { isQuick, newDraft, sameAnswers, toAnswers } from '../lib/forms.ts'
import { useChats } from '../stores/chats.ts'
import { useDrafts } from '../stores/drafts.ts'
import { useThreads } from '../stores/threads.ts'
import ActionRow from './ActionRow.ts'
import AppIcon from './AppIcon.vue'
import CopyButton from './CopyButton.vue'
import FaceText from './FaceText.vue'
import FormAnswers from './FormAnswers.vue'
import MessageText from './MessageText.vue'
import QuestionForm from './QuestionForm.vue'

/** `quiet`: the place that shows the card says itself that an answer went through (the to-do's status line).
    `unclear`: it has ended, and `question` is from before: how it ended is not known. */
const props = defineProps<{ question: QuestionOut; quiet?: boolean; unclear?: boolean }>()
const emit = defineEmits<{ answered: [] }>()
const drafts = useDrafts()
const chats = useChats()
const threads = useThreads()
const id = useId()
/** A text for a plain question; one entry per question for a form. */
type Answer = string | FormAnswer[]

const root = ref<HTMLElement>()
const sending = ref(false)
/** The hub has the answer; the question reads as open until it is fetched again. */
const taken = ref(drafts.answered.has(props.question.id))
const busy = computed(() => sending.value || taken.value)
/** Why nothing was sent. A function: the sentence follows the language. */
const failed = ref<(() => string) | null>(null)
const error = computed(() => failed.value?.() ?? '')
/** Set when somebody or something else settled it while this user was writing: how it ended, and that the text went nowhere. */
const overtaken = ref<(() => string) | null>(null)
/** The same for good: what counts stays open after the notice was read. */
const lost = ref(false)

const draft = computed({
  get: () => drafts.answers.get(props.question.id) ?? '',
  set: (text: string) => {
    drafts.begin(props.question)
    drafts.answers.set(props.question.id, text)
  },
})
const open = computed(() => props.question.status === 'open' && !props.unclear)
const answerable = computed(() => open.value && props.question.can_answer && !overtaken.value)
const state = (faces?: Face[]) => (props.unclear ? t('question.ended') : questionState(props.question, faces))
const quick = computed(() => isQuick(props.question))
const cli = computed(() => props.question.answered_via === 'cli')
/** Who asks and who can read the answer: a question in a group is no private matter, and neither is its answer. */
const asker = computed(() => {
  const who = t('question.asker', { name: props.question.agent.name })
  return props.question.group ? t('common.sentences', { first: who, second: t('question.public') }) : who
})
/** Of a single question without a heading of its own the form itself says what is asked. */
const headed = computed(() => !answerable.value || quick.value || props.question.form!.length > 1 || !!props.question.form![0]!.question)

const asAnswer = (text: string): Answer => (props.question.form ? [{ picked: [], own_words: text }] : text)
/** What stands in the field or the form, as it would be sent. */
const entered = computed<Answer | null>(() => {
  const { id, form } = props.question
  if (!drafts.written(id)) return null
  return quick.value ? asAnswer(draft.value.trim()) : toAnswers(form!, drafts.forms.get(id) ?? newDraft(form!))
})
const words = computed(() => (typeof entered.value === 'string' ? entered.value : entered.value ? formText(props.question, entered.value) : ''))

/* --- how it ends --- */

function describeEnd(): string {
  if (props.unclear) return t('question.overtaken.other')
  const { status, answer } = props.question
  if (status === 'withdrawn') return t('question.overtaken.withdrawn')
  if (status === 'closed') return t('question.overtaken.closed')
  if (status === 'expired') return t('question.overtaken.expired')
  if (cli.value) return answer ? t('question.overtaken.cliAnswer', { answer }) : t('question.overtaken.cli')
  return answer ? t('question.overtaken.webAnswer', { answer }) : t('question.overtaken.web')
}

/** The last try to send, and what stood here then: the hub may have taken it although no reply came. */
let tried: { answer: Answer; entered: string } | null = null
const same = (a: Answer | null, b: Answer | null) => (Array.isArray(a) && Array.isArray(b) ? sameAnswers(a, b) : a !== null && a === b)
function ours(): boolean {
  const { form, answers, answer, answered_via } = props.question
  const counts = form ? answers : answer
  return answered_via === 'web' && (same(counts, entered.value) || (tried?.entered === JSON.stringify(entered.value) && same(counts, tried.answer)))
}

function succeed(): void {
  taken.value = true
  failed.value = overtaken.value = null
  drafts.drop(props.question.id)
  drafts.answered.add(props.question.id)
  if (!props.quiet) announce(t('question.answered', { name: props.question.agent.name }))
  emit('answered')
}

/** It ended, and no reply to this page said so. */
function settle(): void {
  if (drafts.answered.has(props.question.id)) return
  if (ours()) return succeed()
  if (entered.value) {
    lost.value = true
    // After a refusal a plain question says how it ended; of a form it said so, and the answers stand below.
    if (!props.question.form || !overtaken.value) overtaken.value = describeEnd
    return
  }
  drafts.drop(props.question.id)
  announce(t('question.announce', { name: props.question.agent.name, state: state() }))
}
watch(open, (now, before) => before && !now && !sending.value && settle())
// Ended while this card was away: after a reload, or on another screen.
if (!open.value && entered.value) settle()

/** The form is gone after an answer or a lost race: a keyboard user stays on this card. */
watch(answerable, async (now) => {
  if (now || !root.value?.contains(document.activeElement)) return
  await nextTick()
  if (!root.value?.contains(document.activeElement)) root.value?.focus()
})

/* --- sending --- */

function refresh(): void {
  threads.refreshQuestion(props.question.id)
  void chats.loadTodo().catch(() => {})
}

async function send(answer: Answer): Promise<void> {
  if (busy.value) return
  const { id, form } = props.question
  const focused = root.value?.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null
  tried = { answer, entered: JSON.stringify(entered.value) }
  sending.value = true
  failed.value = null
  try {
    await (typeof answer === 'string' ? api.answerQuestion(id, answer) : api.answerForm(id, answer))
    succeed()
    refresh()
  } catch (reason) {
    if (reason instanceof ApiError && reason.code === 'QUESTION_CLOSED') {
      if (typeof answer === 'string') draft.value = answer
      lost.value = true
      overtaken.value = () => t('question.overtaken.refused', { reason: errorText(reason) })
      refresh()
    } else {
      failed.value = () => (form && reason instanceof ApiError && reason.code === 'TOO_LONG' ? t('question.form.tooLong') : errorText(reason))
    }
    // The refetch was faster than this reply.
    if (!open.value) settle()
  } finally {
    sending.value = false
    await nextTick()
    // A button that is off loses the focus: back to it, or to the card when the form is done.
    if (focused && (document.activeElement === document.body || root.value?.contains(document.activeElement))) {
      if (!taken.value) focused.focus()
      if (taken.value || !root.value?.contains(document.activeElement)) root.value?.focus({ preventScroll: true })
    }
  }
}

/** The one field of a plain question; `option`: a tap on a choice, with what was already written below it. */
function submit(option = ''): void {
  const own = draft.value.trim()
  const text = option && own && own !== option ? `${option}\n${own}` : option || own
  const length = lengthNote(text)
  if (!text) failed.value = () => t('question.missing')
  else if (length.over) failed.value = () => lengthNote(text).text
  else void send(asAnswer(text))
}

function dismiss(): void {
  overtaken.value = null
  drafts.drop(props.question.id)
  root.value?.focus()
}
</script>

<template>
  <div ref="root" class="question" tabindex="-1" role="group" :aria-label="t('question.label', { name: question.agent.name })" :aria-describedby="answerable ? `${id}-w` : undefined">
    <p class="state">
      <span class="tag" :class="{ gold: open && question.can_answer }"
        ><AppIcon :name="open ? 'question' : question.status === 'answered' ? 'check' : 'info'" :size="14" :weight="2.4" /><span><FaceText :say="state" /></span></span
      >
      <time v-if="question.answered_at" class="tiny muted" :datetime="question.answered_at">{{ dateTime(question.answered_at) }}</time>
    </p>
    <MessageText v-if="headed" class="text" :text="question.text" />

    <div v-if="overtaken" class="note stack" role="alert">
      <p>{{ overtaken() }}</p>
      <p class="mine">{{ words }}</p>
      <ActionRow>
        <CopyButton :text="words" :what="t('question.copyWhat')" />
        <button type="button" class="btn" @click="dismiss">{{ t('common.action.gotIt') }}</button>
      </ActionRow>
    </div>

    <template v-if="answerable && quick">
      <ActionRow v-if="question.options.length" as="ul" class="options" :aria-label="t('question.options')">
        <li v-for="option in question.options" :key="option">
          <button type="button" class="btn" :disabled="busy" @click="submit(option)">{{ option }}</button>
        </li>
      </ActionRow>
      <form class="beside" novalidate @submit.prevent="submit()">
        <label class="grow">
          <span class="sr-only">{{ t('question.answerTo', { name: question.agent.name }) }}</span>
          <input
            v-model="draft"
            class="input"
            type="text"
            autocomplete="off"
            enterkeyhint="send"
            :placeholder="question.options.length ? t('question.placeholder.own') : t('question.placeholder.plain')"
            :aria-invalid="error ? 'true' : undefined"
            :aria-describedby="error ? `${id} ${id}-s` : `${id}-s`"
          />
        </label>
        <button type="submit" class="btn primary" :disabled="busy" :aria-label="t('question.answerTo', { name: question.agent.name })">{{ t('question.answer') }}</button>
      </form>
      <p v-if="error" :id="id" class="error small" role="alert">{{ error }}</p>
      <I18nT keypath="common.sentences" tag="p" class="tiny muted" scope="global">
        <template #first><span :id="`${id}-w`">{{ asker }}</span></template>
        <template #second><span :id="`${id}-s`">{{ t('question.noSecrets') }}</span></template>
      </I18nT>
    </template>

    <template v-else-if="answerable">
      <p :id="`${id}-w`" class="tiny muted">{{ asker }}</p>
      <QuestionForm :question="question" :sending="busy" :error="error" @send="send" />
    </template>

    <!-- Open where nothing else on the page shows it: the terminal answered, or this user was too late. -->
    <details v-else-if="question.form && question.form.length > 1" :key="question.status" :open="!!question.answers && (cli || lost)">
      <summary>{{ question.answers ? t('question.form.showAnswers', { n: question.form.length }) : t('question.form.showQuestions', { n: question.form.length }) }}</summary>
      <p v-if="cli" class="small muted">{{ t('question.cliAnswer', { name: question.agent.name }) }}</p>
      <FormAnswers :form="question.form" :answers="question.answers" :reported="cli" />
    </details>

    <div v-else-if="question.status === 'answered'" class="answered">
      <p class="small muted">{{ cli ? t('question.cliAnswer', { name: question.agent.name }) : t('question.answerLabel') }}</p>
      <FormAnswers v-if="question.form" :form="question.form" :answers="question.answers" :reported="cli" />
      <p v-else class="said">{{ question.answer }}</p>
    </div>
    <FormAnswers v-else-if="question.form && !quick" :form="question.form" :answers="null" />
  </div>
</template>

<style scoped>
.question {
  container: pane / inline-size;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  min-width: 0;
}
.state {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem 0.625rem;
}
.mine,
.said {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  unicode-bidi: isolate;
}
.mine {
  padding-left: 0.75rem;
  border-left: 3px solid var(--gold-edge);
}
form > .grow {
  flex-basis: 10rem;
}
.answered {
  padding-left: 0.75rem;
  border-left: 3px solid var(--edge);
}
summary {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 2.75rem;
  color: var(--blue);
  font-weight: 700;
  text-decoration: underline;
  cursor: pointer;
  list-style: none;
}
summary::-webkit-details-marker {
  display: none;
}
summary::before {
  content: '';
  flex: none;
  width: 0.5rem;
  height: 0.5rem;
  border-right: 2.5px solid currentColor;
  border-bottom: 2.5px solid currentColor;
  transform: rotate(-45deg);
}
details[open] > summary::before {
  transform: rotate(45deg);
}
</style>
