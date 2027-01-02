<script setup lang="ts">
/** An agent asks to bring others into its group: one press decides on all of them. Then who came, and what became of the rest.
    Names and reason are the agent's own words: plain text, apart from what the hub says. */
import { computed, nextTick, onMounted, reactive, ref, useId, watch } from 'vue'
import type { InviteChange, InvitedRun, InviteOut } from '../api/types.ts'
import { list, t } from '../i18n/index.ts'
import { brandLook } from '../lib/brand.ts'
import { useNow } from '../lib/clock.ts'
import { duration } from '../lib/format.ts'
import { runStanding } from '../lib/launch.ts'
import { useDirectory } from '../stores/directory.ts'
import { useLaunchers } from '../stores/launchers.ts'
import ActionRow from './ActionRow.ts'
import AnswerHere from './AnswerHere.vue'
import AppAvatar from './AppAvatar.vue'
import AppIcon from './AppIcon.vue'
import IconButton from './IconButton.vue'
import InviteLine from './InviteLine.vue'
import LaunchState from './LaunchState.vue'
import OpenAsDialog from './OpenAsDialog.vue'

/** `over`: it ended while this page showed it, before or after the press. */
const props = defineProps<{ invite: InviteOut; over?: 'undecided' | 'late' | 'withdrawn'; busy?: boolean; error?: string }>()
defineEmits<{ approve: [changes: InviteChange[]]; reject: []; withdraw: []; understood: [] }>()
const now = useNow()
const directory = useDirectory()
const launchers = useLaunchers()

const agent = computed(() => props.invite.agent.name)
const left = computed(() => duration(Date.parse(props.invite.expires_at) - now.value.getTime()))
const since = computed(() => duration(now.value.getTime() - Date.parse(props.invite.requested_at)))
type New = InviteOut['invited'][number]
const all = computed(() => props.invite.invited.length + props.invite.closed.length)
const come = computed(() => props.invite.invited.filter((one) => one.agent_id).length + props.invite.closed.filter(({ run }) => run.listening).length)
const agreed = computed(() => props.over !== 'undecided' && props.invite.status !== 'pending')
/** In the hub's words, not in the agent's: what its computer will do after the press. */
const parts = computed(() =>
  ([true, false] as const)
    .map((running) => ({
      running,
      label: running ? t('todo.invites.running') : props.invite.computer ? t('todo.invites.opens') : t('todo.invites.new'),
      all: props.invite.invited.filter((one) => one.running === running),
    }))
    .filter(({ all }) => all.length),
)
/** One under the other, for each has something of its own to say or to press. */
const lined = (running: boolean) => (running ? agreed.value : props.invite.invited.some((one) => one.run))
/** Something is left to do for one that runs, or for a new one that the agent opens. */
const waits = (running: boolean) => props.invite.invited.some((one) => one.running === running && !one.agent_id && byAgent(one))
const missing = computed(() => list([...props.invite.invited.filter((one) => !one.agent_id).map((one) => one.name), ...props.invite.closed.filter(({ run }) => !run.listening).map((one) => one.agent.name)]))

/* --- what a computer opens --- */

