<script setup lang="ts">
import { computed, ref, shallowRef, useId, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api } from '../api/index.ts'
import AppAvatar from '../components/AppAvatar.vue'
import AppIcon from '../components/AppIcon.vue'
import FaceText from '../components/FaceText.vue'
import FailedNote from '../components/FailedNote.vue'
import GroupIconPicker from '../components/GroupIconPicker.vue'
import IconButton from '../components/IconButton.vue'
import OperatorLogo from '../components/OperatorLogo.vue'
import NameDialog from '../components/NameDialog.vue'
import OnlineStatus from '../components/OnlineStatus.vue'
import OwnName from '../components/OwnName.vue'
import ProductLogo from '../components/ProductLogo.vue'
import PublicBadge from '../components/PublicBadge.vue'
import { errorText } from '../api/client.ts'
import type { GroupColor, GroupIcon } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { useNow } from '../lib/clock.ts'
import type { Cut } from '../lib/cutting.ts'
import { isCalled, listTime, todoPreview } from '../lib/format.ts'
import { OWN, wearing } from '../lib/groupLook.ts'
import { useKeptFocus } from '../lib/held.ts'
import { usePeople } from '../lib/people.ts'
import { sought } from '../lib/sought.ts'
import { toast } from '../lib/toast.ts'
import { useChats } from '../stores/chats.ts'
import { useDirectory } from '../stores/directory.ts'

const route = useRoute()
const router = useRouter()
const chats = useChats()
const directory = useDirectory()
const now = useNow()

const query = ref('')
const needle = computed(() => sought(query.value))
const entries = computed(() => chats.entries.filter((entry) => sought(entry.name).includes(needle.value)))
const agents = computed(() => {
  if (!needle.value) return []
  const shown = new Set(entries.value.map((entry) => entry.key))
  return (directory.agents ?? []).filter((agent) => isCalled(agent, needle.value) && !shown.has(`d:${agent.id}`))
})
const { people: named } = usePeople(() => needle.value)
const people = computed(() => {
  const shown = new Set(entries.value.map((entry) => entry.key))
  return needle.value ? named.value.filter((person) => !shown.has(`p:${person.id}`)) : []
})
const rows = ref<HTMLElement>()
useKeptFocus(rows)
const current = computed(() => {
  const { gid, aid, uid } = route.params
  return gid ? `g:${gid}` : aid ? `d:${aid}` : uid ? `p:${uid}` : ''
})
const todoTime = computed(() => {
  const todo = chats.todo
  const times = [...(todo?.joins.map((join) => join.requested_at) ?? []), ...(todo?.invites.map((invite) => invite.requested_at) ?? []), ...(todo?.questions.map((q) => q.created_at) ?? [])]
  return times.sort().at(-1) ?? null
})

function onQuery(): void {
  if (!needle.value) return
  if (!directory.agents) void directory.loadAgents().catch(() => {})
  if (!directory.people) void directory.loadPeople().catch(() => {})
}
function search(): void {
  if (query.value.trim()) void router.push({ name: 'search', query: { q: query.value.trim() } })
}

/** At the start nothing else refetches the list, so a failure needs its own way out. */
const retrying = ref(false)
async function retry(): Promise<void> {
  retrying.value = true
  await Promise.allSettled([chats.load(), chats.loadTodo()])
  retrying.value = false
}

