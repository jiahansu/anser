import type { UserRef } from '../api/types.ts'

/** A name, or what is typed to find one, as the two are compared: capitals do not count, and a phone types another apostrophe than
    a computer. The hub's rule: `checks.straight`. The mock shares it; no text. */
export const sought = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/[`\u00b4\u02b9\u02bb-\u02bd\u02c8\u02ca\u02cb\u2018-\u201b\u2032\u2035]/g, "'")
    .replace(/[\u02ba\u201c-\u201f\u2033\u2036]/g, '"')
    // Full width, too.
    .normalize('NFKC')

/** Does somebody else in the list have this name too? Anybody can take any. */
export const isShared = ({ id, name }: UserRef, among: readonly { person: UserRef }[]): boolean => among.some(({ person }) => person.id !== id && sought(person.name) === sought(name))
