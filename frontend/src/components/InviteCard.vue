<script setup lang="ts">
/** An agent asks to bring others into its group: one press decides on all of them. Then who came, and what became of the rest.
    Names and reason are the agent's own words: plain text, apart from what the hub says. */
import { computed, nextTick, ref, watch } from 'vue'
import type { InviteOut } from '../api/types.ts'
import { list, t } from '../i18n/index.ts'
import { brandLook } from '../lib/brand.ts'
import { useNow } from '../lib/clock.ts'
import { duration } from '../lib/format.ts'
import { useDirectory } from '../stores/directory.ts'
import ActionRow from './ActionRow.ts'
import AppAvatar from './AppAvatar.vue'
import AppIcon from './AppIcon.vue'
import InviteLine from './InviteLine.vue'

/** `over`: it ended while this page showed it, before or after the press. */
const props = defineProps<{ invite: InviteOut; over?: 'undecided' | 'late' | 'withdrawn'; busy?: boolean; error?: string }>()
defineEmits<{ approve: []; reject: []; withdraw: []; understood: [] }>()
const now = useNow()
const directory = useDirectory()

const agent = computed(() => props.invite.agent.name)
const left = computed(() => duration(Date.parse(props.invite.expires_at) - now.value.getTime()))
const since = computed(() => duration(now.value.getTime() - Date.parse(props.invite.requested_at)))
const come = computed(() => props.invite.invited.filter((one) => one.agent_id).length)
const agreed = computed(() => props.over !== 'undecided' && props.invite.status !== 'pending')
/** In the hub's words, not in the agent's: what its computer will do after the press. */
const parts = computed(() =>
  ([true, false] as const).map((running) => ({ running, all: props.invite.invited.filter((one) => one.running === running) })).filter(({ all }) => all.length),
)
const opens = computed(() => props.invite.invited.some((one) => !one.running))
/** Something is left to do for one that runs, or for a new one. */
const waits = (running: boolean) => props.invite.invited.some((one) => one.running === running && !one.agent_id)
const missing = computed(() => list(props.invite.invited.filter((one) => !one.agent_id).map((one) => one.name)))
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
        <div class="small muted">{{ t('todo.invites.summary', { cli: brandLook(invite.agent.brand).label, group: invite.group.name, n: invite.invited.length }) }}</div>
      </div>
    </div>
    <div class="said-by">
      <template v-for="{ running, all } in parts" :key="`${running}`">
        <div class="tiny muted">{{ running ? t('todo.invites.running') : t('todo.invites.new') }}</div>
        <ul :aria-label="running ? t('todo.invites.running') : t('todo.invites.new')" :class="{ rows: running && agreed && !over }">
          <li v-for="one in all" :key="one.id" :class="{ 'has-acts': running && agreed && !over && !one.agent_id }">
            <strong class="wrap">{{ one.name }}</strong>
            <span v-if="agreed && one.agent_id" class="small came"><AppIcon name="check" :size="16" />{{ t('todo.invites.came') }}</span>
            <InviteLine v-else-if="running && agreed && !over" :id="one.id" :invite="invite.id" :name="one.name" @had="keepFocus" />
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
      <p class="state">{{ come ? t('todo.invites.progress', { come, all: invite.invited.length, left }) : t('todo.invites.none', { left }) }}</p>
      <p v-if="waits(true)" class="small">{{ t('todo.invites.paste', { name: agent }) }}</p>
      <p v-if="waits(false)" class="small">{{ t('todo.invites.terminals', { name: agent }) }}</p>
      <button type="button" class="btn" :disabled="busy" :aria-label="t('todo.invites.withdrawAria', { name: agent })" @click="$emit('withdraw')">{{ t('todo.invites.withdraw') }}</button>
    </template>
    <template v-else>
      <ul class="known small" :aria-label="t('todo.joins.known')">
        <li><AppIcon name="log" :size="18" />{{ t('todo.joins.times', { since, left }) }}</li>
        <li><AppIcon name="info" :size="18" />{{ !opens ? t('todo.invites.joins') : invite.host_name ? t('todo.invites.on', { host: invite.host_name }) : t('todo.invites.somewhere') }}</li>
      </ul>
      <ActionRow decision>
        <button type="button" class="btn" :disabled="busy" :aria-label="t('todo.invites.rejectAria', { name: agent })" @click="$emit('reject')">{{ t('common.action.reject') }}</button>
        <button type="button" class="btn primary" :disabled="busy" :aria-label="t('todo.invites.approveAria', { name: agent })" @click="$emit('approve')">{{ t('question.fixed.agree') }}</button>
      </ActionRow>
    </template>
    <p v-if="error" class="error small" role="alert">{{ error }}</p>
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
.came {
  display: inline-flex;
  align-items: center;
  gap: 0.125rem;
}
.state {
  font-weight: 700;
}
</style>
