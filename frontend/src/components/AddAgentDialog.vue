<script setup lang="ts">
/** Agents that are connected already join at once, without a request: one's own, and public ones of others by whoever may
    change the group. */
import { computed, ref, watch } from 'vue'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { AgentOut, GroupDetail } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { byPresence, canBringIn } from '../lib/format.ts'
import { toast } from '../lib/toast.ts'
import { useDirectory } from '../stores/directory.ts'
import { useLaunchers } from '../stores/launchers.ts'
import { useSession } from '../stores/session.ts'
import AddAgentRows from './AddAgentRows.vue'
import AppDialog from './AppDialog.vue'
import AppIcon from './AppIcon.vue'
import FoldBox from './FoldBox.vue'
import LaunchDialog from './LaunchDialog.vue'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ group: GroupDetail }>()
const emit = defineEmits<{ added: []; closed: [] }>()
const directory = useDirectory()
const session = useSession()
const launchers = useLaunchers()
const busy = ref(false)
const error = ref('')
/** Who stands where is settled once the list is read, whoever comes online or goes: a press adds at once, so no row may move under
    the finger. */
const places = ref<Map<string, { at: number; away: boolean }> | null>(null)
const at = (agent: AgentOut) => places.value?.get(agent.id)?.at ?? places.value?.size ?? 0
const away = (agent: AgentOut) => places.value?.get(agent.id)?.away ?? agent.presence === 'offline'
/** Also sessions that are in no group: their key still works. */
const known = computed(() =>
  places.value ? (directory.everyone ?? []).filter((agent) => canBringIn(agent, props.group, session.me?.id)).sort((a, b) => at(a) - at(b)) : [],
)
const free = computed(() => {
  const inside = new Set(props.group.members.map((member) => member.id))
  return known.value.filter((agent) => !inside.has(agent.id))
})
const mine = computed(() => free.value.filter((agent) => agent.owner.id === session.me?.id))
const online = computed(() => mine.value.filter((agent) => !away(agent)))
/** Old sessions pile up. */
const offline = computed(() => mine.value.filter(away))
const others = computed(() => free.value.filter((agent) => agent.owner.id !== session.me?.id))
const unfolded = ref(false)

let openings = 0
async function load(): Promise<void> {
  const opening = ++openings
  error.value = ''
  places.value = null
  void launchers.load().catch(() => {})
  const reason = await directory.loadEveryone().catch((failure: unknown) => failure)
  // Closed and opened again meanwhile.
  if (opening !== openings) return
  if (reason) error.value = errorText(reason)
  places.value = new Map([...(directory.everyone ?? [])].sort(byPresence).map((agent, n) => [agent.id, { at: n, away: agent.presence === 'offline' }]))
  unfolded.value = !online.value.length
}
watch(open, (now) => now && void load())

/** This dialog goes first: two over each other have two ways back. */
const launching = ref(false)
let next = false
function launch(): void {
  next = true
  open.value = false
}
function closed(): void {
  if (next) launching.value = true
  else emit('closed')
  next = false
}

async function add(agent: AgentOut): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await api.addMember(props.group.id, agent.id)
    void toast(t('addAgent.add.done', { name: agent.name }))
    open.value = false
    emit('added')
  } catch (reason) {
    error.value = errorText(reason)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AppDialog v-model:open="open" cross :title="t('addAgent.title')" @closed="closed">
    <p v-if="free.length">{{ t('addAgent.intro') }}</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <section v-if="mine.length" :aria-label="t('addAgent.mine')">
      <h3>{{ t('addAgent.mine') }}</h3>
      <AddAgentRows v-if="online.length" :agents="online" :group="group" :busy="busy" @add="add" />
      <FoldBox v-if="offline.length" v-model:open="unfolded" :label="t('addAgent.offline', { n: offline.length })">
        <AddAgentRows :agents="offline" :group="group" :busy="busy" @add="add" />
      </FoldBox>
    </section>
    <section v-if="others.length" :aria-label="t('addAgent.others')">
      <h3>{{ t('addAgent.others') }}</h3>
      <p class="small muted">{{ t('addAgent.told') }}</p>
      <AddAgentRows :agents="others" :group="group" :busy="busy" @add="add" />
    </section>
    <p v-if="!places" class="muted" role="status">{{ t('common.loading') }}</p>
    <p v-else-if="directory.everyone && !free.length" class="muted">{{ known.length ? t('addAgent.allInside') : t('addAgent.none') }}</p>
    <button v-if="launchers.open.length" type="button" class="line-btn" @click="launch"><AppIcon name="newAgent" />{{ t('computer.launch.open') }}</button>
  </AppDialog>
  <LaunchDialog v-model:open="launching" :group="group" @closed="emit('closed')" />
</template>

<style scoped>
h3 {
  font-size: 1rem;
}
</style>
