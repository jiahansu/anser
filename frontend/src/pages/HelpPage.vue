<script setup lang="ts">
/** How to use the hub, for signed-in people. All of it is text of the catalogues; the hub adds the films' ids and
    two numbers (`GET /help`), and the page stands without them. */
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { api } from '../api/index.ts'
import type { HelpOut } from '../api/types.ts'
import CopyButton from '../components/CopyButton.vue'
import FilmPlayer from '../components/FilmPlayer.vue'
import IconButton from '../components/IconButton.vue'
import IconText from '../components/IconText.vue'
import PaneHeader from '../components/PaneHeader.vue'
import { IN_TERMINAL } from '../i18n/connect.ts'
import { list, t, type MessageKey } from '../i18n/index.ts'
import { duration, fileSize } from '../lib/format.ts'
import { useDirectory } from '../stores/directory.ts'
import { useSession } from '../stores/session.ts'

interface Item {
  title: MessageKey
  text: MessageKey
  /** A second paragraph. */
  more?: MessageKey
  /** Short points under it, what is seldom needed last. */
  points?: MessageKey[]
  /** The page it is about. */
  to?: Page
  /** It sends people to the group details: with the way to the lines that say where those are. */
  details?: true
}
type Page = keyof typeof PAGES
const PAGES = {
  chats: { to: '/chats', label: 'common.page.chats' },
  todo: { to: '/todo', label: 'common.page.todo' },
  agents: { to: '/agents', label: 'common.page.agents' },
  computers: { to: '/computers', label: 'computer.tab' },
  connect: { to: '/me/connect', label: 'common.page.connect' },
  code: { to: '/me/connect?show=code', label: 'common.page.connect' },
  antigravity: { to: '/me/connect?brand=antigravity', label: 'common.page.connect' },
  profile: { to: '/me/profile', label: 'common.page.profile' },
} as const

