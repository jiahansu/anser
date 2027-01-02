<script setup lang="ts">
import { IonApp } from '@ionic/vue'
import { computed, nextTick, onBeforeUnmount, ref, watch, watchEffect } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import IconButton from './components/IconButton.vue'
import NavRail from './components/NavRail.vue'
import NewsDialog from './components/NewsDialog.vue'
import { t } from './i18n/index.ts'
import { announce, announcement, isVisible } from './lib/a11y.ts'
import { arrivalText, directNotices, mentionNotices, noticeItems, personNotices } from './lib/format.ts'
import { fresh, markTab, notify } from './lib/notify.ts'
import { dropPictures } from './lib/pictures.ts'
import { wayName } from './lib/ways.ts'
import AccountPage from './pages/AccountPage.vue'
import AgentInfoPane from './panes/AgentInfoPane.vue'
import AgentListPane from './panes/AgentListPane.vue'
import ChatListPane from './panes/ChatListPane.vue'
import ComputerListPane from './panes/ComputerListPane.vue'
import GroupInfoPane from './panes/GroupInfoPane.vue'
import MeMenuPane from './panes/MeMenuPane.vue'
import PeopleListPane from './panes/PeopleListPane.vue'
import { useChats } from './stores/chats.ts'
import { useDirectory } from './stores/directory.ts'
import { useLaunchers } from './stores/launchers.ts'
import { useDrafts } from './stores/drafts.ts'
import { useLive } from './stores/live.ts'
import { useOutbox } from './stores/outbox.ts'
import { useSession } from './stores/session.ts'
import { useThreads } from './stores/threads.ts'

const LISTS = { chats: ChatListPane, people: PeopleListPane, agents: AgentListPane, computers: ComputerListPane, me: MeMenuPane }

const route = useRoute()
const router = useRouter()
const session = useSession()
const chats = useChats()
const directory = useDirectory()
const launchers = useLaunchers()
const drafts = useDrafts()
const threads = useThreads()
const outbox = useOutbox()
const live = useLive()

const root = ref<HTMLElement>()
const gid = computed(() => String(route.params.gid ?? ''))
const aid = computed(() => String(route.params.aid ?? ''))
const uid = computed(() => String(route.params.uid ?? ''))
const list = computed(() => (route.meta.list ? LISTS[route.meta.list] : null))
const columns = computed(() => (!route.meta.list ? 'main' : route.meta.info ? 'info' : 'list'))

/* --- start-up, sign-in and sign-out --- */

const RETRY_MS = 10_000
const retrying = ref(false)
async function retry(asked: boolean): Promise<void> {
  retrying.value = asked
  await session.load().catch(() => {})
  retrying.value = false
  if (session.known && !session.me) await router.replace({ name: 'login', query: { next: route.fullPath } })
}
/** After a restart of the server nobody has to press anything here. */
const knocking = setInterval(() => !session.known && !retrying.value && void retry(false), RETRY_MS)

/** The session ran out while the page was open: back without a click if that works, else to the sign-in page. */
async function leave(): Promise<void> {
  if (session.byHand) return void router.replace({ name: 'login' })
  if (route.name === 'login' || (await session.renew(route.fullPath))) return
  await router.replace({ name: 'login', query: { next: route.fullPath } })
}

watch(
  () => session.me?.id,
  (id, before) => {
    if (before) {
      // The session ran out under an open page: what was being typed waits in the tab for the same account's return.
      if (!id && !session.byHand) {
        outbox.keepNames()
        drafts.keep(before)
      } else drafts.forget()
      // Nothing of one account may be left for the next one.
      live.stop()
      for (const store of [chats, directory, drafts, launchers, outbox, threads]) store.reset()
      dropPictures()
    }
    if (id) {
      if (!before) drafts.restore(id)
      live.start()
    } else if (before) void leave()
  },
  { immediate: true },
)

/* --- title and focus --- */

