import { createRouter, createWebHistory, type RouterHistory } from 'vue-router'
import AboutPage from './pages/AboutPage.vue'
import AddComputerPage from './pages/AddComputerPage.vue'
import AgentPage from './pages/AgentPage.vue'
import BackupPage from './pages/BackupPage.vue'
import ComputerPage from './pages/ComputerPage.vue'
import ConnectPage from './pages/ConnectPage.vue'
import DirectPage from './pages/DirectPage.vue'
import GroupPage from './pages/GroupPage.vue'
import HelpPage from './pages/HelpPage.vue'
import HomePage from './pages/HomePage.vue'
import LoginPage from './pages/LoginPage.vue'
import LogPage from './pages/LogPage.vue'
import MissingPage from './pages/MissingPage.vue'
import PersonPage from './pages/PersonPage.vue'
import ProfilePage from './pages/ProfilePage.vue'
import SearchPage from './pages/SearchPage.vue'
import StandingPage from './pages/StandingPage.vue'
import TodoPage from './pages/TodoPage.vue'
import UsersPage from './pages/UsersPage.vue'
import type { MessageKey } from './i18n/index.ts'
import { useChats } from './stores/chats.ts'
import { safeNext, useSession } from './stores/session.ts'

export type Tab = 'chats' | 'todo' | 'people' | 'agents' | 'log' | 'help' | 'about' | 'me'

declare module 'vue-router' {
  interface RouteMeta {
    tab?: Tab
    /** Left column. Without one the main pane takes its place. */
    list?: 'chats' | 'people' | 'agents' | 'computers' | 'me'
    /** Right column. */
    info?: 'group' | 'agent'
    /** The one pane a phone shows. `page` (a tab of its own) keeps the bottom tabs, `main` and `info` have a back button instead. */
    view?: 'list' | 'main' | 'info' | 'page'
    /** The page's title, as a key of the catalogues. Pages about one group, agent or person have none: App.vue uses its name. */
    titleKey?: MessageKey
  }
}

export function makeRouter(history: RouterHistory = createWebHistory()) {
  const router = createRouter({
    history,
    routes: [
      { path: '/', redirect: '/chats' },
      { path: '/login', name: 'login', component: LoginPage, meta: { titleKey: 'shell.title.login' } },

      {
        path: '/chats',
        name: 'chats',
        component: HomePage,
        props: () => ({ textKey: 'shell.home.chats', next: useChats().last }),
        meta: { tab: 'chats', list: 'chats', view: 'list', titleKey: 'common.page.chats' },
      },
      { path: '/g/:gid', name: 'group', component: GroupPage, props: true, meta: { tab: 'chats', list: 'chats', info: 'group', view: 'main' } },
      { path: '/g/:gid/info', name: 'group-info', component: GroupPage, props: true, meta: { tab: 'chats', list: 'chats', info: 'group', view: 'info' } },
      { path: '/a/:aid', name: 'direct', component: DirectPage, props: true, meta: { tab: 'chats', list: 'chats', info: 'agent', view: 'main' } },
      { path: '/a/:aid/info', name: 'direct-info', component: DirectPage, props: true, meta: { tab: 'chats', list: 'chats', info: 'agent', view: 'info' } },
      { path: '/p/:uid', name: 'person', component: PersonPage, props: true, meta: { tab: 'chats', list: 'chats', view: 'main' } },
      { path: '/search', name: 'search', component: SearchPage, meta: { tab: 'chats', list: 'chats', view: 'main', titleKey: 'common.page.search' } },

      { path: '/todo', name: 'todo', component: TodoPage, meta: { tab: 'todo', list: 'chats', view: 'page', titleKey: 'common.page.todo' } },

      {
        path: '/people',
        name: 'people',
        component: HomePage,
        props: { textKey: 'shell.home.people' },
        meta: { tab: 'people', list: 'people', view: 'list', titleKey: 'common.page.people' },
      },

      {
        path: '/agents',
        name: 'agents',
        component: HomePage,
        props: { textKey: 'shell.home.agents' },
        meta: { tab: 'agents', list: 'agents', view: 'list', titleKey: 'common.page.agents' },
      },
      { path: '/agents/:aid', name: 'agent', component: AgentPage, props: true, meta: { tab: 'agents', list: 'agents', info: 'agent', view: 'main' } },
      { path: '/agents/:aid/info', name: 'agent-info', component: AgentPage, props: true, meta: { tab: 'agents', list: 'agents', info: 'agent', view: 'info' } },

      {
        path: '/computers',
        name: 'computers',
        component: HomePage,
        props: { textKey: 'computer.home' },
        meta: { tab: 'agents', list: 'computers', view: 'list', titleKey: 'computer.tab' },
      },
      { path: '/computers/new', name: 'computer-new', component: AddComputerPage, meta: { tab: 'agents', list: 'computers', view: 'main', titleKey: 'computer.add' } },
      { path: '/computers/:lid', name: 'computer', component: ComputerPage, props: true, meta: { tab: 'agents', list: 'computers', view: 'main', titleKey: 'computer.tab' } },

      {
        path: '/me',
        name: 'me',
        component: HomePage,
        props: { textKey: 'shell.home.account', next: '/me/profile' },
        meta: { tab: 'me', list: 'me', view: 'list', titleKey: 'common.page.account' },
      },
      { path: '/me/profile', name: 'profile', component: ProfilePage, meta: { tab: 'me', list: 'me', view: 'main', titleKey: 'common.page.profile' } },
      { path: '/me/connect', name: 'connect', component: ConnectPage, meta: { tab: 'me', list: 'me', view: 'main', titleKey: 'common.page.connect' } },
      { path: '/me/users', name: 'users', component: UsersPage, meta: { tab: 'me', list: 'me', view: 'main', titleKey: 'common.page.users' } },
      { path: '/me/standing', name: 'standing', component: StandingPage, meta: { tab: 'me', list: 'me', view: 'main', titleKey: 'common.page.standing' } },
      { path: '/me/backup', name: 'backup', component: BackupPage, meta: { tab: 'me', list: 'me', view: 'main', titleKey: 'common.page.backup' } },

      // Pages of their own, not a part of the account. A phone reaches them from the account menu.
      { path: '/log', name: 'log', component: LogPage, meta: { tab: 'log', view: 'main', titleKey: 'common.page.log' } },
      { path: '/help', name: 'help', component: HelpPage, meta: { tab: 'help', view: 'main', titleKey: 'common.page.help' } },
      { path: '/about', name: 'about', component: AboutPage, meta: { tab: 'about', view: 'main', titleKey: 'common.page.about' } },

      { path: '/:rest(.*)*', name: 'missing', component: MissingPage, meta: { view: 'page', titleKey: 'shell.title.missing' } },
    ],
  })

  router.beforeEach(async (to) => {
    const session = useSession()
    // Unreachable server: App.vue says so and lets the user try again.
    if (!session.known) await session.load().catch(() => {})
    if (!session.known) return true
    if (session.me) return to.name === 'login' ? safeNext(to.query.next) : true
    if (to.name === 'login') return true
    // A session that ran out comes back without a click, when the account at Microsoft or Google is still signed in.
    if (await session.renew(to.fullPath)) return false
    return { name: 'login', query: to.fullPath === '/chats' ? {} : { next: to.fullPath } }
  })
  router.afterEach((to, _from, failure) => {
    if (!failure && (to.name === 'group' || to.name === 'direct' || to.name === 'person')) useChats().last = to.path
  })
  return router
}
