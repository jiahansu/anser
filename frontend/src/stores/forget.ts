/**
 * The one function that forgets a group this user may not see (any more): a 404 of the group itself, or leaving it. Nothing
 * of it stays in memory or on the screen; `lib/lost.ts` keeps late answers from putting it back. A deleted group is not
 * lost: it answers, and stays readable.
 */
import { lose, sightChanged } from '../lib/lost.ts'
import { notify } from '../lib/notify.ts'
import { dropPictures } from '../lib/pictures.ts'
import { useChats } from './chats.ts'
import { useDirectory } from './directory.ts'
import { useDrafts } from './drafts.ts'
import { useOutbox } from './outbox.ts'
import { useThreads } from './threads.ts'

export function forgetGroup(gid: string): void {
  const [chats, directory, drafts, outbox, threads] = [useChats(), useDirectory(), useDrafts(), useOutbox(), useThreads()]
  const again = directory.lost.has(gid)
  // It was in sight in between, and only the group itself could not be read.
  const back = () => chats.chats?.groups.some(({ id }) => id === gid) || threads.shows(gid)
  if (again && !back()) return
  lose(gid)
  drafts.lose(gid)
  outbox.lose(`g:${gid}`)
  threads.lose(gid)
  directory.lose(gid)
  chats.lose(gid)
  dropPictures()
  notify.closeOf(gid)
  sightChanged()
  // What is left of it in other lists: its agents, and how much waits.
  if (!again) void Promise.allSettled([chats.load(), chats.loadTodo(), ...directory.reloadAgents()])
}
