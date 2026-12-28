<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { useRoute } from 'vue-router'
import AgentConnection from '../components/AgentConnection.vue'
import AppAvatar from '../components/AppAvatar.vue'
import AppIcon from '../components/AppIcon.vue'
import CopyButton from '../components/CopyButton.vue'
import KickDialog, { type KickTarget } from '../components/KickDialog.vue'
import NameDialog from '../components/NameDialog.vue'
import OnlineStatus from '../components/OnlineStatus.vue'
import OwnName from '../components/OwnName.vue'
import PaneHeader from '../components/PaneHeader.vue'
import PublicBadge from '../components/PublicBadge.vue'
import PublicDialog from '../components/PublicDialog.vue'
import RemoveDialog, { type RemoveTarget } from '../components/RemoveDialog.vue'
import { ApiError } from '../api/client.ts'
import { api } from '../api/index.ts'
import { list, quoted, t } from '../i18n/index.ts'
import { brandLook } from '../lib/brand.ts'
import { canChat, canKick, canManage, canRemove } from '../lib/format.ts'
import { toast } from '../lib/toast.ts'
import { useChats } from '../stores/chats.ts'
import { useDirectory } from '../stores/directory.ts'
import { useSession } from '../stores/session.ts'

const props = defineProps<{ aid: string }>()
const route = useRoute()
const directory = useDirectory()
const chats = useChats()
const session = useSession()
const agent = computed(() => directory.agent(props.aid))
const missing = computed(() => directory.failures.has(`a:${props.aid}`))
const chat = computed(() => !!agent.value && canChat(agent.value, session.me?.id))
const mine = computed(() => agent.value?.owner.id === session.me?.id)
const switching = ref(false)
/** Beside the private chat; otherwise beside the agent's full history. */
const direct = computed(() => route.meta.tab === 'chats')
const kicking = ref<KickTarget | null>(null)
const removing = ref<RemoveTarget | null>(null)
/** Its own user and admins, until it is removed. */
const manages = computed(() => !!agent.value && !agent.value.removed && canRemove(agent.value, session.me))
const naming = ref(false)
/** Kept while the dialog closes, when the agent has been read again already. */
const own = computed(() => agent.value?.own_name ?? agent.value?.name ?? '')
const aliasHint = computed(() => {
  const hint = t('agentInfo.alias.hint', { name: own.value })
  const numbered = agent.value?.own_name ? agent.value.groups.filter((group) => group.called !== agent.value!.name) : []
  if (!numbered.length) return hint
  return t('common.sentences', { first: hint, second: t('agentInfo.alias.numbered', { groups: list(numbered.map((group) => quoted(chats.label(group)))) }) })
})
/** `name` null: without one. Every press is answered, also when nothing changed. */
async function setAlias(name: string | null): Promise<void> {
  const target = agent.value!
  const called = own.value
  await api.setAlias(target.id, name)
  await directory.agentChanged(target)
  // What it calls itself is an alias only where a group had put a number behind it.
  if (name && (name !== called || agent.value?.own_name)) void toast(t('agentInfo.alias.done', { name }))
  else void toast(target.own_name ? t('agentInfo.alias.removed', { name: called }) : t('agentInfo.alias.unchanged', { name: called }))
}
/** Who has the name, for a user who can take it away there. */
function holder(reason: unknown): { to: string; label: string } | null {
  const { agent_id: id, agent: name, way_out: possible } = reason instanceof ApiError ? reason.detail : {}
  return possible && typeof id === 'string' && typeof name === 'string' ? { to: `/agents/${id}/info`, label: t('agentInfo.alias.holder', { name }) } : null
}
const heading = ref<HTMLElement>()
/** The pressed button may be gone with the membership. */
const settle = () => nextTick(() => heading.value?.focus())
</script>

