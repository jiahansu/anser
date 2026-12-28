import { defineStore } from 'pinia'
import { reactive } from 'vue'
import { begun, isFormDraft, type FormDraft } from '../lib/forms.ts'

export interface Draft {
  text: string
  /** 'all' or an agent id. */
  to: string
  /** Name of the chosen agent, to say who is meant after it left the group. */
  toName: string
  /** Names of files that were attached when the session ended: they have to be attached again. */
  lost?: string[]
}

/** Where `keep` puts them: the tab's own storage, gone with the tab. */
const KEPT = 'yanshu.drafts'

function isDraft(value: unknown): value is Draft {
  const draft = value as Draft | null
  return typeof draft?.text === 'string' && typeof draft.to === 'string' && typeof draft.toName === 'string'
}

const namesOf = (value: unknown) => (Array.isArray(value) ? value.filter((name) => typeof name === 'string') : [])

/**
 * Unsent text per chat and per question; kept while moving between screens. Never stored on the device, with two
 * exceptions, both in the tab's own storage and for the same account only (section 9): what was being typed is carried
 * over a reload by the page itself (the session is renewed, a newer page is fetched), and a half-filled form of questions
 * over the loss of a tab that was out of sight.
 */
export const useDrafts = defineStore('drafts', () => {
  const messages = reactive(new Map<string, Draft>())
  const answers = reactive(new Map<string, string>())
  const forms = reactive(new Map<string, FormDraft>())
  /** Questions this page answered itself: their end was said already, the refetch that shows it says nothing more. */
  const answered = new Set<string>()

  function message(key: string): Draft {
    if (!messages.has(key)) messages.set(key, { text: '', to: 'all', toName: '' })
    return messages.get(key)!
  }

  /** Something stands in the field or the form of a question that would be lost with it. */
  function written(id: string): boolean {
    return !!answers.get(id)?.trim() || !!forms.get(id)?.answers.some((entry) => entry.picked.length || entry.own_words.trim())
  }

  /** Answered, or given up: also what the tab put away of it at the last look. The next look keeps the others again. */
  function drop(id: string): void {
    answers.delete(id)
    forms.delete(id)
    forget()
  }

  function reset(): void {
    messages.clear()
    answers.clear()
    forms.clear()
    answered.clear()
  }

  /** `all`: the page of `owner` (a user id) loads itself again. Else the tab only went out of sight: a phone
      drops such a tab, and a half-filled form with it. Nothing to keep: nothing stays there from last time. */
  function keep(owner: string, all = true): void {
    const half = [...forms].filter(([, draft]) => begun(draft))
    const kept = {
      owner,
      messages: all ? [...messages].filter(([, draft]) => draft.text.trim() || draft.lost?.length) : [],
      answers: all ? [...answers].filter(([, text]) => text.trim()) : [],
      ...(half.length ? { forms: half } : {}),
    }
    try {
      if (kept.messages.length || kept.answers.length || half.length) window.sessionStorage.setItem(KEPT, JSON.stringify(kept))
      else window.sessionStorage.removeItem(KEPT)
    } catch {
      // Storage is switched off or full: the text is lost, as before.
    }
  }

  /** At start, for whoever is signed in: what `keep` put away comes back for the same account and is gone for any other. */
  function restore(owner: string): void {
    let kept: { owner?: unknown; messages?: unknown; answers?: unknown; forms?: unknown } | null = null
    try {
      kept = JSON.parse(window.sessionStorage.getItem(KEPT) ?? 'null')
      window.sessionStorage.removeItem(KEPT)
    } catch {
      return
    }
    if (kept?.owner !== owner) return
    for (const entry of Array.isArray(kept.messages) ? kept.messages : []) {
      const [key, draft] = Array.isArray(entry) ? entry : []
      if (typeof key === 'string' && isDraft(draft) && !messages.get(key)?.text)
        messages.set(key, { text: draft.text, to: draft.to, toName: draft.toName, ...(namesOf(draft.lost).length ? { lost: namesOf(draft.lost) } : {}) })
    }
    for (const entry of Array.isArray(kept.answers) ? kept.answers : []) {
      const [key, text] = Array.isArray(entry) ? entry : []
      if (typeof key === 'string' && typeof text === 'string' && !answers.get(key)) answers.set(key, text)
    }
    for (const entry of Array.isArray(kept.forms) ? kept.forms : []) {
      const [key, draft] = Array.isArray(entry) ? entry : []
      if (typeof key === 'string' && isFormDraft(draft) && !begun(forms.get(key))) forms.set(key, draft)
    }
  }

  /** Signed out by hand: nothing of this account stays in the tab. */
  function forget(): void {
    try {
      window.sessionStorage.removeItem(KEPT)
    } catch {
      // Nothing to do.
    }
  }

  return { messages, answers, forms, answered, message, written, drop, reset, keep, restore, forget }
})
