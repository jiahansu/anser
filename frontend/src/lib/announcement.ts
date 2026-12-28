/** The text of an announcement (section 4), for the page and its mock. */

/** Draws nothing at all, or nobody can say what: control and format characters, private use. No text, so `check-i18n` need not
    know them: hence the braces. */
const UNSEEN =
  /[\u{0}-\u{8}\u{e}-\u{1f}\u{7f}-\u{9f}\u{ad}\u{34f}\u{61c}\u{1160}\u{17b4}\u{17b5}\u{180b}-\u{180f}\u{200b}-\u{200f}\u{202a}-\u{202e}\u{2060}-\u{206f}\u{e000}-\u{f8ff}\u{fe00}-\u{fe0f}\u{feff}\u{fff0}-\u{fffb}\u{13430}-\u{1343f}\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}\u{f0000}-\u{10ffff}]+/gu
const BLACK_FLAG = '\u{1f3f4}'
/** The flags of England, Scotland and Wales: a black flag, and these behind it. */
const FLAG_TAGS = ['gbeng', 'gbsct', 'gbwls'].map((land) => String.fromCodePoint(...[...land].map((letter) => 0xe0000 + letter.codePointAt(0)!), 0xe007f))
/** What a person sees of a text: the rule of `visible` in backend/app/services/checks.py. A sign keeps the choice between its
    colored and its plain form, and one joiner to the sign behind it. */
export const visible = (text: string): string =>
  text
    .replace(/\r\n|[\r\v\f\u{85}\u{2028}\u{2029}]/gu, '\n')
    .replace(/[\u{115f}\u{2800}\u{3164}\u{ffa0}]/gu, ' ')
    .replace(UNSEEN, (run: string, at: number, whole: string) => {
      const flag = whole.startsWith(BLACK_FLAG, at - BLACK_FLAG.length) && FLAG_TAGS.find((tags) => run.startsWith(tags))
      if (flag) return flag
      if (!/\S/.test(whole.charAt(at - 1))) return ''
      const kept = /^[\u{fe0e}\u{fe0f}]?[\u{200c}\u{200d}]?/u.exec(run)![0]
      return /\S/.test(whole.charAt(at + run.length)) ? kept : kept.replace(/[\u{200c}\u{200d}]$/u, '')
    })
/** An announcement as the server stores it: without what nobody sees, and with one empty line in a row at most. */
export const announcementText = (typed: string): string => visible(typed).replace(/\n(?:[^\S\n]*\n){2,}/g, '\n\n').trim()