/** The parts in the order a newcomer needs them. The ids are addresses (`/help#trouble`): people pass them on, so they stay. */
const PARTS: { id: string; heading: MessageKey }[] = [
  { id: 'film', heading: 'help.film.heading' },
  { id: 'start', heading: 'help.start.heading' },
  { id: 'speak', heading: 'help.speak.heading' },
  { id: 'todo', heading: 'help.todo.heading' },
  { id: 'computers', heading: 'help.computers.heading' },
  { id: 'questions', heading: 'help.questions.heading' },
  { id: 'groups', heading: 'help.groups.heading' },
  { id: 'public', heading: 'common.label.publicAgents' },
  { id: 'trouble', heading: 'help.trouble.heading' },
  { id: 'ask', heading: 'help.ask.heading' },
]
const STEPS: Item[] = [
  { title: 'help.start.group.title', text: 'help.start.group.text', to: 'chats' },
  { title: 'help.start.copy.title', text: 'help.start.copy.text', to: 'connect' },
  { title: 'help.start.paste.title', text: 'help.start.paste.text' },
  { title: 'help.start.again.title', text: 'help.start.again.text' },
  { title: 'help.start.tap.title', text: 'help.start.tap.text', to: 'todo' },
  { title: 'help.start.key.title', text: 'help.start.key.text', more: 'help.start.key.answer' },
]
const SAY: { say: MessageKey; then: MessageKey; details?: true }[] = [
  { say: 'help.speak.group.say', then: 'help.speak.group.then' },
  { say: 'help.speak.one.say', then: 'help.speak.one.then', details: true },
  { say: 'help.speak.lead.say', then: 'help.speak.lead.then' },
  { say: 'help.speak.ask.say', then: 'help.speak.ask.then' },
  { say: 'help.speak.file.say', then: 'help.speak.file.then' },
  { say: 'help.speak.check.say', then: 'help.speak.check.then' },
]
const TODO: Item[] = [
  { title: 'help.todo.join.title', text: 'help.todo.join.text' },
  {
    title: 'help.todo.invites.title',
    text: 'help.todo.invites.text',
    points: ['help.todo.invites.points.change', 'help.todo.invites.points.work', 'help.todo.invites.points.ask', 'help.todo.invites.points.where', 'help.todo.invites.points.paste', 'help.todo.invites.points.again'],
  },
  { title: 'help.todo.question.title', text: 'help.todo.question.text' },
  { title: 'help.todo.paused.title', text: 'help.todo.paused.text' },
  { title: 'help.todo.lead.title', text: 'help.todo.lead.text' },
  { title: 'help.todo.offline.title', text: 'help.todo.offline.text' },
]
const COMPUTERS: Item[] = [
  { title: 'computer.add', text: 'help.computers.add.text', points: ['help.computers.add.needs', 'computer.setup.untried'], to: 'computers' },
  { title: 'help.computers.back.title', text: 'help.computers.back.text', more: 'help.computers.back.closed' },
  { title: 'computer.launch.title', text: 'help.computers.new.text' },
  { title: 'help.computers.wait.title', text: 'help.computers.wait.text' },
  { title: 'help.computers.clear.title', text: 'help.computers.clear.text' },
  { title: 'help.computers.rules.title', text: 'help.computers.rules.text' },
]
const GROUPS: (Item & { limits?: true })[] = [
  { title: 'help.groups.read.title', text: 'help.groups.read.text', more: 'help.groups.host' },
  { title: 'people.owner', text: 'help.groups.owner', more: 'help.groups.reach' },
  { title: 'common.label.privateChat', text: 'help.groups.private', to: 'agents' },
  { title: 'help.groups.write.title', text: 'help.groups.write.text' },
  { title: 'announcement.title', text: 'help.groups.announcement' },
  { title: 'common.label.lead', text: 'help.groups.lead' },
  { title: 'help.groups.pause.title', text: 'help.groups.pause.text' },
  { title: 'help.groups.files.title', text: 'help.groups.files.text', limits: true },
  { title: 'help.groups.find.title', text: 'help.groups.find.text' },
  { title: 'help.groups.more.title', text: 'help.groups.more.text' },
  { title: 'help.groups.avatar.title', text: 'help.groups.avatar.text' },
  { title: 'help.groups.end.title', text: 'help.groups.end.text' },
]
/** Where the hub takes them over, and for whoever came a way that has one. */
const PICTURE: Item = { title: 'help.groups.picture.title', text: 'help.groups.picture.text', to: 'profile' }
const TROUBLE: Item[] = [
  { title: 'help.trouble.tools.title', text: 'help.trouble.tools.text' },
  { title: 'help.trouble.empty.title', text: 'help.trouble.empty.text' },
  { title: 'help.trouble.code.title', text: 'help.trouble.code.text', to: 'connect' },
  { title: 'help.trouble.email.title', text: 'help.trouble.email.text' },
  { title: 'help.trouble.wrong.title', text: 'help.trouble.wrong.text' },
  { title: 'help.trouble.silent.title', text: 'help.trouble.silent.text', details: true },
  { title: 'help.trouble.idle.title', text: 'help.trouble.idle.text', to: 'antigravity' },
  { title: 'help.trouble.paused.title', text: 'help.trouble.paused.text', to: 'chats' },
  { title: 'help.trouble.cleared.title', text: 'help.trouble.cleared.text', to: 'connect' },
  { title: 'help.trouble.lost.title', text: 'help.trouble.lost.text', to: 'code' },
  { title: 'help.trouble.group.title', text: 'help.trouble.group.text' },
  { title: 'help.trouble.stranger.title', text: 'help.trouble.stranger.text', to: 'code' },
]

const route = useRoute()
const directory = useDirectory()
const session = useSession()
const root = ref<HTMLElement>()
const facts = shallowRef<HelpOut | null>(null)
const failed = ref(false)

