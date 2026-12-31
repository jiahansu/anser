/** Faces inside sentences (`lib/faces.ts`): before the right name in every language, and never a character more in the text. */
import { createPinia } from 'pinia'
import { describe, expect, it } from 'vitest'
import { createApp, nextTick } from 'vue'
import type { OpOut, SystemEvent } from '../../src/api/types.ts'
import AppAvatar from '../../src/components/AppAvatar.vue'
import FaceText from '../../src/components/FaceText.vue'
import { eventText } from '../../src/i18n/events.ts'
import { i18n, LOCALES, setLocale } from '../../src/i18n/index.ts'
import { endPicture, faced, faceOf, partOf, pieces, type Face } from '../../src/lib/faces.ts'
import { announcedBy, fileNote, lineOf, pauseReason, preview, questionState, senderName } from '../../src/lib/format.ts'
import { describeOp } from '../../src/lib/ops.ts'
import { agent, file, message, person, question, sender, user } from './samples.ts'

const ann: Face = { ...person('u-1', 'ann'), picture: '/api/pictures/a' }
const bob: Face = { ...person('u-2', 'bob'), picture: null }
/** `[ann]ann`: a face and what stands behind it. */
function drawn(say: (faces: Face[]) => string): string {
  const faces: Face[] = []
  const text = say(faces)
  return pieces(text, faces)
    .map(({ face, first, rest }) => (face ? `[${face.name}]` : '') + first + rest)
    .join('')
}
const event = (type: SystemEvent['type'], facts: Partial<SystemEvent>): SystemEvent => ({
  ...{ group: 'G', agent: null, old_name: null, lead: null, person: null, by: null, reason: null, limit: null, days: null, inviter: null, names: null, by_picture: null, person_picture: null },
  type,
  ...facts,
})
const op = (action: string, over: Partial<OpOut>): OpOut => ({ id: 'o', created_at: '2026-01-01T00:00:00Z', actor: { ...user('u-1', 'ann'), picture: '/api/pictures/a' }, action, group: { id: 'g', name: 'G' }, agent: null, user: null, detail: {}, ...over })

describe('a sentence with faces', () => {
  it('has each before its name, wherever the language puts it', async () => {
    const invited = event('person_joined', { by: 'ann', by_picture: '/api/pictures/a', person: 'bob' })
    const seen: string[] = []
    for (const lang of LOCALES) {
      await setLocale(lang)
      const text = eventText({ text: 'stored', event: invited })
      const faces: Face[] = []
      eventText({ text: 'stored', event: invited }, faces)
      expect(faces).toEqual([{ name: 'ann', picture: '/api/pictures/a' }, { name: 'bob', picture: null }])
      const shown = drawn((all) => eventText({ text: 'stored', event: invited }, all))
      expect(shown).toBe(text.replace('ann', '[ann]ann').replace('bob', '[bob]bob'))
      seen.push(shown)
    }
    expect(new Set(seen).size).toBe(LOCALES.length)
  })

  it('is the plain one without the faces: in notices, for a screen reader, when it is copied', async () => {
    const now = new Date('2026-01-02T00:00:00Z')
    const from = { ...user('u-1', 'ann'), picture: ann.picture }
    const byAgent = { sender: sender({ owner: { ...person('u-2', 'bob') } }), mine: false, created_at: '2026-01-01T00:00:00Z' }
    const written = { sender: from, text: 'hello' }
    const says: [string, (faces?: Face[]) => string, string[]][] = [
      ['sender', (faces) => senderName({ sender: from, mine: false }, faces), ['ann']],
      ['you', (faces) => senderName({ sender: from, mine: true }, faces), ['ann']],
      ['an agent', (faces) => senderName({ sender: sender(), mine: false }, faces), []],
      ['in the list', (faces) => preview(message(written), false, faces), ['ann']],
      ['in the list, the other side of a private chat', (faces) => preview(message(written), true, faces), []],
      ['in the list, a file that is gone', (faces) => lineOf(message({ kind: 'file', text: '', file: file({ state: 'deleted' }) }), faces), []],
      ['a system message', (faces) => preview(message({ kind: 'system', event: event('resumed', { by: 'ann' }) }), false, faces), ['ann']],
      ['whose agent wrote the announcement', (faces) => announcedBy(byAgent, 'u-9', now, faces), ['bob']],
      ['who wrote it', (faces) => announcedBy({ ...byAgent, sender: from }, 'u-9', now, faces), ['ann']],
      ['a deleted file', (faces) => fileNote(file({ state: 'deleted', deleted_by: person('u-2', 'bob') }), now, faces), ['bob']],
      ['who paused', (faces) => pauseReason({ pause_reason: 'user', paused_by: person('u-2', 'bob') }, faces), ['bob']],
      ['who is asked', (faces) => questionState(question({ can_answer: false, to: person('u-2', 'bob') }), faces), ['bob']],
      ['the log: whoever did it has their face beside the row', (faces) => describeOp(op('person_joined', { user: person('u-2', 'bob') }), faces), ['bob']],
      ['the log: a person alone', (faces) => describeOp(op('group_created', {}), faces), []],
      ['the log: what somebody did with their own', (faces) => describeOp(op('file_deleted', { user: person('u-1', 'ann') }), faces), []],
    ]
    for (const lang of LOCALES) {
      await setLocale(lang)
      for (const [what, say, names] of says) {
        const faces: Face[] = []
        const text = say(faces)
        expect(faces.map(({ name }) => name), what).toEqual(names)
        expect(pieces(text, faces).map(({ first, rest }) => first + rest).join(''), what).toBe(say())
        expect(pieces(text, faces).filter(({ face }) => face).length, what).toBe(names.length)
        expect(say(), what).not.toMatch(/\u{fdd0}/u)
      }
    }
  })

  it('keeps the first word behind a face whole, of a long one its first letter, and none where the sentence goes on', () => {
    const first = (text: string, name: string) => pieces(faced(text, { name, picture: null }, []), [{ name, picture: null }])[0]!.first
    expect(first('Ann Lin asks', 'Ann Lin')).toBe('Ann')
    expect(first('王小明問', '王小明')).toBe('王小明')
    expect(first('你：好', 'ann')).toBe('你')
    expect(first('You: hello', 'ann')).toBe('You')
    expect(first('someone.with.a.long@example.com', 'someone.with.a.long@example.com')).toBe('s')
    expect(pieces(`x ${faced('𠮷野', ann, [])} y`, [ann])).toEqual([{ face: null, first: '', whole: false, rest: 'x ' }, { face: ann, first: '𠮷', whole: false, rest: '野 y' }])
    expect(pieces(`Asks ${faced('', ann, [])}`, [ann])).toEqual([{ face: null, first: '', whole: false, rest: 'Asks ' }, { face: ann, first: '', whole: false, rest: '' }])
    // Read from the right: whole, but in no box of its own, which would turn the order of the words round.
    for (const name of ['محمد علي', 'דוד לוי'])
      expect(pieces(faced(name, { name, picture: null }, []), [{ name, picture: null }])[0]).toMatchObject({ first: name.split(' ')[0], whole: false, rest: ` ${name.split(' ')[1]}` })
    expect(pieces('no face', [])).toEqual([{ face: null, first: '', whole: false, rest: 'no face' }])
    expect(pieces('', [])).toEqual([])
  })

  it('can be cut where a word that was searched for begins and ends', () => {
    const say = (faces: Face[]) => `${faced('ann', ann, faces)} let ${faced('bob', bob, faces)} in`
    const cut = (from: number, to: number) => drawn((faces) => partOf(say(faces), from, to))
    expect([cut(0, 8), cut(8, 11), cut(11, Infinity)]).toEqual(['[ann]ann let ', '[bob]bob', ' in'])
    expect([cut(0, 1), cut(1, 9)]).toEqual(['[ann]a', 'nn let [bob]b'])
    expect(cut(4, 4)).toBe('')
  })

  it('takes none from a text that somebody typed', () => {
    const typed = '\u{fdd0}7\u{fdd0}hello'
    expect(drawn((faces) => preview(message({ sender: user('u-1', 'ann'), text: typed }), false, faces))).toMatch(/^\[ann\]ann.*hello$/)
  })
})

