<script setup lang="ts">
/** The questions of a form with their answers; without answers, with what there was to choose from. */
import { computed } from 'vue'
import type { FormAnswer, FormQuestion } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { answerOf, choicesOf } from '../lib/format.ts'
import { headOf, lettered } from '../lib/forms.ts'

const props = defineProps<{
  form: FormQuestion[]
  answers: FormAnswer[] | null
  /** The review before sending: what is still needed says so. */
  checking?: boolean
  /** From the CLI: own words may name a letter that only the terminal showed. */
  reported?: boolean
}>()
defineSlots<{ action?: (row: { no: number; ask: string; needed: boolean }) => unknown }>()

const rows = computed(() =>
  props.form.map((item, n) => {
    const answer = props.answers?.[n]
    const said = answer ? answerOf(item, answer) : ''
    return {
      no: n + 1,
      /** Null of a single question: what it asks stands above already. */
      ask: headOf(item.question ?? ''),
      said,
      needed: !said && !item.optional,
      choices: !props.answers ? choicesOf(item) : props.reported && said && !answer?.picked.length && lettered(item) ? t('common.labelled', { label: t('question.options'), value: choicesOf(item) }) : '',
    }
  }),
)
</script>

<template>
  <ol class="sheet rows" :class="{ plain: form.length === 1 && !form[0]!.question }">
    <li v-for="{ no, ask, said, needed, choices } in rows" :key="no" :class="{ 'has-acts': $slots.action }">
      <div class="pair">
        <span v-if="ask" :class="{ 'small ask': answers }"><template v-if="form.length > 1">{{ no }}. </template><bdi>{{ ask }}</bdi></span>
        <span v-if="said" class="said">{{ said }}</span>
        <span v-else-if="answers" class="none" :class="{ needed: checking && needed }">{{ checking && needed ? t('question.form.missing') : t('question.form.skipped') }}</span>
        <span v-if="choices" class="small choices">{{ choices }}</span>
      </div>
      <slot name="action" :no="no" :ask="ask" :needed="needed" />
    </li>
  </ol>
</template>

<style scoped>
/* `--pair-*`: the person's own dark bubble brings its own two colours. */
li {
  padding: 0.5rem 0;
  border-top: 1px solid var(--line);
}
li:first-child {
  border-top: 0;
}
.pair {
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow-wrap: anywhere;
}
.ask,
.choices,
.none {
  color: var(--pair-ask, var(--muted));
}
.said {
  color: var(--pair-said, var(--navy));
  font-weight: 700;
  white-space: pre-wrap;
  unicode-bidi: isolate;
}
.choices {
  unicode-bidi: isolate;
}
.none.needed {
  color: var(--danger);
  font-weight: 700;
}
.plain li {
  padding: 0;
}
.plain .said {
  color: inherit;
  font-weight: inherit;
}
</style>
