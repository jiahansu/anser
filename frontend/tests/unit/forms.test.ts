/** The page's rules of a question form. The hub's own stand in `services/forms.py`; `form_samples.json` is read by both. */
import { describe, expect, it } from 'vitest'
import type { FormAnswer, FormQuestion } from '../../src/api/types.ts'
import { begun, detailsOf, headOf, isFormDraft, isQuick, kindOf, lettered, missing, newDraft, sameAnswers, toAnswers, type FormDraft } from '../../src/lib/forms.ts'
import { formQuestion, FORM_SAMPLES } from './samples.ts'

const entry = (over: Partial<FormDraft['answers'][number]> = {}) => ({ picked: [], none: false, own_words: '', ...over })

describe('a question form', () => {
  it('has a kind also from a template this page does not know', () => {
    expect(kindOf(formQuestion({ template: 'yes_no', options: ['yes', 'no'] }))).toBe('yes_no')
    const later = 'rate_it' as FormQuestion['template']
    expect([kindOf(formQuestion({ template: later, options: ['1', '2'] })), kindOf(formQuestion({ template: later }))]).toEqual(['pick_one', 'short_answer'])
  })

  it('looks like a plain question only when it is one written answer without a question of its own', () => {
    expect(isQuick({ form: null })).toBe(true)
    expect(isQuick({ form: [formQuestion({ question: null })] })).toBe(true)
    // A choice needs a pick and the button: the first answer counts.
    expect(isQuick({ form: [formQuestion({ question: null, template: 'yes_no', options: ['yes', 'no'] })] })).toBe(false)
    expect(isQuick({ form: [formQuestion({ question: 'Which port?' })] })).toBe(false)
    expect(isQuick({ form: [formQuestion({ question: null }), formQuestion({ question: null })] })).toBe(false)
  })

  it('shows the first line as the question and the rest as its details', () => {
    expect([headOf('Which?\nBoth work.\nReally.'), detailsOf('Which?\nBoth work.\nReally.'), headOf('Which?'), detailsOf('Which?')]).toEqual(['Which?', 'Both work.\nReally.', 'Which?', ''])
  })

  it('is begun by a pick, by "none of these" and by words, not by blanks', () => {
    const draft = (over: Partial<FormDraft['answers'][number]>): FormDraft => ({ at: 0, reviewed: false, answers: [entry(), entry(over)] })
    expect([undefined, draft({}), draft({ own_words: ' \n' }), draft({ picked: ['a'] }), draft({ none: true }), draft({ own_words: 'x' })].map(begun)).toEqual([false, false, false, true, true, true])
  })

  it('is sent with the picks in the order asked, blanks as nothing, and no label that is not offered', () => {
    const form = [formQuestion({ template: 'pick_several', options: ['Unit', 'Browser', 'Load'] }), formQuestion(), formQuestion({ options: ['A', 'B'] })]
    const draft = newDraft(form)
    expect(draft).toEqual({ at: 0, reviewed: false, answers: [entry(), entry(), entry()] })
    Object.assign(draft.answers[0]!, { picked: ['Load', 'Gone', 'Unit'], own_words: '  first the fast ones\n' })
    draft.answers[1]!.own_words = '  '
    draft.answers[2]!.none = true
    expect(toAnswers(form, draft)).toEqual([
      { picked: ['Unit', 'Load'], own_words: 'first the fast ones' },
      { picked: [], own_words: null },
      { picked: [], own_words: null },
    ])
  })

  it('compares answers by what they say', () => {
    const one: FormAnswer[] = [{ picked: ['A'], own_words: null }]
    expect(sameAnswers(one, [{ own_words: null, picked: ['A'] }])).toBe(true)
    for (const other of [[], [{ picked: [], own_words: null }], [{ picked: ['A'], own_words: 'x' }], [...one, ...one]]) expect(sameAnswers(one, other)).toBe(false)
  })

  it('takes nothing from the storage of the tab that is no draft', () => {
    const good = { at: 1, reviewed: false, answers: [entry(), entry()] }
    expect([good, { ...good, at: 2 }].map(isFormDraft)).toEqual([true, true])
    for (const bad of [null, 'x', [], {}, { ...good, at: 3 }, { ...good, at: -1 }, { ...good, at: 0.5 }, { ...good, reviewed: 1 }, { ...good, answers: {} }, { ...good, answers: [null, entry()] }, { ...good, answers: [entry(), { picked: [1], none: false, own_words: '' }] }, { ...good, answers: [entry(), { picked: [], none: false }] }])
      expect(isFormDraft(bad), JSON.stringify(bad)).toBe(false)
  })
})

describe('the samples both sides read', () => {
  it.each(FORM_SAMPLES)('$say', ({ form, letters, answers, missing: needed }) => {
    expect(form.map(lettered)).toEqual(letters)
    expect(missing(form, answers)).toEqual(needed)
    const draft: FormDraft = { at: 0, reviewed: false, answers: answers.map(({ picked, own_words }) => entry({ picked, own_words: own_words ?? '' })) }
    expect(toAnswers(form, draft)).toEqual(answers)
  })

  it('hold every kind, a missing one and labels that are letters', () => {
    expect(new Set(FORM_SAMPLES.flatMap(({ form }) => form.map(({ template }) => template))).size).toBe(5)
    expect(FORM_SAMPLES.some(({ missing: needed }) => needed.length)).toBe(true)
    expect(FORM_SAMPLES.some(({ form, letters }) => letters.some((letter, n) => !letter && form[n]!.options.length))).toBe(true)
  })
})
