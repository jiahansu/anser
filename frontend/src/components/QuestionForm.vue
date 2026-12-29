<script setup lang="ts">
/** The steps of a form that this user can answer: one question at a time, then a review, sent whole. What is entered
    lives in the drafts, also after this component is gone. */
import { computed, nextTick, ref, useId } from 'vue'
import type { FormAnswer, QuestionOut } from '../api/types.ts'
import { list, t } from '../i18n/index.ts'
import { scrollInPane } from '../lib/a11y.ts'
import { choiceLabel } from '../lib/format.ts'
import { begun, detailsOf, headOf, kindOf, missing, newDraft, toAnswers } from '../lib/forms.ts'
import { parse, plain } from '../lib/markdown.ts'
import { useRest } from '../lib/rest.ts'
import { useDrafts } from '../stores/drafts.ts'
import ActionRow from './ActionRow.ts'
import FormAnswers from './FormAnswers.vue'
import MessageText from './MessageText.vue'

const props = defineProps<{ question: QuestionOut; sending: boolean; error: string }>()
const emit = defineEmits<{ send: [answers: FormAnswer[]] }>()
const drafts = useDrafts()
const id = useId()

const form = computed(() => props.question.form ?? [])
const single = computed(() => form.value.length === 1)
if (drafts.forms.get(props.question.id)?.answers.length !== form.value.length) drafts.forms.set(props.question.id, newDraft(form.value))
/** Held on to: the card drops it from the store when the answers are in, before the question reads as answered. */
const draft = drafts.forms.get(props.question.id)!
drafts.begin(props.question)
if (single.value) draft.at = 0

const root = ref<HTMLFormElement>()
/** What a step begins with. */
const head = ref<HTMLElement>()
/** Absent: the review. */
const item = computed(() => form.value[draft.at])
const entry = computed(() => draft.answers[draft.at]!)
const kind = computed(() => item.value && kindOf(item.value))
const many = computed(() => kind.value === 'pick_several')
/** The question, and below it what explains it. One of the form as typed; the text of a single one formatted, and whole
    below its first line where that opens a block of code, a list or a table. */
const asked = computed(() => {
  const own = item.value?.question
  if (own) return { head: [headOf(own)], details: detailsOf(own).trim() }
  const { text } = props.question
  const tree = parse(text)
  const [first] = tree[0]?.is === 'head' ? tree : parse(headOf(text))
  if (tree[0] && 'kids' in tree[0] && first && 'kids' in first) return { head: first.kids, details: detailsOf(text).trim() }
  return { head: [headOf(plain(tree).trim() || text)], details: text }
})
const hint = computed(() => (many.value ? t('question.form.several') : kind.value === 'agree_disagree' ? t('question.form.noApproval') : ''))
const fieldLabel = computed(() => (!item.value?.options.length || entry.value.none ? t('question.form.text') : kind.value === 'agree_disagree' ? t('question.form.reason') : t('question.form.own')))
const label = computed(() => {
  if (single.value) return t('question.answer')
  if (!item.value) return t('question.form.send')
  if (draft.reviewed) return t('question.form.toReview')
  return draft.at === form.value.length - 1 ? t('question.form.review') : t('question.form.next')
})

/** Null: "none of these", the way back from a choice made by mistake. */
function pick(choice: string | null): void {
  const { picked } = entry.value
  if (many.value && choice !== null) entry.value.picked = picked.includes(choice) ? picked.filter((one) => one !== choice) : [...picked, choice]
  else Object.assign(entry.value, { picked: choice === null ? [] : [choice], none: choice === null })
}

/* --- from step to step --- */

/** Sending was asked for: what is missing is said, until it is there. */
const tried = ref(false)
/** A double click must not pass two steps, step back, choose something, nor send what was not reviewed: after each step
    the main button rests, and the pointer reaches nothing of the new one. */
const { resting, rest } = useRest()

async function go(to: number): Promise<void> {
  tried.value = false
  draft.at = to
  if (to === form.value.length) draft.reviewed = true
  rest()
  await nextTick()
  head.value?.focus({ preventScroll: true })
  // From the question on: with it at the upper edge the way on is in the window, or next to it.
  if (!head.value) return
  scrollInPane(head.value)
  // With large text the page around the conversation scrolls as well. Moved on by hand it may hide what the step begins with.
  if (head.value.getBoundingClientRect().top < 0) head.value.scrollIntoView({ block: 'start' })
}

const lacking = computed(() => (tried.value ? missing(form.value, toAnswers(form.value, draft)) : []))
const problem = computed(() => {
  if (!lacking.value.length) return props.error
  if (single.value) return entry.value.none ? t('question.form.write') : t('question.missing')
  return t('question.form.incomplete', { n: lacking.value.length, list: list(lacking.value.map((no) => t('question.form.nth', { no }))) })
})

async function primary(): Promise<void> {
  if (props.sending || resting.value) return
  if (item.value && !single.value) return go(draft.reviewed ? form.value.length : draft.at + 1)
  tried.value = true
  if (!lacking.value.length) return emit('send', toAnswers(form.value, draft))
  await nextTick()
  // Never a choice: the first space typed there would pick it, and Enter would send it.
  root.value?.querySelector<HTMLElement>(single.value ? 'textarea' : `[data-no="${lacking.value[0]}"]`)?.focus()
}
</script>

