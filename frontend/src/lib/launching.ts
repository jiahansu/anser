/** To start and to close one agent on a computer, wherever it is shown, and what became of the press. */
import { nextTick, reactive, watch } from 'vue'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { LaunchedAgent, LauncherOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { useLaunchers } from '../stores/launchers.ts'
import { announce } from './a11y.ts'
import { isBusy, standing } from './launch.ts'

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

  /** Started here: what becomes of it is heard, until it is back or is not coming. */
  const followed = new Map<string, { name: string; heard: string }>()
  /** Its row, which has the focus since the button went. */
  let row: HTMLElement | null = null
  async function keepFocus(): Promise<void> {
    await nextTick()
    if (document.activeElement === document.body && row?.isConnected) row.focus()
  }
  watch(
    () => launchers.all,
    () => {
      const news: string[] = []
      for (const [id, one] of followed) {
        const entry = launchers.holder(id)?.entry
        if (!entry) continue
        const { text } = standing(entry, new Date())
        if (text !== one.heard) news.push(t('computer.page.now', { name: one.name, state: text }))
        one.heard = text
        if (entry.run && !isBusy(entry.run) && (entry.run.state !== 'open' || entry.run.listening)) followed.delete(id)
      }
      if (news.length) announce(news.join(' '))
      // A row that moves loses it.
      if (row && row === document.activeElement) void keepFocus()
    },
  )
  async function start(at: LauncherOut, entry: LaunchedAgent, { currentTarget: button }: Event): Promise<void> {
    const { id, name } = entry.agent
    const held = button instanceof HTMLElement && button === document.activeElement
    if (held) (row = button.closest<HTMLElement>('li, .item, .has-acts'))?.setAttribute('tabindex', '-1')
    followed.set(id, { name, heard: standing(entry, new Date()).text })
    await act(id, () => api.restoreAgents(at.id, [id]))
    if (failed.has(id)) followed.delete(id)
    await nextTick()
    if (!held || document.activeElement !== document.body) return
    if (button.isConnected) button.focus()
    await keepFocus()
  }
  const menu = (at: LauncherOut, entry: LaunchedAgent) => [
    { label: t('computer.page.stop'), name: t('computer.page.stopAria', { name: entry.agent.name }), danger: true, run: () => act(entry.agent.id, () => api.stopRun(closable(at, entry))) },
  ]
  return { busy, failed, start, menu }
}