describe('the picture of a person', () => {
  function show(component: typeof AppAvatar | typeof FaceText, props: Record<string, unknown>): HTMLElement {
    const root = document.createElement('div')
    createApp(component, props).use(createPinia()).use(i18n).mount(root)
    return root
  }

  it('has the letter behind it, which is no text, and is read out nowhere', () => {
    const root = show(AppAvatar, { user: ann, size: 36 })
    const face = root.querySelector('.avatar')!
    expect([face.getAttribute('aria-hidden'), face.getAttribute('data-letter'), root.textContent]).toEqual(['true', 'A', ''])
    expect([face.querySelector('img')!.getAttribute('src'), face.querySelector('img')!.getAttribute('alt')]).toEqual(['/api/pictures/a', ''])
    expect(show(AppAvatar, { user: bob }).querySelector('img')).toBeNull()
    expect(show(AppAvatar, { user: 'new@example.com' }).querySelector('.avatar')!.getAttribute('data-letter')).toBe('N')
    expect(faceOf({ display_name: '', email: 'a@example.com', picture: null }).name).toBe('a@example.com')
  })

  it('is shown nowhere once it is over, also where its address still stands', async () => {
    const root = show(AppAvatar, { user: { name: 'cat', picture: '/api/pictures/c' } })
    expect(root.querySelector('img')).not.toBeNull()
    endPicture('c')
    await nextTick()
    expect(root.querySelector('img')).toBeNull()
  })

  it('stands on the corner of an agent, whose brand alone is read out', () => {
    const { brand, owner } = agent('a-1')
    const root = show(AppAvatar, { brand, owner: { ...owner, picture: '/api/pictures/a' }, size: 44 })
    expect(root.querySelectorAll('.avatar').length).toBe(2)
    expect(root.querySelectorAll('.corner[aria-hidden=true] img').length).toBe(1)
    expect(root.querySelectorAll('[role=img][aria-label]').length).toBe(1)
    expect(show(AppAvatar, { brand, owner: null }).querySelector('.corner')).toBeNull()
  })

  it('is drawn in a sentence without a character more', () => {
    const say = (faces: Face[]) => `${faced('ann', ann, faces)} asks ${faced('bob', bob, faces)}.`
    const root = show(FaceText, { say })
    expect(root.textContent).toBe('ann asks bob.')
    expect([...root.querySelectorAll('.faced')].map((one) => one.textContent)).toEqual(['ann', 'bob'])
  })
})