async function load(): Promise<void> {
  try {
    facts.value = await api.help()
    failed.value = false
  } catch {
    failed.value = true
  }
}
async function retry(): Promise<void> {
  await load()
  await nextTick()
  // The pressed button is gone with the failure.
  if (document.activeElement === document.body) show('film')
}
const films = computed(() => (facts.value ? { zh: facts.value.film_zh, en: facts.value.film_en } : null))
const anyFilm = computed(() => !!films.value && Object.values(films.value).some(Boolean))
const limits = computed(() =>
  facts.value ? t('help.groups.files.limits', { size: fileSize(facts.value.file_max_mb * 1024 * 1024), duration: duration(facts.value.file_ttl_hours * 3_600_000) }) : '',
)
const groups = computed<(Item & { limits?: true })[]>(() => (session.me?.picture_ways.length ? [...GROUPS, PICTURE] : GROUPS))
const helpers = computed(() => (directory.agents ?? []).filter((agent) => agent.public).map((agent) => agent.name))

/** The part a link led to, and how far the page was scrolled then. */
let shown: { heading: HTMLElement; at: number } | null = null
/** The heading of a part: seen at the upper edge, and where a screen reader goes on. */
function show(id: string): void {
  const heading = id ? root.value?.querySelector<HTMLElement>(`#${CSS.escape(id)}`) : null
  if (!heading) return
  heading.focus({ preventScroll: true })
  heading.scrollIntoView()
  shown = { heading, at: root.value!.scrollTop }
}
/* What arrives late stands above that part, and Safari does not always hold the place: shown again, unless the reader has
   scrolled on. */
watch([facts, failed, helpers], async () => {
  const before = shown
  if (!before || root.value?.scrollTop !== before.at) return
  await nextTick()
  if (shown !== before) return
  before.heading.scrollIntoView()
  before.at = root.value.scrollTop
})
onMounted(() => {
  void load()
  void directory.loadAgents().catch(() => {})
  show(route.hash.slice(1))
})
watch(
  () => route.hash,
  (hash) => show(hash.slice(1)),
  { flush: 'post' },
)
</script>

