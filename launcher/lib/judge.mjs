/** What became of each agent, from one look at the computer and what was seen before. No clock, no disk, no process: all comes in. */

/**
 * @typedef {import('./claude-code.mjs').Session & {cli: string, tag: string}} Tagged
 * @typedef {'open' | 'cut' | 'crashed' | 'closed' | 'seen'} State
 * @typedef {{cli: string, session: string, cwd: string, state: State, since: number, pid?: number,
 *   waits_for?: import('./claude-code.mjs').WaitsFor, pressed?: true}} Known `pressed`: closed because its user pressed for it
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
    const now = next(still, sessions.filter((one) => one.cli === cli && one.tag === tag), at)
    if (now) after[agent_id] = now
  }
  // Missing in the list is no order: followed on by the conversation that it had, told to nobody, and forgotten only when long over.
  for (const [agent_id, old] of Object.entries(before)) {
    if (list.some((one) => one.agent_id === agent_id)) continue
    const now = next(old, sessions.filter((one) => one.cli === old.cli && one.id === old.session), at)
    if (now && (now.state === 'open' || at.now - now.since <= FORGET_MS)) after[agent_id] = now
  }
  return after
}

/** @param {Known | undefined} old @param {Tagged[]} mine @param {Parameters<typeof judge>[3]} at @returns {Known | undefined} */
function next(old, mine, { now, first, last, stopped }) {
  const living = mine.filter((one) => one.process === 'alive')
  const here = living.find((one) => one.pid === old?.pid) ?? living[0]
  if (here) {
    const { cli, id: session, cwd, pid, waits_for } = here
    return { cli, session, cwd, state: 'open', since: old?.state === 'open' ? old.since : now, pid, waits_for }
  }
  const unsure = mine.find((one) => one.process === 'unknown')
  // Neither open nor ended: what was known stays.
  if (unsure) return old ?? over(unsure.cli, unsure.id, unsure.cwd, 'seen', now)
  const left = mine.find((one) => one.process === 'gone')
  if (old?.state === 'open') {
    // What others before it left behind may still lie there.
    const mark = mine.some((one) => one.process === 'gone' && one.pid === old.pid)
    const state = first ? (mark || !stopped ? 'cut' : 'seen') : mark ? 'crashed' : 'closed'
    return over(old.cli, old.session, old.cwd, state, now)
  }
  if (old) {
    const withIt = first && !stopped && !old.pressed && (old.state === 'closed' || old.state === 'crashed') && last !== null && old.since >= last - SHUTDOWN_MS
    return withIt ? { ...old, state: 'cut' } : old
  }
  return left && over(left.cli, left.id, left.cwd, 'cut', now)
}

/** @param {string} cli @param {string} session @param {string} cwd @param {State} state @param {number} since @returns {Known} */
const over = (cli, session, cwd, state, since) => ({ cli, session, cwd, state, since })
