/** What this user sees changes: a group is lost, or one comes into sight. An answer that was on its way when one was lost may
    still show it: it is asked for again. Who does the forgetting: `stores/forget.ts`. */
import { onScopeDispose } from 'vue'

let losses = 0
const onLoss = new Set<(gid: string) => void>()
const onChange = new Set<() => void>()
function during<T>(all: Set<T>, run: T): void {
  all.add(run)
  onScopeDispose(() => all.delete(run), true)
}

/** Every request whose answer may name a group goes through here. */
export async function current<T>(ask: () => Promise<T>): Promise<T> {
  for (;;) {
    const before = losses
    const answer = await ask()
    if (before === losses) return answer
  }
}

/** From here on `current` takes no answer to an earlier question. */
export function lose(gid: string): void {
  losses++
  for (const run of onLoss) run(gid)
}

/** For what a page holds itself, as long as it is there. */
export const onLost = (run: (gid: string) => void): void => during(onLoss, run)

/** Called once a lost group is forgotten, and when a group is in the list that was not. */
export const sightChanged = (): void => onChange.forEach((run) => run())
/** For what mixes groups or names some: to be read from scratch. Patched, it had holes where the messages of a group belong
    that came, and names that the hub would not say any more. */
export const onSight = (run: () => void): void => during(onChange, run)
