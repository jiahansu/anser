/** Rules of a question form, without a text: the mock imports them too. The hub's are in `services/forms.py`. */
import { FIXED_CHOICES, QUESTION_TEMPLATES, type FormAnswer, type FormQuestion, type QuestionOut } from '../api/types.ts'

/** What somebody has entered so far; `stores/drafts.ts` holds it. */
export interface FormDraft {
  /** 0 to n - 1: a question. n: the review. */
  at: number
  /** The review was reached: a question opened from it leads back to it. */
  reviewed: boolean
  /** One per question. `none`: the last radio button; it is not sent. */
  answers: { picked: string[]; none: boolean; own_words: string }[]
}

/** A template this page does not know (a newer server): by what the question has. */
export function kindOf(item: FormQuestion): FormQuestion['template'] {
  if (QUESTION_TEMPLATES.includes(item.template)) return item.template
  return item.options.length ? 'pick_one' : 'short_answer'
}

/** Drawn as a plain question: one field, and nothing to choose. */
export function isQuick(question: Pick<QuestionOut, 'form'>): boolean {
  const { form } = question
  return !form || (form.length === 1 && !form[0]!.question && kindOf(form[0]!) === 'short_answer')
}

/** Its choices are the hub's own: codes, worded by the page. */
export const isFixed = (item: FormQuestion): item is FormQuestion & { template: keyof typeof FIXED_CHOICES } => item.template in FIXED_CHOICES

/** The terminal shows letters unless a label is a letter itself: the same rule as `lettered` in `services/forms.py`. */
export const lettered = (item: FormQuestion): boolean => item.options.length > 0 && !item.options.some(({ label }) => /^[A-Za-z]$/.test(label))

/** The question, and below it what explains it. */
export const headOf = (text: string): string => text.split('\n', 1)[0]!
export const detailsOf = (text: string): string => text.slice(headOf(text).length + 1)

export function newDraft(form: FormQuestion[]): FormDraft {
  return { at: 0, reviewed: false, answers: form.map(() => ({ picked: [], none: false, own_words: '' })) }
}
/** Something is entered: worth keeping, and a reason to hold the conversation still. */
export const begun = (draft: FormDraft | undefined): boolean => !!draft?.answers.some((entry) => entry.picked.length || entry.none || entry.own_words.trim())

/** From the tab's storage, which is not ours to trust. */
export function isFormDraft(value: unknown): value is FormDraft {
  const draft = value as FormDraft | null
  return (
    Number.isInteger(draft?.at) &&
    typeof draft!.reviewed === 'boolean' &&
    Array.isArray(draft!.answers) &&
    draft!.at >= 0 &&
    draft!.at <= draft!.answers.length &&
    draft!.answers.every(
      (entry) => Array.isArray(entry?.picked) && entry.picked.every((label) => typeof label === 'string') && typeof entry.none === 'boolean' && typeof entry.own_words === 'string',
    )
  )
}

/** As the hub takes them: picks in the order asked, a field with blanks only is empty. */
export function toAnswers(form: FormQuestion[], draft: FormDraft): FormAnswer[] {
  return form.map((item, n) => {
    const entry = draft.answers[n]
    return {
      picked: item.options.map(({ label }) => label).filter((label) => entry?.picked.includes(label)),
      own_words: entry?.own_words.trim() || null,
    }
  })
}

/** Numbers, from 1, of the questions that need an answer and have none; all of them when nothing is answered at all. */
export function missing(form: FormQuestion[], answers: FormAnswer[]): number[] {
  const empty = form.flatMap((_, n) => (answers[n]?.picked.length || answers[n]?.own_words ? [] : [n + 1]))
  const needed = empty.filter((no) => !form[no - 1]!.optional)
  return needed.length || empty.length < form.length ? needed : empty
}

export const sameAnswers = (a: FormAnswer[], b: FormAnswer[]): boolean =>
  JSON.stringify(a.map(({ picked, own_words }) => [picked, own_words])) === JSON.stringify(b.map(({ picked, own_words }) => [picked, own_words]))
