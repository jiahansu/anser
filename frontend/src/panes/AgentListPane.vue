<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { errorText } from '../api/client.ts'
import type { AgentOut, Brand } from '../api/types.ts'
import AgentTabs from '../components/AgentTabs.vue'
import AppAvatar from '../components/AppAvatar.vue'
import ChatButton from '../components/ChatButton.vue'
import FailedNote from '../components/FailedNote.vue'
import NewAgentButton from '../components/NewAgentButton.vue'
import OnlineStatus from '../components/OnlineStatus.vue'
import OwnName from '../components/OwnName.vue'
import { list, t } from '../i18n/index.ts'
import { BRANDS } from '../lib/brand.ts'
import { byPresence, isMeant, PRESENCE, PRESENCES } from '../lib/format.ts'
import { useKeptFocus } from '../lib/held.ts'
import { sought } from '../lib/sought.ts'
import { useChats } from '../stores/chats.ts'
import { useDirectory } from '../stores/directory.ts'
import { useSession } from '../stores/session.ts'

/** Sessions that are in no group any more: asked for by name, never listed by default. */
const ENDED = 'ended'

const route = useRoute()
const directory = useDirectory()
const chats = useChats()
const session = useSession()
const query = ref('')
/** A presence, or ENDED. The to-do links here with `?presence=offline`. */
const status = ref('')
const brand = ref('')
const owner = ref('')
const error = ref('')
watch(
  () => route.query.presence,
  (asked) => {
    if (typeof asked === 'string' && (PRESENCES as string[]).includes(asked)) status.value = asked
  },
  { immediate: true },
)

async function load(): Promise<void> {
  error.value = ''
  await Promise.all([directory.loadAgents(), status.value === ENDED ? directory.loadEveryone() : null]).catch((reason) => (error.value = errorText(reason)))
}
onMounted(load)
watch(status, (now) => now === ENDED && void load())

const publicAgents = computed(() => (directory.agents ?? []).filter((agent) => agent.public))
const otherAgents = computed(() => (directory.agents ?? []).filter((agent) => !agent.public))
const endedAgents = computed(() => (directory.everyone ?? []).filter((agent) => agent.ended))
const ready = computed(() => !!directory.agents && (status.value !== ENDED || !!directory.everyone))
const brands = computed(() => [...new Set([...(directory.agents ?? []), ...endedAgents.value].map((agent) => agent.brand))].sort())

function matching(agents: AgentOut[]): AgentOut[] {
  const needle = sought(query.value)
  return agents
    .filter(
      (agent) =>
        (!status.value || status.value === ENDED || agent.presence === status.value) &&
        (!brand.value || agent.brand === brand.value) &&
        (!owner.value || agent.owner.id === owner.value) &&
        (!needle || isMeant(agent, needle) || [agent.id, ...agent.groups.map((group) => group.name)].some((text) => sought(text).includes(needle))),
    )
    .sort(byPresence)
}
const sections = computed(() =>
  (status.value === ENDED
    ? [{ id: 'ended', title: t('agentList.section.ended'), agents: matching(endedAgents.value) }]
    : [
        { id: 'public', title: t('common.label.publicAgents'), agents: matching(publicAgents.value) },
        { id: 'owned', title: t('agentList.section.owned'), agents: matching(otherAgents.value) },
      ]
  ).filter((section) => section.agents.length),
)
const rows = ref<HTMLElement>()
useKeptFocus(rows)
const count = computed(() => sections.value.reduce((sum, section) => sum + section.agents.length, 0))
const places = (agent: AgentOut) => list(agent.groups.map((group) => chats.label(group))) || (agent.ended ? t('common.state.leftAllGroups') : t('common.state.inNoGroup'))
/** Under an agent's name: whose it is, and where. */
const about = (agent: AgentOut) => t('agentList.line', { owner: agent.owner.name, places: places(agent) })
const label = (value: Brand) => BRANDS[value]?.label ?? value
const nothing = computed(() => {
  if (status.value === ENDED) return endedAgents.value.length ? t('agentList.empty.filtered') : t('agentList.empty.ended')
  return directory.agents?.length ? t('agentList.empty.filtered') : t('agentList.empty.none')
})
</script>