<template>
  <form ref="root" class="form" :class="{ resting }" novalidate :data-begun="begun(draft) || undefined" @submit.prevent="primary">
    <div v-if="!single" class="bars" aria-hidden="true"><i v-for="(_, k) in form" :key="k" :class="{ past: k <= draft.at }" /></div>

    <fieldset v-if="item" :key="draft.at" :aria-describedby="[asked.details && `${id}-d`, hint && `${id}-h`].filter(Boolean).join(' ') || undefined">
      <legend ref="head" tabindex="-1">
        <span v-if="!single" class="at small muted"
          >{{ t('question.form.step', { no: draft.at + 1, total: form.length }) }} <span v-if="item.optional" class="tag">{{ t('question.form.optional') }}</span></span
        >
        <MessageText class="ask" :line="asked.head" />
      </legend>
      <MessageText v-if="asked.details" :id="`${id}-d`" class="details" :text="asked.details" />
      <p v-if="hint" :id="`${id}-h`" class="small muted">{{ hint }}</p>
      <label v-for="(option, k) in item.options" :key="option.label" class="choice">
        <input
          :type="many ? 'checkbox' : 'radio'"
          :name="id"
          :checked="entry.picked.includes(option.label)"
          :aria-labelledby="`${id}-l${k}`"
          :aria-describedby="option.description ? `${id}-n${k}` : undefined"
          @change="pick(option.label)"
        />
        <span class="words"
          ><span :id="`${id}-l${k}`">{{ choiceLabel(item, option.label) }}</span
          ><span v-if="option.description" :id="`${id}-n${k}`" class="small muted">{{ option.description }}</span></span
        >
      </label>
      <label v-if="item.options.length && !many" class="choice">
        <input type="radio" :name="id" :checked="entry.none" @change="pick(null)" />
        <span class="words">{{ t('question.form.none') }}</span>
      </label>
      <label class="field"
        >{{ fieldLabel }}<textarea
          v-model="entry.own_words"
          class="input"
          :rows="item.options.length ? 1 : 3"
          autocomplete="off"
          :aria-invalid="lacking.length && (entry.none || !item.options.length) ? 'true' : undefined"
          :aria-describedby="`${id}-s`"
      /></label>
      <p :id="`${id}-s`" class="tiny muted">{{ t('question.noSecrets') }}</p>
    </fieldset>

    <div v-else role="group" class="stack" :aria-labelledby="`${id}-r`">
      <p :id="`${id}-r`" ref="head" class="ready" tabindex="-1">{{ t('question.form.reviewTitle') }}</p>
      <FormAnswers :form="form" :answers="toAnswers(form, draft)" checking>
        <template #action="{ no, ask, needed }">
          <button
            type="button"
            class="btn"
            :data-no="no"
            :disabled="sending"
            :aria-label="needed ? t('question.form.answerAria', { no, question: ask }) : t('question.form.changeAria', { no, question: ask })"
            @click="go(no - 1)"
          >
            {{ needed ? t('question.answer') : t('question.form.change') }}
          </button>
        </template>
      </FormAnswers>
    </div>

    <p v-if="problem" class="error small" role="alert">{{ problem }}</p>
    <p v-if="!item" class="tiny muted">{{ t('question.form.unsent') }}</p>
    <ActionRow decision>
      <button v-if="draft.at > 0" type="button" class="btn" :disabled="sending" @click="go(draft.at - 1)">{{ t('question.form.back') }}</button>
      <!-- At rest it is not `disabled`: that would flicker and lose the focus. -->
      <button type="submit" class="btn primary" :disabled="sending" :aria-disabled="resting ? 'true' : undefined" :aria-label="single ? t('question.answerTo', { name: question.agent.name }) : undefined">{{ label }}</button>
    </ActionRow>
  </form>
</template>

<style scoped>
.form {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  min-width: 0;
  padding-top: 0.75rem;
  border-top: 1px solid var(--line);
}
.bars {
  display: flex;
  gap: 0.25rem;
}
.bars i {
  flex: 1;
  height: 0.25rem;
  border-radius: 2px;
  background: var(--line);
}
.bars .past {
  background: var(--navy);
}
fieldset {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
legend {
  display: block;
  width: 100%;
  /* The gap of the fieldset does not reach its legend. */
  padding: 0 0 0.5rem;
  overflow-wrap: anywhere;
}
/* A step begins at its question, a little below the edge. */
.form :is(legend, [tabindex]) {
  scroll-margin-top: 0.75rem;
}
.at {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.125rem 0.5rem;
}
.ask {
  display: block;
  margin-top: 0.125rem;
  color: var(--navy);
  font-weight: 700;
  unicode-bidi: isolate;
}
.ready {
  font-weight: 700;
}
.choice {
  display: flex;
  align-items: flex-start;
  gap: 0.625rem;
  min-height: 2.75rem;
  box-sizing: border-box;
  padding: 0.5625rem 0.75rem;
  border: 1px solid var(--edge);
  border-radius: 8px;
  background: var(--white);
  color: var(--ink);
  cursor: pointer;
}
.choice input {
  flex: none;
  width: 1.375rem;
  height: 1.375rem;
  margin: 0;
  accent-color: var(--navy);
}
.words {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow-wrap: anywhere;
}
.words span {
  unicode-bidi: isolate;
}
.choice:hover {
  background: var(--tint);
}
.choice:has(input:checked) {
  border-color: var(--navy);
  background: var(--tint);
  box-shadow: inset 0 0 0 1px var(--navy);
}
.choice:has(input:focus-visible) {
  outline: 3px solid var(--blue);
  outline-offset: 2px;
}
.choice input:focus-visible {
  outline: none;
}
textarea.input {
  max-height: 12rem;
  padding: 0.5rem 0.75rem;
  line-height: 1.55;
  resize: vertical;
  field-sizing: content;
}
@media (forced-colors: active) {
  .choice:has(input:checked) {
    outline: 2px solid Highlight;
    outline-offset: -3px;
  }
  .bars .past {
    background: Highlight;
  }
}
</style>
