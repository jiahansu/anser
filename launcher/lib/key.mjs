/** The launcher's key and what is made of it (contract, section 17). */
import { createHash, createHmac, randomBytes } from 'node:crypto'

/** @param {string} text */
const sha256 = (text) => createHash('sha256').update(text).digest()

export const makeKey = () => `lk_${randomBytes(32).toString('base64url')}`

/** @param {unknown} key @returns {key is string} */
export const isKey = (key) => typeof key === 'string' && /^lk_[A-Za-z0-9_-]{43}$/.test(key)

/** What the hub calls this conversation to this launcher: both can make it, and it tells nobody else the session id.
 * @param {string} key @param {string} cli @param {string} session */
export const tagOf = (key, cli, session) => createHmac('sha256', sha256(key)).update(sha256(`${cli}:${session}`)).digest('hex')

/** The same conversation to the hub, where it has to be told which one it is. @param {string} cli @param {string} session */
export const sessionHash = (cli, session) => sha256(`${cli}:${session}`).toString('hex')

/** Name of the lock of a conversation: shared by the launchers of all hubs on this account. @param {string} cli @param {string} session */
export const lockName = (cli, session) => `${sha256(`lock:${cli}:${session}`).toString('hex').slice(0, 32)}.lock`