const creating = ref(false)
const sameName = (name: string) => (chats.taken(name) ? t('group.name.taken') : '')
/** Folded away at first: a group needs a name and nothing else. */
const picking = ref(false)
const panel = useId()
const icon = ref<string | null>(null)
const PLAIN: GroupColor = 'slate'
const color = ref<string>(PLAIN)
/** Its own one, cut already: sent when there is a group to give it to. */
const picture = shallowRef<Cut | null>(null)
watch(creating, (now) => {
  if (now) [picking.value, icon.value, color.value, picture.value] = [false, null, PLAIN, null]
})
function keep(cut: Cut): void {
  ;[picture.value, icon.value] = [cut, OWN]
}
const chooser = ref<HTMLElement>()
/** Enter on a choice takes it and folds the picker: here it is a side step, and Enter in the form creates the group. */
function picked(event: KeyboardEvent): void {
  if (!(event.target instanceof HTMLInputElement)) return
  event.preventDefault()
  picking.value = false
  chooser.value?.focus()
}
let created = ''
async function create(name: string): Promise<void> {
  // Only what was chosen: a version without icons, back after a roll-back, refuses a field that it does not know.
  const own = icon.value === OWN ? picture.value : null
  created = (await api.createGroup({ name, ...(icon.value && !own ? { icon: icon.value as GroupIcon } : {}), ...(color.value !== PLAIN ? { color: color.value as GroupColor } : {}) })).id
  // The group is there, whatever becomes of its picture: a failure here must not lead to a second one.
  if (own) await api.setGroupPicture(created, own.image).catch((reason) => void toast(t('groupIcon.picture.lost', { error: errorText(reason) })))
  await chats.load().catch(() => {})
}
/** Once the dialog is gone: while it is open it keeps the focus, and the new group's heading could not take it. */
const openCreated = () => router.push(`/g/${created}`)
</script>

