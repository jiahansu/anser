/** What an agent is for (section 2). */
export const MAX_PURPOSE = 200
/** Counted as the server does: signs, not units, and one blank where there are several. */
export const isLong = (text: string): boolean => [...text.trim().replace(/\s+/gu, ' ')].length > MAX_PURPOSE
