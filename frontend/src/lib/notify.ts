/**
 * Notices outside the page (section 12): from an open tab only, with the user's permission, for what waits for this user.
 * Nothing reaches a device where no tab is open: the system sends no mail and no push.
 */
import { computed, ref } from 'vue'

export interface Notice {
  title: string
  body: string
}

/** The user's choice on this device; the browser's own permission is a second switch. */
const CHOICE = 'anser.notify'
const supported = typeof window !== 'undefined' && 'Notification' in window

function choice(value?: boolean): boolean {
  try {
    if (value === undefined) return localStorage.getItem(CHOICE) === '1'
    if (value) localStorage.setItem(CHOICE, '1')
    else localStorage.removeItem(CHOICE)
  } catch {
    // Storage is off: the choice lasts until the page is closed.
  }
  return !!value
}

const wanted = ref(choice())
const permission = ref<NotificationPermission | 'unsupported'>(supported ? Notification.permission : 'unsupported')
const on = computed(() => wanted.value && permission.value === 'granted')

async function turnOn(): Promise<void> {
  if (!supported) return
  permission.value = await Notification.requestPermission()
  wanted.value = choice(permission.value === 'granted')
}
function turnOff(): void {
  wanted.value = choice(false)
}

/** The entries of `now` that were not there at the last look. The first look only takes stock: old items are no news. */
export function fresh<T>(before: ReadonlySet<string> | null, now: ReadonlyMap<string, T>): [string, T][] {
  return before ? [...now].filter(([key]) => !before.has(key)) : []
}

/** Someone who is looking at the page sees the change there. */
const looking = () => document.visibilityState === 'visible' && document.hasFocus()

/** Raised and not closed yet, about a group. */
const raised = new Map<Notification, string>()
/** They name the group and quote from it. */
function closeOf(gid: string): void {
  for (const [shown, group] of raised) if (group === gid) shown.close()
}

/** `group`: the one it is about. */
function raise(key: string, notice: Notice, open: () => void, group?: string): void {
  if (!on.value || looking()) return
  try {
    const shown = new Notification(notice.title, { body: notice.body, tag: key, icon: '/favicon.svg' })
    if (group) raised.set(shown, group)
    shown.onclose = () => raised.delete(shown)
    shown.onclick = () => {
      window.focus()
      open()
      shown.close()
    }
  } catch {
    // Some browsers allow notifications from a service worker only: the mark on the tab icon still shows.
  }
}

/** Marks the tab icon while something waits; works without any permission. Safari keeps the icon that a page came with. */
export function markTab(marked: boolean): void {
  for (const icon of document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')) {
    const now = icon.getAttribute('href')!
    const href = now.replace(/(-marked)?(?=\.\w+$)/, marked ? '-marked' : '')
    if (now !== href) icon.setAttribute('href', href)
  }
}

export const notify = { supported, wanted, permission, on, turnOn, turnOff, raise, closeOf }
