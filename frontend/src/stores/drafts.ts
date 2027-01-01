import { defineStore } from 'pinia'
import { reactive } from 'vue'
import type { Mention, MessageOut, QuestionOut, QuotedOut } from '../api/types.ts'
import { begun, isFormDraft, type FormDraft } from '../lib/forms.ts'

export interface Draft {
  text: string
  /** 'all' or an agent id. */
  to: string
  /** Name of the chosen agent, to say who is meant after it left the group. */
  toName: string
  /** Names of files that were attached when the session ended: they have to be attached again. */
  lost?: string[]
  /** What stood in the field before anything was written, where that was not nothing. */
  began?: string
  /** What it answers. */
  reply?: QuotedOut
  /** Who was picked behind an `@`. Whose `@name` is not in the text any more does not count (`lib/mentions.ts`). */
  named?: Mention[]
  /** Out of the box and on its way: until the hub has it, it is as good as unsent. */
  going?: Pick<Draft, 'text' | 'named'>
  /** Whom it was for before the reply turned it to one agent: back to that afterwards. */
  before?: Pick<Draft, 'to' | 'toName'>
}

/** What the hub does not have yet: the text on its way, and below it what was written since. */
export function unsent({ text, named, going }: Draft): Pick<Draft, 'text' | 'named'> {
  if (!going) return { text, named }
  const all = [...(going.named ?? []), ...(named ?? [])]
  return { text: text ? `${going.text}\n${text}` : going.text, named: all.length ? all : undefined }
}

/** Where `keep` puts them: the tab's own storage, gone with the tab. */
const KEPT = 'anser.drafts'

function isDraft(value: unknown): value is Draft {
  const draft = value as Draft | null
  return typeof draft?.text === 'string' && typeof draft.to === 'string' && typeof draft.toName === 'string'
}

const isTarget = (value: unknown): value is NonNullable<Draft['before']> => typeof (value as Draft | null)?.to === 'string' && typeof (value as Draft).toName === 'string'
function isQuoted(value: unknown): value is QuotedOut {
  const quoted = value as QuotedOut | null
  return [quoted?.id, quoted?.kind, quoted?.text, quoted?.sender?.name].every((part) => typeof part === 'string')
}