<template>
  <aside class="pane info" :aria-label="t('agentInfo.title')">
    <PaneHeader :title="t('agentInfo.title')" :back="{ to: direct ? `/a/${aid}` : `/agents/${aid}`, label: t('agentInfo.back') }" />
    <template v-if="agent">
      <div class="facts rows">
        <div class="has-acts">
          <div class="row">
            <AppAvatar :brand="agent.brand" />
            <div class="grow">
              <span class="row wrap-row name"><strong class="wrap">{{ agent.name }}</strong><PublicBadge v-if="agent.public" /></span>
              <div class="wrap"><OwnName :agent="agent" /></div>
              <div><OnlineStatus :agent="agent" class="muted" /></div>
            </div>
          </div>
          <button v-if="manages" type="button" class="btn" :aria-label="agent.own_name ? t('agentInfo.alias.changeAria', { name: agent.name }) : t('agentInfo.alias.addAria', { name: agent.name })" @click="naming = true">
            {{ agent.own_name ? t('agentInfo.alias.change') : t('agentInfo.alias.add') }}
          </button>
        </div>
        <div class="has-acts">
          <div class="wrap">
            <div class="tiny muted">{{ t('agentInfo.id') }}</div>
            <strong>{{ agent.id }}</strong>
          </div>
          <CopyButton :text="agent.id" :what="t('agentInfo.copyWhat')" />
        </div>
        <div>
          <div class="tiny muted">{{ t('common.label.cli') }}</div>
          {{ brandLook(agent.brand).label }}{{ agent.client_version ? ` ${agent.client_version}` : '' }}
        </div>
        <div>
          <div class="tiny muted">{{ t('common.label.user') }}</div>
          {{ agent.owner.name }}{{ mine ? t('common.youSuffix') : '' }}
          <span class="small muted wrap">{{ agent.owner.email }}</span>
        </div>
        <!-- One that is over is nobody's to bring in. -->
        <div v-if="!agent.ended" class="has-acts">
          <div class="wrap">
            <div class="tiny muted">{{ t('common.label.publicAgent') }}</div>
            {{ agent.public ? t('agentInfo.public.yes') : t('agentInfo.public.no') }}
          </div>
          <button v-if="canManage(agent, session.me)" type="button" class="btn" @click="switching = true">{{ agent.public ? t('agentInfo.public.off.action') : t('agentInfo.public.on.action') }}</button>
        </div>
        <!-- Another agent: closed again. -->
        <AgentConnection :key="agent.id" :agent="agent" />
      </div>
      <h3 ref="heading" tabindex="-1">{{ agent.ended ? t('common.state.leftAllGroups') : t('agentInfo.groups', { n: agent.groups.length }) }}</h3>
      <ul class="pane-body groups">
        <li v-for="group in agent.groups" :key="group.id">
          <RouterLink :to="`/g/${group.id}`" class="entry"><AppAvatar :group="chats.look(group)" :size="44" /><span class="grow wrap">
            <strong>{{ chats.label(group) }}</strong>
            <!-- A group that it joined when another agent there had its name. -->
            <span v-if="group.called !== agent.name" class="sub small called">{{ t('agentInfo.called', { name: group.called }) }}</span>
          </span></RouterLink>
        </li>
        <li v-if="agent.ended" class="muted">{{ t('agentInfo.ended') }}</li>
        <li v-else-if="!agent.groups.length" class="muted">{{ t('agentInfo.noGroups') }}</li>
      </ul>
      <div class="foot">
        <RouterLink v-if="direct" :to="`/agents/${aid}`" class="btn">{{ t('agentInfo.allMessages') }}</RouterLink>
        <RouterLink v-else-if="chat" :to="`/a/${aid}`" class="btn"><AppIcon name="chats" :size="20" />{{ t('common.label.privateChat') }}</RouterLink>
        <span v-if="agent.kind === 'standing' || (agent.public && !canKick(agent, session.me))" class="tiny muted">{{ t('agentInfo.publicHint') }}</span>
        <div v-else-if="agent.groups.length" class="act">
          <button
            type="button"
            class="btn danger"
            :disabled="!canKick(agent, session.me)"
            aria-describedby="kick-hint"
            @click="kicking = { id: agent.id, name: agent.name, groups: agent.groups, online: agent.presence !== 'offline' }"
          >
            {{ t('agentInfo.kick.action') }}
          </button>
          <span id="kick-hint" class="tiny muted">{{ canKick(agent, session.me) ? t('agentInfo.kick.allowed') : t('agentInfo.kick.online') }}</span>
        </div>
        <!-- Also in no group: its key works until then. -->
        <div v-if="manages" class="act">
          <button type="button" class="btn danger" aria-describedby="remove-hint" @click="removing = { id: agent.id, name: agent.name, groups: agent.groups }">{{ t('agentInfo.remove.action') }}</button>
          <span id="remove-hint" class="tiny muted">{{ t('agentInfo.remove.hint') }}</span>
        </div>
      </div>
      <NameDialog
        v-model:open="naming"
        :title="agent.own_name ? t('agentInfo.alias.titleChange', { name: agent.name }) : t('agentInfo.alias.titleAdd', { name: agent.name })"
        :label="t('agentInfo.alias.label')"
        :action="t('common.action.save')"
        :hint="aliasHint"
        :initial="agent.own_name ? agent.name : ''"
        :missing="agent.own_name ? t('agentInfo.alias.missing') : undefined"
        :away="agent.own_name ? { label: t('agentInfo.alias.remove'), run: () => setAlias(null) } : undefined"
        :next="holder"
        :run="setAlias"
      />
      <KickDialog v-model:target="kicking" @done="settle" />
      <RemoveDialog v-model:target="removing" @done="settle" />
      <PublicDialog v-model:open="switching" :agent="agent" />
    </template>
    <p v-else class="facts muted">{{ missing ? t('common.empty.data') : t('common.loading') }}</p>
  </aside>
</template>

<style scoped>
.facts {
  flex: none;
  row-gap: 0.875rem;
  padding: 0.875rem 1rem;
  border-bottom: 1px solid var(--line);
}
.name {
  gap: 2px 0.5rem;
}
h3 {
  flex: none;
  padding: 0.875rem 1rem 0;
  font-size: 1rem;
}
.groups {
  /* One and the edge of a second: "Remove this agent" stays in view on a phone. */
  min-height: 6rem;
  padding: 0.5rem 0.375rem;
}
/* A sentence in place of groups: shown whole. Scrolled, it would be out of a keyboard's reach. */
.groups:not(:has(a)) {
  flex: 1 0 auto;
}
.called {
  display: block;
}
.groups .muted {
  padding: 0 0.625rem;
}
</style>