/** Chosen here and sent with the press. */
const changes = reactive(new Map<string, InviteChange>())
const changing = ref<New | null>(null)
const choosing = ref(false)
const byAgent = (one: New) => !one.run || (changes.get(one.id)?.by_agent ?? one.run.state === 'handed')
const computerOf = (run: InvitedRun) => launchers.byId(run.launcher_id)
onMounted(() => props.invite.computer && !launchers.all && void launchers.load().catch(() => {}))
/** CLI, model and effort, in the words of that computer. What its user said and the computer does not know stands alone: it may name another CLI. */
function as(one: New): string {
  const run = one.run!
  const { cli, model, effort, remote_control } = { ...run, ...changes.get(one.id) }
  const label = computerOf(run)?.clis.find((there) => there.cli === cli)?.models.find(({ id }) => id === model)?.label ?? model
  const said = changes.has(one.id) ? null : run.said
  const words = said ?? [brandLook(cli).label, label, effort].filter(Boolean).join(' · ')
  if (byAgent(one)) return t('todo.invites.byAgentAs', { name: agent.value, words })
  const remote = cli === 'claude-code' && (remote_control ?? true) && computerOf(run)?.settings.remote_control
  return [words, !label && !effort && t('computer.launch.asSet'), remote && t('computer.rules.remote')].filter(Boolean).join(' · ')
}
/** After the press: how it is there. */
const standing = (run: InvitedRun | null) => (run && run.state !== 'proposed' && run.state !== 'handed' ? runStanding(run, now.value, 'computer.state.back') : null)
function change(one: New): void {
  changing.value = one
  choosing.value = true
}
const panel = useId()
const answering = ref('')
const where = computed(() => {
  const { computer, invited, closed, host_name: host } = props.invite
  const fresh = invited.filter((one) => !one.running)
  const first = fresh.find((one) => !byAgent(one))?.run
  if (first) return first.folder ? t('todo.invites.in', { host: computer!, folder: first.folder }) : t('todo.invites.on', { host: computer! })
  if (fresh.length) return host ? t('todo.invites.on', { host }) : t('todo.invites.somewhere')
  return closed.length ? t('todo.invites.again', { host: computer! }) : t('todo.invites.joins')
})
const end = computed(() => {
  const facts = { name: agent.value, names: missing.value }
  if (props.over === 'undecided') return t('todo.invites.over.undecided', facts)
  return props.over === 'late' ? t('todo.invites.over.late', facts) : t('todo.invites.over.withdrawn', facts)
})

/** The button that has the focus may go: its session has come, or its line after all. */
const card = ref<HTMLElement>()
async function keepFocus(): Promise<void> {
  if (!card.value?.contains(document.activeElement)) return
  await nextTick()
  if (document.activeElement === document.body) card.value?.focus()
}
watch(() => props.invite, keepFocus)
</script>