const title = computed(() => {
  if (!session.known) return ''
  if (session.me && !session.active) return t('shell.title.accountState')
  if (route.meta.titleKey) return t(route.meta.titleKey)
  const group = directory.groups.get(gid.value) ?? chats.chats?.groups.find((item) => item.id === gid.value)
  if (gid.value) return group?.name ?? t('common.label.group')
  if (uid.value) return (directory.persons.get(uid.value) ?? chats.chats?.people.find(({ person }) => person.id === uid.value))?.person.name ?? t('common.label.user')
  // Of one that is out of sight only the chat has the name.
  const name = directory.agent(aid.value)?.name ?? chats.chats?.directs.find(({ agent }) => agent.id === aid.value)?.agent.name ?? t('common.label.agent')
  return route.meta.tab === 'agents' ? t('agentPage.messages.named', { name }) : name
})
// Follows the language as well: the title is read from the catalogues here.
watchEffect(() => {
  const count = session.active && chats.count ? `(${chats.count}) ` : ''
  document.title = `${count}${title.value ? `${title.value} | ` : ''}${t('common.app')}`
  markTab(session.active && chats.count > 0)
})

/** The heading of the pane that just changed, so that keyboard and screen reader start there. */
function focusPane(pane: '.list' | '.info' | '.main', from = ''): void {
  const here = root.value?.querySelector(pane) ?? null
  // Something already put the focus where it belongs, such as the message box after "write to this agent".
  if (isVisible(here) && here.contains(document.activeElement) && document.activeElement !== here) return
  const entry = pane === '.list' && from ? root.value?.querySelector(`.list a[href="${CSS.escape(from)}"]`) : null
  const target = [entry, root.value?.querySelector(`${pane} :is(h1, h2)`), root.value?.querySelector('h1, h2')].find((el) => isVisible(el ?? null))
  if (target instanceof HTMLElement) target.focus()
}

const paneOf = ({ meta }: Pick<typeof route, 'meta'>) => (meta.view === 'list' ? '.list' : meta.view === 'info' ? '.info' : '.main')
/* After every change of the main pane the focus lands on its heading. On a phone, coming back to a list, it lands on the
   entry the user came from. */
let ready = false
const stopFocus = router.afterEach(async (to, from, failure) => {
  if (failure || to.path === from.path) return
  // Asked whether to leave while a file was sent, the person stayed.
  session.visiting = false
  if (!ready) {
    ready = true
    return
  }
  await nextTick()
  requestAnimationFrame(() => focusPane(paneOf(to), from.path))
})

/* An admin decided while the page was open: the whole screen changes without any navigation. */
watch(
  () => session.me?.status,
  async (status, before) => {
    // Not a sign-in: the account was there, stopped at its waiting page.
    if (status !== 'active' || !before || before === 'active') return
    announce(t('shell.approved'))
    await nextTick()
    requestAnimationFrame(() => focusPane(route.meta.view === 'list' ? '.list' : '.main'))
  },
)

/* --- spoken updates and notices outside the page --- */

const openThread = computed(() => {
  if (gid.value) return `g:${gid.value}`
  if (uid.value) return `p:${uid.value}`
  return aid.value ? `${route.meta.tab === 'agents' ? 'h' : 'd'}:${aid.value}` : ''
})
/** Questions read out as they arrived, before the to-do had them. */
const heard = new Set<string>()
const stopArrivals = threads.onArrival((key, messages) => {
  const text = key === openThread.value ? arrivalText(messages) : ''
  if (!text) return
  announce(text)
  for (const { question } of messages) if (question?.can_answer && !chats.todo?.questions.some(({ id }) => id === question.id)) heard.add(question.id)
})
watch(
  () => chats.count,
  (count, before) => {
    // One text at a time is heard: "one more to do" would take the place of the question itself.
    const known = chats.todo?.questions.filter(({ id }) => heard.delete(id)).length ?? 0
    if (chats.todo && before && count > before + known) announce(t('shell.todoGrew', { n: count }))
  },
)
function raiseNew(items: () => Map<string, { title: string; body: string; to?: string; group?: string }> | null): void {
  let noticed: Set<string> | null = null
  watch(items, (now) => {
    for (const [key, item] of fresh(noticed, now ?? new Map())) notify.raise(key, item, () => void router.push(item.to ?? '/todo'), item.group)
    noticed = now && new Set(now.keys())
  })
}
raiseNew(() => chats.todo && noticeItems(chats.todo))
raiseNew(() => chats.chats && directNotices(chats.chats.directs))
raiseNew(() => chats.chats && personNotices(chats.chats.people))
raiseNew(() => chats.chats && mentionNotices(chats.chats.groups))
/** Open from the start, it has nothing to give the focus back to. */
function newsRead(): void {
  // Until then it holds the focus itself.
  void nextTick(() => document.activeElement === document.body && focusPane(paneOf(route)))
}
/** Asked for by the user, for a newer page: everything that was being typed comes along. */
let reloading = false
function reload(): void {
  outbox.keepNames()
  reloading = true
  location.reload()
}
/* A phone drops a tab that is out of sight, and a half-filled form with it. */
const putAway = () => void (session.me && drafts.keep(session.me.id, reloading || session.visiting))
const outOfSight = () => void (document.visibilityState === 'hidden' && putAway())
function onLeft(): void {
  if (session.visiting) outbox.keepNames()
  putAway()
}
/** By the browser's Back from a visit, as it was left: what was put away is taken up as after any visit. */
const onBack = ({ persisted }: PageTransitionEvent) => void (persisted && session.visiting && reload())
document.addEventListener('visibilitychange', outOfSight)
window.addEventListener('pagehide', onLeft)
window.addEventListener('pageshow', onBack)

onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', outOfSight)
  window.removeEventListener('pagehide', onLeft)
  window.removeEventListener('pageshow', onBack)
  clearInterval(knocking)
  stopFocus()
  stopArrivals()
})

const toMain = () => root.value?.querySelector<HTMLElement>('main :is(h1, h2)')?.focus()
</script>

<template>
  <IonApp>
    <div ref="root" class="app">
      <main v-if="!session.known" class="pane-body paper boot">
        <div class="card">
          <h1>{{ t('common.app') }}</h1>
          <!-- An error only after a try has failed: the first answer is simply not there yet. -->
          <p v-if="retrying || !session.unreachable" role="status">{{ t('shell.boot.connecting') }}</p>
          <template v-else>
            <p role="alert">{{ t('shell.boot.unreachable') }}</p>
            <button type="button" class="btn primary" @click="retry(true)">{{ t('common.action.retry') }}</button>
          </template>
        </div>
      </main>
      <main v-else-if="session.renewing" class="pane-body paper boot">
        <div class="card">
          <h1>{{ t('common.app') }}</h1>
          <p role="status">{{ t('shell.boot.renewing', { way: wayName(session.renewing) }) }}</p>
        </div>
      </main>
      <RouterView v-else-if="route.name === 'login'" />
      <AccountPage v-else-if="session.me && !session.active" />
      <!-- Without an account: nothing, the router is on its way to /login. -->
      <template v-else-if="session.active">
        <a href="#main" class="skip" @click.prevent="toMain">{{ t('shell.skip') }}</a>
        <p v-if="!live.connected" class="broken" role="status">
          {{ live.crowded ? t('shell.live.crowded') : t('shell.live.reconnecting') }}
        </p>
        <div v-else-if="live.newer" class="broken" role="status">
          <div class="newer beside">
            <span>{{ t('shell.live.newer') }}</span>
            <IconButton icon="refresh" :label="t('shell.live.reload')" @click="reload" />
          </div>
        </div>
        <div class="grid" :data-cols="columns" :data-view="route.meta.view">
          <NavRail />
          <component :is="list" v-if="list" />
          <main id="main" class="pane main"><RouterView /></main>
          <!-- By the id: a dialog never acts on another one than it was opened for. -->
          <GroupInfoPane v-if="route.meta.info === 'group'" :key="gid" :gid="gid" />
          <AgentInfoPane v-else-if="route.meta.info === 'agent'" :key="aid" :aid="aid" />
        </div>
        <NewsDialog :key="session.me!.id" @closed="newsRead" />
      </template>
    </div>
    <div class="sr-only" aria-live="polite">{{ announcement }}</div>
  </IonApp>
</template>

<style scoped>
.boot {
  display: grid;
  place-items: center;
  padding: 1rem;
}
.boot h1 {
  font-size: 1.375rem;
}
.skip {
  position: absolute;
  top: 0.5rem;
  left: 0.5rem;
  z-index: 10;
  padding: 0.625rem 1rem;
  border-radius: 8px;
  background: var(--white);
  color: var(--navy);
  font-weight: 700;
}
.skip:not(:focus) {
  width: 1px;
  height: 1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
}
.broken {
  flex: none;
  padding: 0.375rem 1rem;
  background: var(--gold-tint);
  border-bottom: 1px solid var(--gold-edge);
  text-align: center;
  font-size: 0.875rem;
}
.newer {
  width: fit-content;
  margin-inline: auto;
  gap: 0.25rem 1rem;
}
</style>