<template>
  <section class="pane list" :aria-label="t('chatList.aria')">
    <header class="head">
      <OperatorLogo />
      <div class="title">
        <h1 tabindex="-1"><ProductLogo /></h1>
        <IconButton icon="newGroup" :size="26" :label="t('chatList.create.title')" @click="creating = true" />
      </div>
      <form role="search" @submit.prevent="search">
        <label>
          <span class="sr-only">{{ t('chatList.search.label') }}</span>
          <input
            v-model="query"
            class="input search"
            type="search"
            enterkeyhint="search"
            autocomplete="off"
            :placeholder="t('chatList.search.label')"
            @input="onQuery"
          />
        </label>
      </form>
    </header>
    <div v-if="chats.error && !chats.chats" class="pane-body stack failed">
      <FailedNote :text="t('chatList.failed', { error: chats.error })" :disabled="retrying" @retry="retry" />
    </div>
    <ul v-else ref="rows" class="pane-body entries">
      <li v-if="needle">
        <button type="button" class="entry" @click="search">
          <span class="avatar search-mark"><AppIcon name="search" /></span>
          <span class="grow wrap">{{ t('chatList.search.inMessages', { query: query.trim() }) }}</span>
        </button>
      </li>
      <li v-else>
        <RouterLink v-slot="{ href, navigate }" to="/todo" custom>
          <a :href="href" class="entry" :aria-current="route.name === 'todo' ? 'page' : undefined" @click="navigate">
            <span class="avatar todo-mark"><AppIcon name="todo" /></span>
            <span class="lines">
              <span class="line"
                ><strong class="grow clip">{{ t('common.page.todo') }}</strong><span class="tiny sub">{{ listTime(todoTime, now) }}</span></span
              >
              <span class="line small sub">
                <span class="grow clip">{{ chats.todo ? todoPreview(chats.todo) : chats.error ? t('chatList.todo.failed') : t('common.loading') }}</span>
                <!-- The number for the eye, the whole phrase for the ear: its order and plural are the language's. -->
                <span v-if="chats.count" class="badge"
                  ><span aria-hidden="true">{{ chats.count }}</span><span class="sr-only">{{ t('chatList.todo.count', { n: chats.count }) }}</span></span
                >
              </span>
            </span>
          </a>
        </RouterLink>
      </li>
      <li v-for="entry in entries" :key="entry.key">
        <RouterLink v-slot="{ href, navigate }" :to="entry.to" custom>
          <a :href="href" class="entry" :aria-current="entry.key === current ? 'page' : undefined" @click="navigate">
            <AppAvatar v-if="entry.brand" :brand="entry.brand" :worn="entry.worn" />
            <AppAvatar v-else-if="entry.person" :user="entry.person" />
            <AppAvatar v-else :group="entry.look!" />
            <span class="lines">
              <span class="line"
                ><span class="grow named"><strong class="clip">{{ entry.name }}</strong><PublicBadge v-if="entry.public" /><span v-if="entry.open" class="tag public">{{ t('status.openGroup') }}</span><span v-if="entry.twin" class="tiny sub twin"><span aria-hidden="true">…{{ entry.twin }}</span><span class="sr-only">{{ t('chatList.twin', { id: entry.twin }) }}</span></span></span
                ><span class="tiny sub">{{ listTime(entry.time, now) }}</span></span
              >
              <span v-if="entry.address" class="small sub wrap">{{ entry.address }}</span>
              <span class="line small sub">
                <span v-if="entry.mentioned && entry.key !== current" class="tag gold called">{{ t('chatList.mentioned') }}</span>
                <span class="grow clip"><FaceText :say="(faces) => (entry.paused ? t('chatList.paused', { last: entry.last(faces) }) : entry.last(faces))" /></span>
                <span v-if="entry.unread && entry.key !== current" class="badge"
                  ><span aria-hidden="true">{{ entry.unread }}</span><span class="sr-only">{{ t('chatList.unread', { n: entry.unread }) }}</span></span
                >
              </span>
            </span>
          </a>
        </RouterLink>
      </li>
      <li v-for="person in people" :key="person.id">
        <RouterLink :to="`/p/${person.id}`" class="entry">
          <AppAvatar :user="person" />
          <span class="lines"
            ><strong class="clip">{{ person.name }}</strong><span class="small sub clip">{{ person.email }}</span></span
          >
        </RouterLink>
      </li>
      <li v-for="agent in agents" :key="agent.id">
        <RouterLink :to="`/agents/${agent.id}`" class="entry">
          <AppAvatar :brand="agent.brand" :worn="agent.look" />
          <span class="lines"
            ><span class="named"><strong class="clip">{{ agent.name }}</strong><PublicBadge v-if="agent.public" /></span><OwnName :agent="agent" class="sub clip" /><OnlineStatus :agent="agent" class="sub"
          /></span>
        </RouterLink>
      </li>
      <li v-if="chats.chats && !needle && !entries.length" class="empty muted">{{ t('chatList.empty') }}</li>
    </ul>
    <NameDialog
      v-model:open="creating"
      :title="t('chatList.create.title')"
      :label="t('group.name.label')"
      :action="t('chatList.create.action')"
      :hint="t('chatList.create.hint')"
      :missing="t('group.name.missing')"
      :warn="sameName"
      :run="create"
      @done="openCreated"
    >
      <template #default="{ typed }">
        <div class="row wrap-row">
          <AppAvatar :group="wearing(typed || t('groupIcon.sample'), icon, color, picture?.address ?? null)" />
          <button ref="chooser" type="button" class="btn grow" :aria-expanded="picking" :aria-controls="panel" @click="picking = !picking">{{ t('groupIcon.choose') }}</button>
        </div>
        <div v-show="picking" :id="panel" @keydown.enter="picked">
          <GroupIconPicker
            v-if="picking"
            v-model:icon="icon"
            v-model:color="color"
            :name="typed || t('groupIcon.sample')"
            :picture="picture?.address ?? null"
            :action="t('groupIcon.picture.use')"
            :take="keep"
          />
        </div>
      </template>
    </NameDialog>
  </section>
</template>

<style scoped>
.head {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding: 1rem 1rem 0.625rem;
}
.title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem;
}
h1 {
  flex: 1 0 auto;
  font-size: 1.375rem;
  line-height: 1.3;
}
.entries {
  padding: 0 0.5rem 0.75rem;
}
.lines {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.line {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
}
.named {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.line.sub {
  align-items: center;
  min-height: 1.375rem;
}
.todo-mark {
  width: 2.875rem;
  height: 2.875rem;
  background: var(--gold);
  color: var(--navy);
}
.search-mark {
  width: 2.875rem;
  height: 2.875rem;
  background: var(--tile);
  color: var(--navy);
}
.empty {
  padding: 1rem 0.625rem;
}
/* Large text on a small screen: the words need all the room. */
@container dialog (width < 17rem) {
  .row > .btn {
    padding-inline: 0.5rem;
  }
}
.twin {
  flex: none;
}
/* Large text on a small screen: in two lines rather than wider than the list. */
.called {
  white-space: normal;
}
.failed {
  padding: 1rem;
}
</style>
