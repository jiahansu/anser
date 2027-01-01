<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api } from '../api/index.ts'
import type { OpOut } from '../api/types.ts'
import AppAvatar from '../components/AppAvatar.vue'
import FaceText from '../components/FaceText.vue'
import FailedNote from '../components/FailedNote.vue'
import IconButton from '../components/IconButton.vue'
import PaneHeader from '../components/PaneHeader.vue'
import { byName, t } from '../i18n/index.ts'
import { clock, dayKey, dayLabel } from '../lib/format.ts'
import { useNow } from '../lib/clock.ts'
import { onLost } from '../lib/lost.ts'
import { ACTION_GROUPS, describeOp } from '../lib/ops.ts'
import { usePaged } from '../lib/paged.ts'
import { useChats } from '../stores/chats.ts'
import { useDirectory } from '../stores/directory.ts'
import { useSession } from '../stores/session.ts'

const FIELDS = ['action', 'group', 'agent', 'user'] as const
const route = useRoute()
const router = useRouter()
const chats = useChats()
const directory = useDirectory()
const session = useSession()
const now = useNow()

const filter = computed(() => Object.fromEntries(FIELDS.map((key) => [key, String(route.query[key] ?? '')])) as Record<(typeof FIELDS)[number], string>)
const log = usePaged<OpOut>((before) => api.ops({ ...filter.value, before }), (op) => op.group?.id)
const { items, next, loading, loaded, error } = log
watch(
  filter,
  (value, before) => {
    if (route.name === 'log' && (!before || FIELDS.some((key) => value[key] !== before[key]))) void log.reload()
  },
  { immediate: true },
)
const pick = (key: (typeof FIELDS)[number], value?: string) => void router.replace({ name: 'log', query: { ...route.query, [key]: value } })
const set = (key: (typeof FIELDS)[number], event: Event) => pick(key, (event.target as HTMLSelectElement).value || undefined)
/** The select has no line for it any more, and the hub no answer. */
onLost((gid) => void (filter.value.group === gid && pick('group')))

/** Only admins may list accounts; everybody else can pick the people who own agents. */
const accounts = ref<{ id: string; name: string }[]>([])
const people = computed(() => {
  const me = session.me ? [{ id: session.me.id, name: session.me.display_name || session.me.email }] : []
  const byId = new Map([...me, ...directory.owners, ...accounts.value].map((user) => [user.id, user.name]))
  return [...byId].map(([id, name]) => ({ id, name })).sort((a, b) => byName(a.name, b.name))
})
onMounted(() => {
  void directory.loadAgents().catch(() => {})
  if (session.me?.is_admin)
    void api
      .users()
      .then((page) => (accounts.value = page.items.map((user) => ({ id: user.id, name: user.display_name || user.email }))))
      .catch(() => {})
})

const days = computed(() => {
  const list: { key: string; label: string; ops: OpOut[] }[] = []
  for (const op of items.value) {
    const key = dayKey(op.created_at)
    if (list.at(-1)?.key !== key) list.push({ key, label: dayLabel(op.created_at, now.value), ops: [] })
    list.at(-1)!.ops.push(op)
  }
  return list
})
</script>

<template>
  <PaneHeader top :title="t('common.page.log')" :subtitle="t('log.subtitle')" :back="{ to: '/me', label: t('common.back.account') }" />
  <div class="pane-body paper pad" tabindex="0" role="region" :aria-label="t('log.content')">
    <div class="column broad">
      <form class="card" :aria-label="t('log.filters')" @submit.prevent>
        <div class="beside">
          <label class="field grow"
            >{{ t('log.field.action') }}<select class="input" :value="filter.action" @change="set('action', $event)">
              <option value="">{{ t('common.all') }}</option>
              <optgroup v-for="(group, index) in ACTION_GROUPS" :key="index" :label="group.label">
                <option v-for="(label, action) in group.actions" :key="action" :value="action">{{ label }}</option>
              </optgroup>
            </select></label
          >
          <IconButton :disabled="loading" icon="refresh" :label="t('log.refresh')" @click="log.reload()" />
        </div>
        <div class="filters">
          <label class="field"
            >{{ t('common.label.group') }}<select class="input" :value="filter.group" @change="set('group', $event)">
              <option value="">{{ t('common.all') }}</option>
              <option v-for="group in chats.chats?.groups ?? []" :key="group.id" :value="group.id">{{ chats.label(group) }}</option>
            </select></label
          >
          <label class="field"
            >{{ t('common.label.agent') }}<select class="input" :value="filter.agent" @change="set('agent', $event)">
              <option value="">{{ t('common.all') }}</option>
              <option v-for="agent in directory.agents ?? []" :key="agent.id" :value="agent.id">{{ agent.name }}</option>
            </select></label
          >
          <label class="field"
            >{{ t('common.label.user') }}<select class="input" :value="filter.user" @change="set('user', $event)">
              <option value="">{{ t('common.all') }}</option>
              <option v-for="user in people" :key="user.id" :value="user.id">{{ user.name }}</option>
            </select></label
          >
        </div>
      </form>
      <div v-if="error" class="card">
        <FailedNote :text="error" @retry="log.reload()" />
      </div>
      <p v-if="loading && !items.length" class="card muted" role="status">{{ t('common.loading') }}</p>
      <p v-if="loaded && !loading && !items.length && !next" class="card" role="status">{{ t('log.empty') }}</p>
      <section v-for="day in days" :key="day.key" class="card" :aria-label="day.label">
        <h3>{{ day.label }}</h3>
        <ol>
          <li v-for="op in day.ops" :key="op.id">
            <time class="small muted" :datetime="op.created_at">{{ clock(op.created_at) }}</time>
            <AppAvatar v-if="op.actor.type === 'user'" :user="op.actor" :size="20" />
            <AppAvatar v-else-if="op.actor.type === 'agent'" :brand="op.actor.brand" :worn="directory.worn(op.actor)" :size="20" aria-hidden="true" />
            <AppAvatar v-else :group="t('common.label.system')" :size="20" />
            <span class="wrap what"><FaceText :say="(faces) => describeOp(op, faces)" /></span>
          </li>
        </ol>
      </section>
      <button v-if="next" type="button" class="btn" :disabled="loading" @click="log.more()">{{ loading ? t('common.loading') : t('log.more') }}</button>
    </div>
  </div>
</template>

<style scoped>
.filters {
  display: flex;
  flex-wrap: wrap;
  gap: 0.625rem;
}
/* The longest name of an action whole, or the icon goes to a line of its own. */
.card > .beside > .field {
  flex-basis: 13rem;
}
/* Each line is filled, also by one that is left over. */
.filters > .field {
  flex: 1 1 8.5rem;
}
li {
  display: flex;
  align-items: baseline;
  gap: 0.75rem;
  padding: 0.5rem 0;
}
li + li {
  border-top: 1px solid var(--line);
}
li > .avatar {
  align-self: flex-start;
  margin-top: 0.125rem;
}
time {
  min-width: 2.75rem;
}
.what {
  flex: 1;
  min-width: 0;
}
</style>
