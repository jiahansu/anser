<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import AgentConnection from '../components/AgentConnection.vue'
import AppAvatar from '../components/AppAvatar.vue'
import AppIcon from '../components/AppIcon.vue'
import CopyButton from '../components/CopyButton.vue'
import FaceText from '../components/FaceText.vue'
import GroupIconDialog from '../components/GroupIconDialog.vue'
import IconButton from '../components/IconButton.vue'
import JoinGroupDialog from '../components/JoinGroupDialog.vue'
import KickDialog, { type KickTarget } from '../components/KickDialog.vue'
import NameInPlace from '../components/NameInPlace.vue'
import OnComputer from '../components/OnComputer.vue'
import OnlineStatus from '../components/OnlineStatus.vue'
import OwnName from '../components/OwnName.vue'
import PaneHeader from '../components/PaneHeader.vue'
import PublicBadge from '../components/PublicBadge.vue'
import PublicDialog from '../components/PublicDialog.vue'
import PurposeInPlace from '../components/PurposeInPlace.vue'
import RemoveDialog, { type RemoveTarget } from '../components/RemoveDialog.vue'
import { ApiError } from '../api/client.ts'
import { api } from '../api/index.ts'
import { list, quoted, t } from '../i18n/index.ts'
import { brandLook } from '../lib/brand.ts'
import { faced } from '../lib/faces.ts'
import { canBringIn, canKick, canPublish, canRemove, mayChange } from '../lib/format.ts'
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
const mine = computed(() => agent.value?.owner.id === session.me?.id)
const switching = ref(false)
/** Its own user, also of a session that is in no group any more: its key still works. */
const joins = computed(() => mine.value && !!agent.value && !agent.value.removed)
const joining = ref(false)
const dressing = ref(false)
watch(joins, (can) => can || (joining.value = dressing.value = false))
async function dressed(): Promise<void> {
  void toast(t('groupIcon.agent.done'))
  await directory.agentChanged(agent.value!)
}
/** Beside the private chat; otherwise beside the agent's full history. */
const direct = computed(() => route.meta.tab === 'chats')
const kicking = ref<KickTarget | null>(null)
const removing = ref<RemoveTarget | null>(null)
/** Its own user and admins, until it is removed. */
const manages = computed(() => !!agent.value && !agent.value.removed && canRemove(agent.value, session.me))
/** The groups of it that this user knows, as the list has them. */
const places = computed(() => (agent.value?.groups ?? []).flatMap((ref) => chats.chats?.groups.filter((group) => group.id === ref.id).map((place) => ({ ref, place })) ?? []))
/** Out of these at once. */
const kickable = computed(() => places.value.filter(({ place }) => canKick(agent.value!, place, session.me)).map(({ ref }) => ref))
/** Somebody else's in public groups: not before it is offline, and that is said. */
const later = computed(() => agent.value?.kind === 'session' && places.value.some(({ place }) => place.public))
/** In a group's details there is a button for it: for one it is in, or one it can be brought into. Its own user has the latter here. */
const elsewhere = computed(() =>
  mine.value
    ? !!places.value.length
    : places.value.some(({ place }) => mayChange(place, session.me?.id)) || !!chats.chats?.groups.some((group) => canBringIn(agent.value!, group, session.me?.id)),
)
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
      <!-- One column of actions for the facts and the groups. -->
      <div class="about rows">
      <div class="facts rows">
        <div class="row top">
          <div class="dressed">
            <AppAvatar :brand="agent.brand" :worn="agent.look" />
            <button v-if="joins" type="button" class="dress" :aria-label="t('groupIcon.agent.change')" :title="t('groupIcon.agent.change')" @click="dressing = true"><AppIcon name="pencil" :size="20" /></button>
          </div>
          <div class="grow">
            <span class="row wrap-row name"
              ><NameInPlace
                v-if="manages"
                :shown="agent.name"
                :action="agent.own_name ? t('agentInfo.alias.changeAria', { name: agent.name }) : t('agentInfo.alias.addAria', { name: agent.name })"
                :label="t('agentInfo.alias.label')"
                :hint="aliasHint"
                :initial="agent.name"
                :missing="agent.own_name ? t('agentInfo.alias.missing') : undefined"
                :away="agent.own_name ? { label: t('agentInfo.alias.remove'), run: () => setAlias(null) } : undefined"
                :next="holder"
                :run="setAlias"
              /><strong v-else class="wrap">{{ agent.name }}</strong><PublicBadge v-if="agent.public"
            /></span>
            <div class="wrap"><OwnName :agent="agent" /></div>
            <div><OnlineStatus :agent="agent" class="muted" /></div>
          </div>
        </div>
        <!-- Empty: nothing for anybody but the one who can write it. -->
        <div v-if="joins || agent.purpose">
          <div class="tiny muted">{{ t('agentInfo.purpose.label') }}</div>
          <PurposeInPlace v-if="joins" :key="`p:${agent.id}`" :agent="agent" @saved="directory.agentChanged(agent)" />
          <div v-else class="wrap">{{ agent.purpose }}</div>
        </div>
        <div>
          <div class="tiny muted">{{ t('agentInfo.id') }}</div>
          <div class="value"><strong class="wrap">{{ agent.id }}</strong><CopyButton small :text="agent.id" :what="t('agentInfo.copyWhat')" /></div>
        </div>
        <div>
          <div class="tiny muted">{{ t('common.label.cli') }}</div>
          {{ brandLook(agent.brand).label }}{{ agent.client_version ? ` ${agent.client_version}` : '' }}
        </div>
        <div>
          <div class="tiny muted">{{ t('common.label.user') }}</div>
          <FaceText :say="(faces) => faced(agent!.owner.name, agent!.owner, faces)" :size="20" />{{ mine ? t('common.youSuffix') : '' }}
          <span class="small muted wrap">{{ agent.owner.email }}</span>
        </div>
        <div v-if="agent.invited_by" class="wrap">
          <div class="tiny muted">{{ t('agentInfo.invitedBy') }}</div>
          <RouterLink :to="`/agents/${agent.invited_by.id}`" class="link-btn wrap">{{ agent.invited_by.name }}</RouterLink>
        </div>
        <!-- One that is over is nobody's to bring in. -->
        <div v-if="!agent.ended" class="has-acts">
          <div class="wrap">
            <div class="tiny muted">{{ t('common.label.publicAgent') }}</div>
            {{ agent.public ? t('agentInfo.public.yes') : t('agentInfo.public.no') }}
          </div>
          <button v-if="canPublish(agent, session.me)" type="button" class="btn" @click="switching = true">{{ agent.public ? t('agentInfo.public.off.action') : t('agentInfo.public.on.action') }}</button>
        </div>
        <OnComputer v-if="mine" :key="`c:${agent.id}`" :aid="agent.id" />
        <!-- Another agent: closed again. -->
        <AgentConnection :key="agent.id" :agent="agent" />
      </div>
      <div class="places rows"><div class="has-acts">
        <h3 ref="heading" tabindex="-1">{{ agent.ended ? t('common.state.leftAllGroups') : agent.groups.length ? t('agentInfo.groups', { n: agent.groups.length }) : t('common.state.inNoGroup') }}</h3>
        <!-- Above the groups, however many they are. -->
        <IconButton v-if="joins" icon="joinGroup" :size="26" :label="t('joinGroup.action')" @click="joining = true" />
      </div></div>
      </div>
      <ul class="pane-body groups">
        <li v-for="group in agent.groups" :key="group.id">
          <RouterLink :to="`/g/${group.id}`" class="entry"><AppAvatar :group="chats.look(group)" :size="44" /><span class="grow wrap">
            <strong>{{ chats.label(group) }}</strong>
            <!-- A group that it joined when another agent there had its name. -->
            <span v-if="group.called !== agent.name" class="sub small called">{{ t('agentInfo.called', { name: group.called }) }}</span>
          </span></RouterLink>
        </li>
        <li v-if="agent.ended" class="muted">{{ t('agentInfo.ended') }}</li>
      </ul>
      <div class="foot">
        <RouterLink v-if="direct" :to="`/agents/${aid}`" class="btn">{{ t('agentInfo.allMessages') }}</RouterLink>
        <span v-if="agent.kind === 'standing' || (agent.public && !kickable.length)" v-show="elsewhere" class="tiny muted">{{ mine ? t('agentInfo.outHint') : t('agentInfo.publicHint') }}</span>
        <div v-else-if="kickable.length || later" class="beside told">
          <span id="kick-hint" class="tiny muted grow">{{ kickable.length ? t('agentInfo.kick.allowed') : t('agentInfo.kick.online') }}</span>
          <IconButton
            class="danger"
            icon="outAgent"
            :size="26"
            :label="t('agentInfo.kick.action')"
            aria-describedby="kick-hint"
            :disabled="!kickable.length"
            @click="kicking = { id: agent.id, name: agent.name, groups: kickable, online: agent.presence !== 'offline' }"
          />
        </div>
        <!-- Also in no group: its key works until then. -->
        <div v-if="manages" class="beside told">
          <span id="remove-hint" class="tiny muted grow">{{ t('agentInfo.remove.hint') }}</span>
          <IconButton class="danger" aria-describedby="remove-hint" icon="trash" :label="t('agentInfo.remove.action')" @click="removing = { id: agent.id, name: agent.name, groups: agent.groups, linked: !!agent.connection?.session_linked }" />
        </div>
      </div>
      <KickDialog v-model:target="kicking" @done="settle" />
      <RemoveDialog v-model:target="removing" @done="settle" />
      <PublicDialog v-model:open="switching" :agent="agent" />
      <JoinGroupDialog v-model:open="joining" :agent="agent" />
      <GroupIconDialog v-model:open="dressing" :agent="agent" @saved="dressed" />
    </template>
    <p v-else class="facts muted">{{ missing ? t('common.empty.data') : t('common.loading') }}</p>
  </aside>
</template>

<style scoped>
.about {
  flex: none;
}
.facts {
  row-gap: 0.75rem;
  padding: 0.875rem 1rem;
  border-bottom: 1px solid var(--line);
}
.name {
  gap: 2px 0.5rem;
}
.places {
  padding: 0.875rem 1rem 0;
}
h3 {
  font-size: 1rem;
}
.groups {
  /* One and the edge of a second: "Remove this agent" stays in view on a phone. */
  min-height: 5.5rem;
  padding: 0 0.375rem 0.5rem;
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
