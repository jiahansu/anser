<script setup lang="ts">
/** Public agents join at once, without an approval. Into a private group its owner brings them, everybody else only their own. */
import { computed, ref, watch } from 'vue'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { AgentOut, GroupDetail } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { brandLook } from '../lib/brand.ts'
import { canBringIn, mayChange, PRESENCE } from '../lib/format.ts'
import { toast } from '../lib/toast.ts'
import { useDirectory } from '../stores/directory.ts'
import { useSession } from '../stores/session.ts'
import AppAvatar from './AppAvatar.vue'
import AppDialog from './AppDialog.vue'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ group: GroupDetail }>()
const emit = defineEmits<{ added: []; closed: [] }>()
const directory = useDirectory()
const session = useSession()
const busy = ref('')
const error = ref('')
const known = computed(() => (directory.agents ?? []).filter((agent) => canBringIn(agent, props.group, session.me?.id)))
const free = computed(() => {
  const inside = new Set(props.group.members.map((member) => member.id))
  return known.value.filter((agent) => !inside.has(agent.id))
})
/** Its user will read along without being in the group. */
const outside = (agent: AgentOut) => !props.group.public && !(props.group.people ?? []).some((one) => one.id === agent.owner.id)

async function load(): Promise<void> {
  error.value = ''
  await directory.loadAgents().catch((reason) => (error.value = errorText(reason)))
}
watch(open, (now) => now && void load())

async function add(agent: { id: string; name: string }): Promise<void> {
  if (busy.value) return
  busy.value = agent.id
  error.value = ''
  try {
    await api.addMember(props.group.id, agent.id)
    void toast(t('addPublic.add.done', { name: agent.name }))
    open.value = false
    emit('added')
  } catch (reason) {
    error.value = errorText(reason)
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <AppDialog v-model:open="open" :title="t('addPublic.title')" @closed="emit('closed')">
    <p>{{ t('addPublic.intro') }}</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <ul v-if="free.length" class="rows">
      <li v-for="agent in free" :key="agent.id" class="has-acts">
        <div class="row">
          <AppAvatar :brand="agent.brand" :size="44" />
          <div class="grow wrap">
            <strong>{{ agent.name }}</strong>
            <div class="tiny muted">{{ t('status.agent.line', { brand: brandLook(agent.brand).label, owner: agent.owner.name, presence: PRESENCE[agent.presence] }) }}</div>
            <div v-if="outside(agent)" class="small">{{ t('addPublic.outsider', { name: agent.owner.name }) }}</div>
          </div>
        </div>
        <button type="button" class="btn primary" :disabled="!!busy" :aria-label="t('addPublic.add.aria', { name: agent.name })" @click="add(agent)">
          {{ t('addPublic.add.action') }}
        </button>
      </li>
    </ul>
    <p v-else-if="directory.agents" class="muted">{{ !mayChange(group, session.me?.id) ? t('addPublic.nothing') : known.length ? t('addPublic.allInside') : t('addPublic.none') }}</p>
    <p v-else-if="!error" class="muted" role="status">{{ t('common.loading') }}</p>
    <button type="button" class="btn" @click="open = false">{{ t('common.action.close') }}</button>
  </AppDialog>
</template>

<style scoped>
li {
  padding: 0.375rem 0;
}
</style>
