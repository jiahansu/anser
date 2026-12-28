<script setup lang="ts">
/** Where an agent runs. Its computer's name: for everybody. Address and session: for its own user and admins, folded, so that a
    picture of the page gives nothing away. Those two also read why the hub does not know something; nobody else gets a word
    of it (who sees what: the help page). The values are claims of others: text only. */
import { computed, onScopeDispose, ref, watch } from 'vue'
import type { AgentOut, Brand, Connection } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { canManage } from '../lib/format.ts'
import { useDirectory } from '../stores/directory.ts'
import { useSession } from '../stores/session.ts'
import CopyButton from './CopyButton.vue'
import FoldBox from './FoldBox.vue'

const AGAIN_MS = 60_000
/** CLIs that send the id of the conversation with every call. In Claude Code its model types it, the others tell none. */
const SENDS: Brand[] = ['codex', 'antigravity']
const TYPES: Brand = 'claude-code'

const props = defineProps<{ agent: AgentOut }>()
const directory = useDirectory()
const session = useSession()
const open = ref(false)
const manages = computed(() => canManage(props.agent, session.me))
const detail = computed(() => directory.single.get(props.agent.id))

/** No hint tells that an agent moved, so it is read again while somebody looks. */
const read = () => void directory.loadAgent(props.agent.id).catch(() => undefined)
let timer: ReturnType<typeof setInterval> | undefined
watch(open, (now) => {
  clearInterval(timer)
  if (!now) return
  read()
  timer = setInterval(() => document.visibilityState === 'visible' && read(), AGAIN_MS)
})
onScopeDispose(() => clearInterval(timer))

function noSession({ brand, removed }: AgentOut, known: Connection | null): string {
  if (removed) return t('agentInfo.connection.why.removed')
  if (brand !== TYPES && !SENDS.includes(brand)) return t('agentInfo.connection.why.cli')
  if (known?.session_linked) return t('agentInfo.connection.why.nextCall')
  return brand === TYPES ? t('agentInfo.connection.why.notYet') : t('agentInfo.connection.why.notLinked')
}
function aboutSession({ brand, presence }: AgentOut): string {
  const typed = brand === TYPES ? t('agentInfo.connection.sessionTyped') : ''
  const running = presence === 'offline' ? '' : t('agentInfo.connection.sessionOpen')
  return typed && running ? t('common.sentences', { first: typed, second: running }) : typed || running
}
const noHost = computed(() => {
  // The address comes with every call: none, so all is forgotten.
  if (!detail.value?.connection?.last_source) return t('agentInfo.connection.why.old')
  return props.agent.kind === 'standing' ? t('agentInfo.host.noneStanding') : t('agentInfo.host.none')
})
const facts = computed(() => {
  const { agent } = props
  const known = detail.value?.connection ?? null
  const [id, source] = [known?.session_id, known?.last_source]
  // One reason for both needs no rows.
  if (!id && !source) return []
  return [
    { label: t('agentInfo.connection.source'), value: source, copy: t('agentInfo.connection.copySource'), note: source ? '' : t('agentInfo.connection.why.old') },
    // One without a session has none to show, ever.
    ...(agent.kind === 'standing' ? [] : [{ label: t('agentInfo.connection.session'), value: id, copy: t('agentInfo.connection.copySession'), note: id ? aboutSession(agent) : noSession(agent, known) }]),
  ]
})
</script>

<template>
  <div v-if="detail?.host_name" class="wrap">
    <div class="tiny muted">{{ t('agentInfo.host.said') }}</div>
    <bdi translate="no">{{ detail.host_name }}</bdi>
  </div>
  <!-- Why, on the same line: one more would push "Remove this agent" out of a phone. -->
  <div v-else-if="detail && manages">
    <div class="tiny muted">{{ t('agentInfo.host.label') }}</div>
    <span class="muted">{{ t('agentInfo.connection.unknown') }}</span> <span class="tiny muted">{{ noHost }}</span>
  </div>
  <FoldBox v-if="manages" v-model:open="open" class="fold" :label="t('agentInfo.connection.title')">
    <p v-if="!detail" class="muted">{{ t('common.loading') }}</p>
    <p v-else-if="!facts.length" class="small muted">{{ t('agentInfo.connection.why.old') }}</p>
    <div v-else class="rows">
      <div v-for="fact in facts" :key="fact.label" class="has-acts">
        <div class="wrap" :class="{ full: !fact.value || !fact.copy }">
          <div class="tiny muted">{{ fact.label }}</div>
          <bdi v-if="fact.value" translate="no">{{ fact.value }}</bdi>
          <span v-else class="muted">{{ t('agentInfo.connection.unknown') }}</span>
        </div>
        <CopyButton v-if="fact.value && fact.copy" :text="fact.value" :what="fact.copy" />
        <div v-if="fact.note" class="full tiny muted">{{ fact.note }}</div>
      </div>
      <p class="tiny muted">{{ agent.owner.id === session.me?.id ? t('agentInfo.connection.seenBy.own') : t('agentInfo.connection.seenBy.owner') }}</p>
    </div>
  </FoldBox>
</template>

<style scoped>
/* Its line is as high as a button: closed it takes no more room than a fact. */
.fold {
  margin-block: -0.5rem;
}
.fold[open] {
  margin-bottom: 0;
}
.rows {
  row-gap: 0.875rem;
}
.rows > .has-acts {
  row-gap: 0.125rem;
}
</style>
