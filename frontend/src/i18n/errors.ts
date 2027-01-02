/** A refusal in the page's language (doc/architecture.md section 15): worded from `error.code` and the facts beside
    it. Texts: `errors` in the catalogues, one per code of `ERROR_CODES`, several where the facts tell cases apart. */
import { LANGUAGES, list, locale, t, tCode } from './index.ts'

type Facts = Record<string, unknown>

const count = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)
/** A number with its thousands apart, as the language in use writes it. */
const grouped = (value: number) => new Intl.NumberFormat(LANGUAGES[locale.value].numbers).format(value)

/** The fields that hold a name: `why` says what is wrong with it. */
const NAMES = ['name', 'display_name', 'alias']

/** The text of a code this version knows. Undefined: none, or the answer lacks a fact that its sentence names. */
function worded(code: string, facts: Facts): string | undefined {
  const status = String(facts.status ?? '')
  switch (code) {
    case 'INVALID_INPUT': {
      const field = String(facts.field ?? '')
      if (NAMES.includes(field)) {
        const [why, limit] = [String(facts.why ?? ''), count(facts.limit)]
        if (why === 'long') return limit === null ? t('errors.INVALID_INPUT.name.other') : t('errors.INVALID_INPUT.name.long', { limit })
        return (/^[a-z_]+$/.test(why) && tCode('errors.INVALID_INPUT.name', why)) || t('errors.INVALID_INPUT.name.other')
      }
      if (field === 'mentions') {
        const limit = count(facts.limit)
        return limit === null ? t('errors.INVALID_INPUT.other') : t('errors.INVALID_INPUT.mentions', { limit })
      }
      // A field as the request body names it: one word, or it is none the page knows.
      return (/^[a-z_]+$/.test(field) && tCode('errors.INVALID_INPUT', field)) || t('errors.INVALID_INPUT.other')
    }
    case 'TOO_LONG': {
      const limit = count(facts.limit)
      // A Chinese character takes three bytes.
      return limit === null ? undefined : t('errors.TOO_LONG', { limit: grouped(limit), chars: grouped(Math.floor(limit / 3)) })
    }
    case 'RATE_LIMITED': {
      const n = count(facts.retry_after)
      // An hour in seconds is no answer.
      return n === null ? undefined : n > 120 ? t('errors.RATE_LIMITED.minutes', { n: Math.ceil(n / 60) }) : t('errors.RATE_LIMITED.other', { n })
    }
    case 'TOO_MANY_DOMAINS': {
      const n = count(facts.limit)
      return n === null ? undefined : t('errors.TOO_MANY_DOMAINS', { n })
    }
    case 'TOO_MANY_LAUNCHERS': {
      const n = count(facts.limit)
      return n === null ? undefined : t('errors.TOO_MANY_LAUNCHERS', { n })
    }
    case 'MORE_WOULD_STAY':
      return Array.isArray(facts.names) && facts.names.length ? t('errors.MORE_WOULD_STAY', { names: list(facts.names.map(String)) }) : undefined
    case 'NAME_TAKEN': {
      const { group, agent, own_name: own, way_out: way } = facts
      if (typeof group !== 'string' || typeof agent !== 'string') return t('errors.NAME_TAKEN.other')
      // By an alias the agent may be new to the reader, and the name that was typed may be the one it calls itself.
      const who = typeof own === 'string' && own !== agent ? t('errors.NAME_TAKEN.both', { agent, own }) : agent
      if (way === 'alias') return t('errors.NAME_TAKEN.alias', { group, who })
      return way === 'remove' ? t('errors.NAME_TAKEN.remove', { group, who }) : t('errors.NAME_TAKEN.group', { group, who })
    }
    case 'QUESTION_CLOSED':
      if (status === 'withdrawn') return t('errors.QUESTION_CLOSED.withdrawn')
      if (status === 'closed') return t('errors.QUESTION_CLOSED.closed')
      if (status === 'expired') return t('errors.QUESTION_CLOSED.expired')
      if (status !== 'answered' || typeof facts.answer !== 'string') return t('errors.QUESTION_CLOSED.other')
      return t(facts.answered_via === 'cli' ? 'errors.QUESTION_CLOSED.answered.cli' : 'errors.QUESTION_CLOSED.answered.web', { answer: facts.answer })
    case 'JOIN_CLOSED':
      if (status === 'active') return t('errors.JOIN_CLOSED.active')
      if (status === 'rejected') return t('errors.JOIN_CLOSED.rejected')
      return status === 'expired' ? t('errors.JOIN_CLOSED.expired') : t('errors.JOIN_CLOSED.other')
    case 'FILE_EXPIRED':
      return status === 'deleted' ? t('errors.FILE_EXPIRED.deleted') : t('errors.FILE_EXPIRED.other')
    case 'USER_STATE':
      if (status === 'pending') return t('errors.USER_STATE.pending')
      if (status === 'active') return t('errors.USER_STATE.active')
      if (status === 'rejected') return t('errors.USER_STATE.rejected')
      return status === 'disabled' ? t('errors.USER_STATE.disabled') : t('errors.USER_STATE.other')
    case 'NOT_LAUNCHABLE': {
      const why = String(facts.why ?? '')
      const said = CODE.test(why) && tCode('computer.error', why)
      return said ? t('common.sentence', { text: said }) : t('errors.NOT_LAUNCHABLE')
    }
    default:
      return tCode('errors', code)
  }
}

/** A code as the server writes one: nothing else is looked up in the catalogue. */
const CODE = /^[A-Z][A-Z0-9_]*$/

/** What to show for a refusal. `message`: the server's own sentence, shown only when the catalogue has no text for the
    code; without one, the general sentence. `code` empty: the request failed in a way that has no code. */
export function refusalText(code: string, facts: Facts = {}, message = ''): string {
  return (CODE.test(code) && worded(code, facts)) || message || t('errors.fallback')
}
