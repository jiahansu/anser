/** What became of each agent, from one look at the computer and what was seen before. No clock, no disk, no process: all comes in. */

/**
 * @typedef {import('./claude-code.mjs').Session & {cli: string, tag: string}} Tagged
 * @typedef {'open' | 'cut' | 'crashed' | 'closed' | 'seen'} State
 * @typedef {{cli: string, session: string, cwd: string | null, state: State, since: number, pid?: number, start?: number | null, ticks?: string, by?: number,
 *   waits_for?: import('./claude-code.mjs').WaitsFor, pressed?: true, cleared?: true, returned?: true}} Known `pressed`: closed because its user pressed for it;
 *   `cleared`: closed because its user went on with another conversation in the same process (`/clear`, `/branch`, `/resume`), which stays noted;
 *   `returned`: open again in that very process. `cwd` null: not known
 * @typedef {{agent_id: string, cli: string, tag: string}} Listed
 */

/** A shutdown ends the programs in any order. */
const SHUTDOWN_MS = 2 * 60_000
/** As long as the hub may still know it, and a good while more. */
const FORGET_MS = 60 * 24 * 3600_000

/**
 * @param {Record<string, Known>} before
 * @param {Tagged[]} sessions every one on this computer; what is no agent of this user goes no further than this function
 * @param {Listed[]} list the hub's
 * @param {{now: number, first: boolean, last: number | null, stopped: boolean, tagOf: (cli: string, session: string) => string}} at `first`: first look since the launcher came; `last`: its last
 *   sign of life before that; `stopped`: then it went by a command of its own, not with the computer
 * @returns {Record<string, Known>}
 */
export function judge(before, sessions, list, at) {
  /** @type {Record<string, Known>} */
  const after = {}
  for (const { agent_id, cli, tag } of list) {
    const old = before[agent_id]
    // Its conversation is another one by now: what was known of the old one is not about this agent any more.
    const still = old?.cli === cli && at.tagOf(cli, old.session) === tag ? old : undefined
    const now = next(still, sessions.filter((one) => one.cli === cli && one.tag === tag), sessions, at)
    if (now) after[agent_id] = now
  }
  // Missing in the list is no order: followed on by the conversation that it had, told to nobody, and forgotten only when long over.
  for (const [agent_id, old] of Object.entries(before)) {
    if (list.some((one) => one.agent_id === agent_id)) continue
    const now = next(old, sessions.filter((one) => one.cli === old.cli && one.id === old.session), sessions, at)
    if (now && (now.state === 'open' || at.now - now.since <= FORGET_MS)) after[agent_id] = now
  }
  return after
}

/** The process that it was seen open in, by what its CLI says of it, number and start. Not certain is no: the hub takes back what waits there, or
 * brings it there again.
 * @param {Known} old @param {Tagged} one */
function isSame(old, one) {
  if (one.process !== 'alive' || one.pid !== old.pid) return false
  if (old.ticks !== undefined && one.ticks !== undefined) return old.ticks === one.ticks
  if (old.start && one.start) return old.start === one.start
  return old.by !== undefined && old.by === one.by
}

/** @param {Known | undefined} old @param {Tagged[]} mine @param {Tagged[]} all @param {Parameters<typeof judge>[3]} at @returns {Known | undefined} */
function next(old, mine, all, { now, first, last, stopped }) {
  const living = mine.filter((one) => one.process === 'alive')
  const here = living.find((one) => one.pid === old?.pid) ?? living[0]
  if (here) {
    const { cli, id: session, pid, start, ticks, by, waits_for } = here
    const cwd = here.cwd ?? old?.cwd ?? null
    // Open elsewhere too: nobody knows which of them waits.
    const returned = old && isSame(old, here) && (old.returned || (old.cleared && living.length === 1))
    return { cli, session, cwd, state: 'open', since: old?.state === 'open' ? old.since : now, pid, start, ticks, by, waits_for, ...(returned && { returned }) }
  }
  const unsure = mine.find((one) => one.process === 'unknown')
  // Neither open nor ended: what was known stays.
  if (unsure) return old ?? over(unsure.cli, unsure.id, unsure.cwd, 'seen', now)
  const left = mine.find((one) => one.process === 'gone')
  if (old?.state === 'open' && all.some((one) => one.cli === old.cli && one.id !== old.session && isSame(old, one))) {
    const { pid, start, ticks, by } = old
    return { ...over(old.cli, old.session, old.cwd, 'closed', now), pid, start, ticks, by, cleared: true }
  }
  if (old?.state === 'open') {
    // What others before it left behind may still lie there.
    const mark = mine.some((one) => one.process === 'gone' && one.pid === old.pid)
    const state = first ? (mark || !stopped ? 'cut' : 'seen') : mark ? 'crashed' : 'closed'
    return over(old.cli, old.session, old.cwd, state, now)
  }
  if (old) {
    const withIt = first && !stopped && !old.pressed && !old.cleared && (old.state === 'closed' || old.state === 'crashed') && last !== null && old.since >= last - SHUTDOWN_MS
    return withIt ? { ...old, state: 'cut' } : old
  }
  return left && over(left.cli, left.id, left.cwd, 'cut', now)
}

/** @param {string} cli @param {string} session @param {string | null} cwd @param {State} state @param {number} since @returns {Known} */
const over = (cli, session, cwd, state, since) => ({ cli, session, cwd, state, since })