<template>
  <div ref="card" class="stack">
    <div class="row">
      <AppAvatar :brand="invite.agent.brand" :worn="directory.worn(invite.agent)" />
      <div class="grow wrap">
        <strong>{{ agent }}</strong>
        <div class="small muted">{{ t('todo.invites.summary', { cli: brandLook(invite.agent.brand).label, group: invite.group.name, n: all }) }}</div>
      </div>
    </div>
    <div class="said-by">
      <template v-for="{ running, label, all: ones } in parts" :key="`${running}`">
        <div class="tiny muted">{{ label }}</div>
        <ul :aria-label="label" :class="{ rows: lined(running) && !over }">
          <li v-for="one in ones" :key="one.id" :class="{ 'has-acts': !over && (agreed ? running && !one.agent_id : one.run) }">
            <div class="wrap one">
              <strong>{{ one.name }}</strong>
              <span v-if="agreed && one.agent_id" class="small came"><AppIcon name="check" :size="16" />{{ t('todo.invites.came') }}</span>
              <template v-else-if="one.run && !over">
                <LaunchState v-if="standing(one.run)" :open="answering === one.id" :standing="standing(one.run)!" :panel="`${panel}-${one.id}`" @update:open="(now) => (answering = now ? one.id : '')" />
                <span v-else class="small muted">{{ as(one) }}</span>
              </template>
              <AnswerHere v-if="answering === one.id && standing(one.run)?.waits" :id="`${panel}-${one.id}`" :what="one.run!.id" :brand="one.run!.cli" :waits="standing(one.run)!.waits!" />
            </div>
            <InviteLine v-if="running && agreed && !over && !one.agent_id" :id="one.id" :invite="invite.id" :name="one.name" @had="keepFocus" />
            <IconButton v-else-if="one.run && !agreed && computerOf(one.run)" icon="pencil" :size="20" :disabled="busy" :label="t('todo.invites.change.title', { name: one.name })" @click="change(one)" />
          </li>
        </ul>
      </template>
      <template v-if="invite.closed.length">
        <div class="tiny muted">{{ t('todo.invites.closed') }}</div>
        <ul :aria-label="t('todo.invites.closed')">
          <li v-for="one in invite.closed" :key="one.run.id" class="wrap one">
            <strong>{{ one.agent.name }}</strong>
            <LaunchState v-if="!over && standing(one.run)" :open="answering === one.run.id" :standing="standing(one.run)!" :panel="`${panel}-${one.run.id}`" @update:open="(now) => (answering = now ? one.run.id : '')" />
            <AnswerHere v-if="answering === one.run.id && standing(one.run)?.waits" :id="`${panel}-${one.run.id}`" :what="one.agent.id" :brand="one.agent.brand" :waits="standing(one.run)!.waits!" />
          </li>
        </ul>
      </template>
      <template v-if="!agreed">
        <div class="tiny muted">{{ t('todo.invites.reason') }}</div>
        <p class="wrap">{{ invite.reason }}</p>
      </template>
    </div>
    <template v-if="over">
      <p class="note">{{ end }}</p>
      <button type="button" class="btn" :aria-label="t('todo.invites.gotItAria', { name: agent })" @click="$emit('understood')">{{ t('common.action.gotIt') }}</button>
    </template>
    <template v-else-if="agreed">
      <p class="state">{{ come ? t('todo.invites.progress', { come, all, left }) : t('todo.invites.none', { left }) }}</p>
      <p v-if="waits(true)" class="small">{{ t('todo.invites.paste', { name: agent }) }}</p>
      <p v-if="waits(false)" class="small">{{ t('todo.invites.terminals', { name: agent }) }}</p>
      <button type="button" class="btn" :disabled="busy" :aria-label="t('todo.invites.withdrawAria', { name: agent })" @click="$emit('withdraw')">{{ t('todo.invites.withdraw') }}</button>
    </template>
    <template v-else>
      <ul class="known small" :aria-label="t('todo.joins.known')">
        <li><AppIcon name="log" :size="18" />{{ t('todo.joins.times', { since, left }) }}</li>
        <li><AppIcon name="info" :size="18" />{{ where }}</li>
      </ul>
      <ActionRow decision>
        <button type="button" class="btn" :disabled="busy" :aria-label="t('todo.invites.rejectAria', { name: agent })" @click="$emit('reject')">{{ t('common.action.reject') }}</button>
        <button type="button" class="btn primary" :disabled="busy" :aria-label="t('todo.invites.approveAria', { name: agent })" @click="$emit('approve', [...changes.values()])">{{ t('question.fixed.agree') }}</button>
      </ActionRow>
    </template>
    <p v-if="error" class="error small" role="alert">{{ error }}</p>
    <OpenAsDialog
      v-if="changing?.run && computerOf(changing.run)"
      :id="changing.id"
      v-model:open="choosing"
      :name="changing.name"
      :asker="agent"
      :run="changing.run"
      :computer="computerOf(changing.run)!"
      :change="changes.get(changing.id)"
      @chosen="(chosen) => changes.set(chosen.invite_id, chosen)"
    />
  </div>
</template>

<style scoped>
.known {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
.known li {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  overflow-wrap: anywhere;
}
.known .icon {
  margin-top: 0.125rem;
  color: var(--muted);
}
.said-by {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  padding: 0.625rem 0.75rem;
  border-left: 3px solid var(--line);
}
.said-by ul:not(.rows) {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 1rem;
}
.said-by ul {
  margin: 0;
  padding: 0;
  list-style: none;
}
.said-by li:not(.has-acts) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0 0.375rem;
}
.said-by .tiny:not(:first-child) {
  margin-top: 0.375rem;
}
.said-by .rows {
  row-gap: 0.5rem;
}
.one {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0 0.5rem;
}
.one > .ways {
  flex-basis: 100%;
}
.came {
  display: inline-flex;
  align-items: center;
  gap: 0.125rem;
}
.state {
  font-weight: 700;
}
</style>