const mentionsOf = (value: unknown) => (Array.isArray(value) ? value.filter((one: Partial<Mention> | null): one is Mention => !!one && ['agent', 'user', 'group'].includes(one.type ?? '') && typeof one.id === 'string' && typeof one.name === 'string') : [])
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
  /** The group in which the question of an answer or a form was asked: the question may be gone before the group is. */
  const places = new Map<string, string>()
  /** Questions that ended while this user was writing: the to-do shows them until they are read, or the page is left. */
  const ended = reactive(new Map<string, QuestionOut>())
  /** Questions this page answered itself: their end was said already, the refetch that shows it says nothing more. */
  const answered = new Set<string>()

  function message(key: string): Draft {
    if (!messages.has(key)) messages.set(key, { text: '', to: 'all', toName: '' })
    return messages.get(key)!
  }

  /** `to`: the agent that wrote it, where it can be chosen. */
  function answer(key: string, { id, kind, sender, mine, text, question, file, mentions }: MessageOut, to?: { id: string; name: string }): void {
    settle(key)
    const draft = message(key)
    draft.reply = { id, kind, sender, mine, text, question, file: file && { name: file.name }, mentions }
    if (!to || draft.to === to.id) return
    draft.before = { to: draft.to, toName: draft.toName }
    Object.assign(draft, { to: to.id, toName: to.name })
  }
  /** The reply was sent, or given up. */
  function settle(key: string): void {
    const draft = messages.get(key)
    if (!draft) return
    Object.assign(draft, draft.before)
    delete draft.reply
    delete draft.before
  }

  /** Something is about to be written for this question. */
  function begin({ id, group }: Pick<QuestionOut, 'id' | 'group'>): void {
    if (group) places.set(id, group.id)
  }

  /** Something stands in the field or the form of a question that would be lost with it. */
  function written(id: string): boolean {
    return !!answers.get(id)?.trim() || !!forms.get(id)?.answers.some((entry) => entry.picked.length || entry.own_words.trim())
  }

  /** Answered, or given up: also what the tab put away of it at the last look. The next look keeps the others again. */
  function drop(id: string): void {
    for (const held of [answers, forms, places]) held.delete(id)
    forget()
  }

  /** Only `forgetGroup` calls this. What this user wrote in the group and did not send is theirs: one text under `lost:<gid>`,
      for the page that says the group is not there. */
  function lose(gid: string): void {
    const announcement = messages.get(`announcement:${gid}`)
    const draft = messages.get(`g:${gid}`)
    const { text: mine, named } = draft ? unsent(draft) : {}
    const own = [mine, announcement?.text === announcement?.began ? '' : announcement?.text]
    for (const [id, { group }] of ended) if (group?.id === gid) ended.delete(id)
    const questions = [...places].flatMap(([id, place]) => (place === gid ? id : []))
    for (const id of questions) own.push(answers.get(id), ...(forms.get(id)?.answers.map((entry) => entry.own_words) ?? []))
    const text = own.flatMap((part) => part?.trim() || []).join('\n\n')
    for (const key of [`g:${gid}`, `announcement:${gid}`]) messages.delete(key)
    const kept = stored()
    questions.forEach(drop)
    forget()
    if (text) messages.set(`lost:${gid}`, { text, to: 'all', toName: '', ...(named ? { named } : {}) })
    // Put away while the tab is out of sight, and the next look may never come: what is not of this group stays there.
    if (typeof kept?.owner === 'string') keep(kept.owner, [kept.messages, kept.answers].some((one) => Array.isArray(one) && one.length))
  }
  /** The group is there again: what was not sent is back where it was written. */
  function regain(gid: string): void {
    const { text, named } = messages.get(`lost:${gid}`) ?? {}
    if (!messages.delete(`lost:${gid}`) || !text) return
    const draft = message(`g:${gid}`)
    draft.text = draft.text.trim() ? `${draft.text}\n\n${text}` : text
    if (named) draft.named = [...(draft.named ?? []), ...named]
  }

  function reset(): void {
    messages.clear()
    answers.clear()
    forms.clear()
    ended.clear()
    answered.clear()
    places.clear()
  }

  /** `all`: the page of `owner` (a user id) loads itself again. Else the tab only went out of sight: a phone
      drops such a tab, and a half-filled form with it. Nothing to keep: nothing stays there from last time. */
  function keep(owner: string, all = true): void {
    const half = [...forms].filter(([, draft]) => begun(draft))
    const texts = all ? [...answers].filter(([, text]) => text.trim()) : []
    const where = [...places].filter(([id]) => [...half, ...texts].some(([held]) => held === id))
    const kept = {
      owner,
      messages: all ? [...messages].map(([key, { going, ...draft }]) => [key, { ...draft, ...unsent({ ...draft, going }) }] as const).filter(([, draft]) => draft.text.trim() || draft.lost?.length || draft.reply) : [],
      answers: texts,
      ...(half.length ? { forms: half } : {}),
      ...(where.length ? { places: where } : {}),
    }
    try {
      if (kept.messages.length || kept.answers.length || half.length) window.sessionStorage.setItem(KEPT, JSON.stringify(kept))
      else window.sessionStorage.removeItem(KEPT)
    } catch {
      // Storage is switched off or full: the text is lost, as before.
    }
  }

  function stored(): Partial<Record<'owner' | 'messages' | 'answers' | 'forms' | 'places', unknown>> | null {
    try {
      return JSON.parse(window.sessionStorage.getItem(KEPT) ?? 'null')
    } catch {
      return null
    }
  }
  /** At start, for whoever is signed in: what `keep` put away comes back for the same account and is gone for any other. */
  function restore(owner: string): void {
    const kept = stored()
    forget()
    if (kept?.owner !== owner) return
    for (const entry of Array.isArray(kept.messages) ? kept.messages : []) {
      const [key, draft] = Array.isArray(entry) ? entry : []
      if (typeof key === 'string' && isDraft(draft) && !messages.get(key)?.text)
        messages.set(key, {
          text: draft.text,
          to: draft.to,
          toName: draft.toName,
          ...(namesOf(draft.lost).length ? { lost: namesOf(draft.lost) } : {}),
          ...(typeof draft.began === 'string' ? { began: draft.began } : {}),
          ...(mentionsOf(draft.named).length ? { named: mentionsOf(draft.named) } : {}),
          ...(isQuoted(draft.reply) ? { reply: draft.reply } : {}),
          ...(isTarget(draft.before) ? { before: draft.before } : {}),
        })
    }
    for (const entry of Array.isArray(kept.answers) ? kept.answers : []) {
      const [key, text] = Array.isArray(entry) ? entry : []
      if (typeof key === 'string' && typeof text === 'string' && !answers.get(key)) answers.set(key, text)
    }
    for (const entry of Array.isArray(kept.forms) ? kept.forms : []) {
      const [key, draft] = Array.isArray(entry) ? entry : []
      if (typeof key === 'string' && isFormDraft(draft) && !begun(forms.get(key))) forms.set(key, draft)
    }
    for (const entry of Array.isArray(kept.places) ? kept.places : []) {
      const [key, gid] = Array.isArray(entry) ? entry : []
      if (typeof key === 'string' && typeof gid === 'string' && !places.has(key)) places.set(key, gid)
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

  return { messages, answers, forms, ended, answered, message, answer, settle, begin, written, drop, lose, regain, reset, keep, restore, forget }
})