<template>
  <section class="pane list" :aria-label="t('agentList.aria')">
    <header class="head">
      <div class="title">
        <h1 tabindex="-1">{{ t('common.page.agents') }}</h1>
        <NewAgentButton />
      </div>
      <AgentTabs />
      <label>
        <span class="sr-only">{{ t('agentList.search') }}</span>
        <input v-model="query" class="input search" type="search" autocomplete="off" :placeholder="t('agentList.search')" />
      </label>
      <div class="filters">
        <label class="field"
          >{{ t('agentList.filter.status') }}<select v-model="status" class="input">
            <option value="">{{ t('agentList.filter.inGroups') }}</option>
            <option v-for="value in PRESENCES" :key="value" :value="value">{{ PRESENCE[value] }}</option>
            <option :value="ENDED">{{ t('agentList.filter.ended') }}</option>
          </select></label
        >
        <label class="field"
          >{{ t('common.label.cli') }}<select v-model="brand" class="input">
            <option value="">{{ t('common.all') }}</option>
            <option v-for="value in brands" :key="value" :value="value">{{ label(value) }}</option>
          </select></label
        >
        <label class="field owner"
          >{{ t('common.label.user') }}<select v-model="owner" class="input">
            <option value="">{{ t('common.all') }}</option>
            <option v-for="user in directory.owners" :key="user.id" :value="user.id">
              {{ user.name }}{{ user.id === session.me?.id ? t('common.youSuffix') : '' }}
            </option>
          </select></label
        >
      </div>
      <p class="tiny muted" role="status">{{ ready ? t('common.agents', { n: count }) : error ? '' : t('common.loading') }}</p>
    </header>
    <div ref="rows" class="pane-body entries">
      <div v-if="error" class="stack pad">
        <FailedNote :text="error" @retry="load" />
      </div>
      <section v-for="{ id, title, agents } in ready ? sections : []" :key="id" :aria-labelledby="`agents-${id}`">
        <h2 :id="`agents-${id}`">{{ title }}</h2>
        <ul>
          <li v-for="agent in agents" :key="agent.id" class="beside">
            <RouterLink v-slot="{ href, navigate }" :to="`/agents/${agent.id}`" custom>
              <a :href="href" class="entry" :aria-current="route.params.aid === agent.id ? 'page' : undefined" @click="navigate">
                <AppAvatar :brand="agent.brand" :worn="agent.look" :owner="agent.owner" />
                <span class="lines">
                  <strong class="clip">{{ agent.name }}</strong>
                  <OwnName :agent="agent" class="sub clip" />
                  <span v-if="agent.purpose" class="small sub clip">{{ agent.purpose }}</span>
                  <span class="tiny sub clip">{{ about(agent) }}</span>
                  <OnlineStatus v-if="!agent.ended" :agent="agent" class="sub" />
                </span>
              </a>
            </RouterLink>
            <ChatButton v-if="!agent.ended" :agent="agent" />
          </li>
        </ul>
      </section>
      <p v-if="ready && !count" class="pad muted">{{ nothing }}</p>
    </div>
  </section>
</template>

<style scoped>
.head {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
  padding: 1rem 1rem 0.625rem;
}
/* As above the list of chats. */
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
.filters {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(10.5rem, 100%), 1fr));
  gap: 0.5rem;
}
.owner {
  grid-column: 1 / -1;
}
/* The narrowest phone: two rows, else the list has no room left under them. The longest choice has one for itself. */
@media (width < 22rem) {
  .filters {
    grid-template-columns: 1fr 1fr;
  }
  .filters > :first-child {
    grid-column: 1 / -1;
  }
  .owner {
    grid-column: auto;
  }
}
.entries {
  padding: 0 0.5rem 0.75rem;
}
h2 {
  padding: 0.75rem 0.5rem 0.25rem;
  font-size: 0.9375rem;
}
section + section {
  margin-top: 0.5rem;
  border-top: 1px solid var(--line);
}
li {
  gap: 0.25rem 0;
}
li > .btn {
  margin: 0 0.5rem;
}
li > .entry {
  flex: 999 1 8rem;
  width: auto;
  min-width: 0;
}
.lines {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  line-height: 1.45;
}
.pad {
  padding: 0.75rem 0.5rem;
}
</style>
