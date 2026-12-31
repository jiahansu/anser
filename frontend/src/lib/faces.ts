/** People's faces inside a sentence: before the name, wherever a language puts it. A function that words a sentence takes `faces`
    and hands each name it fills in to `faced`; `FaceText.vue` draws the result. Without `faces` the text is plain, as notices and
    screen-reader labels need it. */
import { reactive } from 'vue'
import type { PersonPicture } from '../api/types.ts'

/** `UserRef` and a `Sender` that is a person are ones. */
export interface Face {
  name: string
  picture: PersonPicture
}
/** An account by the name it is shown with. */
export const faceOf = (user: { display_name: string; email: string; picture: PersonPicture }): Face => ({ name: user.display_name || user.email, picture: user.picture })

/** Pictures that are no more, by the name in their address: a page that was read before must not go on showing them. */
const over = reactive(new Set<string>())
export const endPicture = (name: string): void => void over.add(name)
const nameIn = (address: string): string => address.slice(address.lastIndexOf('/') + 1)
export const isOver = (address: string): boolean => over.has(nameIn(address))

/** The addresses that this page has shown. */
const shown = new Set<string>()
export const showedPicture = (address: string): void => void shown.add(address)
/** After a time without hints: ends those that are no more. Gives their names. */
export async function endMissed(): Promise<string[]> {
  const gone = async (address: string) => (await fetch(address, { cache: 'no-cache' }).catch(() => null))?.status === 404
  const names = await Promise.all([...shown].filter((address) => !isOver(address)).map(async (address) => ((await gone(address)) ? [nameIn(address)] : [])))
  names.flat().forEach(endPicture)
  return names.flat()
}

/** Around the place in `faces`. A noncharacter, for use inside a program; a message that holds it all the same can show no face
    but one of this very sentence. */
const SIGN = '\u{fdd0}'
/** `text`: what stands behind the face, the name or "you"; empty where the catalogue's sentence goes on with it. */
export const faced = (text: string, who: Face | null | undefined, faces?: Face[]): string => (faces && who ? `${SIGN}${faces.push(who) - 1}${SIGN}${text}` : text)

/** From one place of the plain text to another, with the faces in it: each stays with the letter behind it. */
export function partOf(text: string, from: number, to: number): string {
  let [at, part] = [0, '']
  for (const [bit] of text.matchAll(new RegExp(`${SIGN}\\d+${SIGN}|[^]`, 'gu'))) {
    if (at >= from && at < to) part += bit
    if (bit[0] !== SIGN) at += bit.length
  }
  return part
}

/** A face, the first word behind it, which stays on its line, and the rest; or text alone. */
export interface Piece {
  face: Face | null
  first: string
  /** `first` is a word to its end, and may become a box of its own. */
  whole: boolean
  rest: string
}
/** Hebrew, Arabic and their neighbours: in a box of its own a word would stand left of the one after it. */
const LEFTWARD = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/
/** Whole: half a word would be read out as two. Of a long one, which may have to be broken, the first letter. */
function firstWord(text: string, name = ''): { first: string; whole: boolean } {
  const word = (name && text.startsWith(name) ? /^\S+/u.exec(name) : /^[\p{Script=Latin}\p{N}]+/u.exec(text))?.[0] ?? ''
  const [letter = ''] = text
  const short = !!word && [...word].length <= 12
  return { first: short ? word : letter, whole: short && !LEFTWARD.test(word) }
}
export function pieces(text: string, faces: Face[]): Piece[] {
  const [before = '', ...found] = text.split(new RegExp(`${SIGN}(\\d+)${SIGN}`, 'u'))
  const all: Piece[] = before ? [{ face: null, first: '', whole: false, rest: before }] : []
  for (let i = 0; i < found.length; i += 2) {
    const face = faces[Number(found[i])] ?? null
    const start = firstWord(found[i + 1]!, face?.name)
    all.push({ face, ...start, rest: found[i + 1]!.slice(start.first.length) })
  }
  return all
}