<template>
  <PaneHeader top :title="t('common.page.help')" :back="{ to: '/me', label: t('common.back.account') }" />
  <div ref="root" class="pane-body paper pad" tabindex="0" role="region" :aria-label="t('help.content')">
    <div class="help">
      <section class="card" aria-labelledby="what">
        <h2 id="what" tabindex="-1">{{ t('help.what.heading') }}</h2>
        <p>{{ t('help.what.agents') }}</p>
        <p>{{ t('help.what.you') }}</p>
        <p>{{ t('help.what.where') }}</p>
        <p class="note">{{ t('help.what.others') }}</p>
        <p class="small muted">{{ t('help.what.name') }}</p>
      </section>

      <nav class="card toc" aria-labelledby="toc">
        <h2 id="toc">{{ t('help.toc') }}</h2>
        <ul>
          <!-- `replace`: the back button leaves the page, whatever was read on it. -->
          <li v-for="part in PARTS" :key="part.id">
            <RouterLink :to="{ hash: `#${part.id}` }" replace class="link-btn" @click="show(part.id)">{{ t(part.heading) }}</RouterLink>
          </li>
        </ul>
      </nav>

      <section class="card" aria-labelledby="film">
        <h2 id="film" tabindex="-1">{{ t('help.film.heading') }}</h2>
        <div v-if="failed" class="beside told">
          <p class="grow" role="alert">{{ t('help.film.failed') }}</p>
          <IconButton icon="refresh" :label="t('common.action.retry')" @click="retry" />
        </div>
        <p v-else-if="!films" class="muted" role="status">{{ t('common.loading') }}</p>
        <p v-else-if="!anyFilm">{{ t('help.film.none') }}</p>
        <template v-else>
          <p>{{ t('help.film.about') }}</p>
          <FilmPlayer :films="films" />
        </template>
      </section>

      <section class="card" aria-labelledby="start">
        <h2 id="start" tabindex="-1">{{ t('help.start.heading') }}</h2>
        <ol class="steps">
          <li v-for="step in STEPS" :key="step.title">
            <h3>{{ t(step.title) }}</h3>
            <IconText :keypath="step.text" :values="IN_TERMINAL" />
            <p v-if="step.more">{{ t(step.more) }}</p>
            <RouterLink v-if="step.to" :to="PAGES[step.to].to" class="btn">{{ t('help.open', { page: t(PAGES[step.to].label) }) }}</RouterLink>
          </li>
        </ol>
        <p>{{ t('help.start.done') }}</p>
        <RouterLink :to="PAGES.chats.to" class="btn">{{ t('help.open', { page: t(PAGES.chats.label) }) }}</RouterLink>
        <IconText class="note" keypath="help.start.later" />
      </section>

      <section class="card" aria-labelledby="speak">
        <h2 id="speak" tabindex="-1">{{ t('help.speak.heading') }}</h2>
        <p>{{ t('help.speak.about') }}</p>
        <ul class="items rows">
          <li v-for="item in SAY" :key="item.say" class="rows">
            <div class="has-acts">
              <p class="code">{{ t(item.say) }}</p>
              <CopyButton small :text="t(item.say)" :what="t('help.speak.copy', { text: t(item.say) })" />
            </div>
            <p class="small muted">{{ t(item.then) }}</p>
            <RouterLink v-if="item.details" :to="{ hash: '#groups' }" replace class="link-btn" @click="show('groups')">{{ t('help.groups.link') }}</RouterLink>
          </li>
        </ul>
      </section>

      <section class="card" aria-labelledby="todo">
        <h2 id="todo" tabindex="-1">{{ t('help.todo.heading') }}</h2>
        <p>{{ t('help.todo.about') }}</p>
        <ul class="items">
          <li v-for="item in TODO" :key="item.title">
            <h3>{{ t(item.title) }}</h3>
            <IconText :keypath="item.text" />
            <ul v-if="item.points" class="points">
              <li v-for="point in item.points" :key="point">{{ t(point) }}</li>
            </ul>
          </li>
        </ul>
        <p class="note">{{ t('help.todo.notify') }}</p>
        <RouterLink :to="PAGES.profile.to" class="link-btn">{{ t('help.open', { page: t(PAGES.profile.label) }) }}</RouterLink>
      </section>

      <section class="card" aria-labelledby="computers">
        <h2 id="computers" tabindex="-1">{{ t('help.computers.heading') }}</h2>
        <p>{{ t('help.computers.about') }}</p>
        <ul class="items">
          <li v-for="item in COMPUTERS" :key="item.title">
            <h3>{{ t(item.title) }}</h3>
            <IconText :keypath="item.text" />
            <p v-if="item.more">{{ t(item.more) }}</p>
            <ul v-if="item.points" class="points">
              <li v-for="point in item.points" :key="point">{{ t(point) }}</li>
            </ul>
            <RouterLink v-if="item.to" :to="PAGES[item.to].to" class="link-btn">{{ t('help.open', { page: t(PAGES[item.to].label) }) }}</RouterLink>
          </li>
        </ul>
      </section>

      <section class="card" aria-labelledby="questions">
        <h2 id="questions" tabindex="-1">{{ t('help.questions.heading') }}</h2>
        <p>{{ t('help.questions.where') }}</p>
        <p>{{ t('help.questions.form') }}</p>
        <p>{{ t('help.questions.own') }}</p>
        <p class="note">{{ t('help.questions.secrets') }}</p>
      </section>

      <section class="card" aria-labelledby="groups">
        <h2 id="groups" tabindex="-1">{{ t('help.groups.heading') }}</h2>
        <IconText keypath="help.groups.where" />
        <ul class="items">
          <li v-for="item in groups" :key="item.title">
            <h3>{{ t(item.title) }}</h3>
            <IconText :keypath="item.text" />
            <p v-if="item.more">{{ t(item.more) }}</p>
            <p v-if="item.limits && limits">{{ limits }}</p>
            <RouterLink v-if="item.to" :to="PAGES[item.to].to" class="link-btn">{{ t('help.open', { page: t(PAGES[item.to].label) }) }}</RouterLink>
          </li>
        </ul>
      </section>

      <section class="card" aria-labelledby="public">
        <h2 id="public" tabindex="-1">{{ t('common.label.publicAgents') }}</h2>
        <p>{{ t('help.public.what') }}</p>
        <p v-if="helpers.length">{{ t('help.public.now', { names: list(helpers) }) }}</p>
        <IconText keypath="help.public.group" />
        <p>{{ t('help.public.limits') }}</p>
        <p>{{ t('help.public.pace') }}</p>
        <p>{{ t('help.public.add') }}</p>
      </section>

      <section class="card" aria-labelledby="trouble">
        <h2 id="trouble" tabindex="-1">{{ t('help.trouble.heading') }}</h2>
        <ul class="items">
          <li v-for="item in TROUBLE" :key="item.title">
            <h3>{{ t(item.title) }}</h3>
            <IconText :keypath="item.text" :values="IN_TERMINAL" />
            <RouterLink v-if="item.to" :to="PAGES[item.to].to" class="link-btn">{{ t('help.open', { page: t(PAGES[item.to].label) }) }}</RouterLink>
            <RouterLink v-if="item.details" :to="{ hash: '#groups' }" replace class="link-btn" @click="show('groups')">{{ t('help.groups.link') }}</RouterLink>
          </li>
        </ul>
      </section>

      <section class="card" aria-labelledby="ask">
        <h2 id="ask" tabindex="-1">{{ t('help.ask.heading') }}</h2>
        <p>{{ t('help.ask.text') }}</p>
        <p>{{ t('help.ask.tell') }}</p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.help {
  max-width: 38.75rem;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 0.875rem;
}
h2 {
  font-size: 1.1875rem;
  line-height: 1.35;
  /* Not flush under the header when a link leads here. */
  scroll-margin-top: 1.5rem;
}
.card h3 {
  font-size: 1rem;
}
.toc ul {
  display: flex;
  flex-wrap: wrap;
  gap: 0 1.25rem;
}
/* Two links that each take two lines stay two links. */
.toc a {
  padding: 0.375rem 0;
  line-height: 1.35;
}
/* One block per item, a thin rule between two. */
.items > li {
  display: flex;
  flex-direction: column;
  row-gap: 0.375rem;
}
.items > .rows {
  display: grid;
}
.items > li + li {
  margin-top: 0.875rem;
  padding-top: 0.875rem;
  border-top: 1px solid var(--line);
}
.points {
  padding-left: 1.25rem;
  list-style: disc;
}
.points > li + li {
  margin-top: 0.25rem;
}
.steps {
  counter-reset: step;
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
}
.steps > li {
  counter-increment: step;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  padding-left: 2.75rem;
}
.steps > li::before {
  content: counter(step);
  position: absolute;
  top: -0.125rem;
  left: 0;
  width: 1.875rem;
  height: 1.875rem;
  border-radius: 50%;
  background: var(--navy);
  color: var(--white);
  font-weight: 700;
  line-height: 1.875rem;
  text-align: center;
}
/* Room for the contents at the side, where they stay in sight. */
@container app (width >= 64rem) {
  .help {
    max-width: 55rem;
    display: grid;
    grid-template-columns: minmax(0, 38.75rem) minmax(0, 1fr);
    align-items: start;
  }
  .help > * {
    grid-column: 1;
  }
  .help > .toc {
    grid-area: 1 / 2 / span 11;
    position: sticky;
    top: 0;
    /* A window lower than the list, as on a small laptop: the list scrolls by itself, or its last links are never seen. */
    max-height: calc(100dvh - 6.25rem);
    box-sizing: border-box;
    overflow-y: auto;
  }
  .toc ul {
    flex-direction: column;
  }
}
</style>
