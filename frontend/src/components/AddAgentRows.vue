<script setup lang="ts">
/** Agents to bring into a group, each with its button. */
import type { AgentOut, GroupDetail } from '../api/types.ts'
import { list, t } from '../i18n/index.ts'
import { brandLook } from '../lib/brand.ts'
import { useChats } from '../stores/chats.ts'
import { useSession } from '../stores/session.ts'
import AppAvatar from './AppAvatar.vue'
import IconButton from './IconButton.vue'
import OnlineStatus from './OnlineStatus.vue'
import PublicBadge from './PublicBadge.vue'

const props = defineProps<{ agents: AgentOut[]; group: GroupDetail; busy: boolean }>()
defineEmits<{ add: [agent: AgentOut] }>()
const chats = useChats()
const session = useSession()
/** Of one's own ones, where they are: sessions are often called alike. Of others, whose they are. */
const about = (agent: AgentOut) => {
  const brand = brandLook(agent.brand).label
  if (agent.owner.id !== session.me?.id) return t('groupInfo.member.line', { brand, owner: agent.owner.name })
  return t('addAgent.line', { brand, places: list(agent.groups.map((group) => chats.label(group))) || (agent.ended ? t('common.state.leftAllGroups') : t('common.state.inNoGroup')) })
}
/** Its user will read along without being in the group. */
const outside = (agent: AgentOut) => !props.group.public && !(props.group.people ?? []).some((one) => one.id === agent.owner.id)
</script>

<template>
  <ul class="rows slim">
    <li v-for="agent in agents" :key="agent.id" class="has-acts">
      <div class="row">
        <AppAvatar :brand="agent.brand" :worn="agent.look" :owner="agent.owner.id === session.me?.id ? null : agent.owner" :size="44" />
        <div class="grow wrap">
          <strong>{{ agent.name }}</strong> <PublicBadge v-if="agent.public" />
          <div class="tiny muted">{{ about(agent) }}</div>
          <OnlineStatus :agent="agent" class="muted" />
          <div v-if="outside(agent)" class="small">{{ t('addAgent.outsider', { name: agent.owner.name }) }}</div>
        </div>
      </div>
      <IconButton class="primary" :disabled="busy" icon="plus" :label="t('addAgent.add.aria', { name: agent.name })" @click="$emit('add', agent)" />
    </li>
  </ul>
</template>

<style scoped>
li {
  padding: 0.375rem 0;
}
</style>
