/** To start and to close one agent on a computer, wherever it is shown, and what became of the press. */
import { reactive } from 'vue'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { LaunchedAgent, LauncherOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { useLaunchers } from '../stores/launchers.ts'
import { isBusy } from './launch.ts'

/** Nothing that is open or on its way needs a start. */
export const startable = (at: LauncherOut, entry: LaunchedAgent) => at.online && !entry.barred && entry.state !== 'open' && !isBusy(entry.run)
/** Only what was opened from here is closed from here: the id of that run. */
export const closable = (at: LauncherOut, entry: LaunchedAgent) => (at.online && entry.state === 'open' && entry.run?.state === 'open' ? entry.run.id : '')

export function useLaunching() {
  const launchers = useLaunchers()
  const busy = reactive(new Set<string>())
  const failed = reactive(new Map<string, string>())
  async function act(id: string, run: () => Promise<unknown>): Promise<void> {
    if (busy.has(id)) return
    busy.add(id)
    failed.delete(id)
    await run().catch((reason) => failed.set(id, errorText(reason)))
    await launchers.load().catch(() => {})
    busy.delete(id)
  }
  const start = (at: LauncherOut, { agent }: LaunchedAgent) => act(agent.id, () => api.restoreAgents(at.id, [agent.id]))
  const menu = (at: LauncherOut, entry: LaunchedAgent) => [
    { label: t('computer.page.stop'), name: t('computer.page.stopAria', { name: entry.agent.name }), danger: true, run: () => act(entry.agent.id, () => api.stopRun(closable(at, entry))) },
  ]
  return { busy, failed, start, menu }
}
