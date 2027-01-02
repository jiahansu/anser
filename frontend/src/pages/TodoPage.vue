<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { I18nT } from 'vue-i18n'
import { ApiError, errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { CutOffOut, GroupDetail, GroupOut, InviteChange, InviteOut, JoinOut, OwnAgentOut, PairingOut, QuestionOut, UserOut } from '../api/types.ts'
import ActionRow from '../components/ActionRow.ts'
import AppAvatar from '../components/AppAvatar.vue'
import AppIcon from '../components/AppIcon.vue'
import CodeBox from '../components/CodeBox.vue'
import CutOffCard from '../components/CutOffCard.vue'
import FaceText from '../components/FaceText.vue'
import FailedNote from '../components/FailedNote.vue'
import InviteCard from '../components/InviteCard.vue'
import KickDialog, { type KickTarget } from '../components/KickDialog.vue'
import LaunchState from '../components/LaunchState.vue'
import MoreMenu from '../components/MoreMenu.vue'
import OnlineStatus from '../components/OnlineStatus.vue'
import PairingCard from '../components/PairingCard.vue'
import PaneHeader from '../components/PaneHeader.vue'
import PublicBadge from '../components/PublicBadge.vue'
import QuestionCard from '../components/QuestionCard.vue'
import RemoveDialog, { type RemoveTarget } from '../components/RemoveDialog.vue'
import { list, t, tCode, type MessageKey } from '../i18n/index.ts'
import { brandLook } from '../lib/brand.ts'
import { useNow } from '../lib/clock.ts'
import { faceOf } from '../lib/faces.ts'
import { agentNote, dateTime, duration, joinTarget, listTime, pauseReason, warningText } from '../lib/format.ts'
import { isBack, runStanding } from '../lib/launch.ts'
import { startable, useLaunching } from '../lib/launching.ts'
import { onLost } from '../lib/lost.ts'
import { useChats } from '../stores/chats.ts'
import { useDirectory } from '../stores/directory.ts'
import { useDrafts } from '../stores/drafts.ts'
import { useLaunchers } from '../stores/launchers.ts'

const chats = useChats()
const directory = useDirectory()
const drafts = useDrafts()
const now = useNow()
const todo = computed(() => chats.todo)
const loadError = ref('')
/** Result line per section, kept after its item is gone. */
const said = reactive({ joins: '', invites: '', questions: '', users: '', groups: '', offline: '', cut: '' })
/** The group that a result line names: the line goes with it. */
const told = new Map<keyof typeof said, string | undefined>()
/** The result line is about a rejected new agent, which only a holder of the connect code can have sent. */
const strangerRejected = ref(false)
const failed = reactive(new Map<string, string>())
const busy = reactive(new Set<string>())

const gone = (gid: string | undefined) => !!gid && directory.lost.has(gid)

async function load(): Promise<void> {
  loadError.value = ''
  await chats.loadTodo().catch((reason) => (loadError.value = errorText(reason)))
}
onMounted(load)

/** Runs one action on one item: blocks a second click, shows an error next to it, then refetches. `gid`: the group that `done` names. */
async function act(section: keyof typeof said, id: string, run: () => Promise<unknown>, done: string | (() => string), gid?: string): Promise<void> {
  if (busy.has(id)) return
  busy.add(id)
  failed.delete(id)
  if (section === 'joins') strangerRejected.value = false
  try {
    await run()
    const line = typeof done === 'string' ? done : done()
    said[section] = gone(gid) ? '' : line
    told.set(section, gid)
  } catch (reason) {
    failed.set(id, errorText(reason))
    said[section] = ''
  }
  await Promise.allSettled([chats.loadTodo(), chats.load()])
  busy.delete(id)
  // Settled elsewhere: the item is gone, and its error line with it.
  const error = failed.get(id)
  await nextTick()
  if (error && !document.getElementById(`item-${id}`)) {
    said[section] = error
    told.delete(section)
  }
  // The pressed button went away with its item.
  if (document.activeElement === document.body) document.getElementById(`t-${section}`)?.focus()
}

/* --- requests of agents: the one click that lets something in, so the card says all the hub knows --- */

/* Worded by the kind of request (`join`, `create`, `recognise`); a kind this page does not know gets a general sentence. */
/** Whose codes the three are, and what a tap on the right one does. */
const ask = (join: JoinOut) => tCode('todo.joins.ask', join.kind, { name: join.agent.name }) ?? t('todo.joins.ask.other', { name: join.agent.name })
/** What was let in. An agent that gets its first valid key, or a new one, saves it: its terminal may ask about that. */
function approved(join: JoinOut): string {
  const named = { name: join.agent.name, group: (join.kind === 'create' ? join.new_group_name : join.group?.name) ?? '' }
  const done = tCode('todo.joins.done', join.kind, named) ?? t('todo.joins.done.other', named)
  return join.kind === 'recognise' || !join.approved_before ? t('common.sentences', { first: done, second: t('todo.joins.goSave') }) : done
}
/** A new agent: only a holder of the connect code can have asked. A lost key needs the code too; that the page does not say
    so there is open (doc/decisions.md). */
const strange = (join: JoinOut) => join.kind !== 'recognise' && !join.approved_before
const TO_CODE = { path: '/me/connect', query: { show: 'code' } }
/** What a wrong tap came to: a sentence with the tapped code set apart inside it. */
const WRONG_CODE: Record<string, MessageKey> = { join: 'todo.wrongCode.text.join', create: 'todo.wrongCode.text.create', recognise: 'todo.wrongCode.text.recognise' }
const wrongCode = (join: JoinOut): MessageKey => WRONG_CODE[join.kind] ?? 'todo.wrongCode.text.other'
/** Requests that a wrong tap rejected: each stays on the page until the user has read why. */
const rejected = reactive(new Map<string, { join: JoinOut; code: string }>())
/** One tap on one of the three codes decides: the agent's own approves, another one rejects the request (decision R2). */
async function tap(join: JoinOut, code: string): Promise<void> {
  let wrong = false
  const approve = () =>
    api.approveJoin(join.id, code).catch((reason: unknown) => {
      if (!(reason instanceof ApiError) || reason.code !== 'WRONG_CODE') throw reason
      wrong = true
      if (!gone(join.group?.id)) rejected.set(join.id, { join, code })
    })
  await act('joins', join.id, approve, () => (wrong ? '' : approved(join)), join.group?.id)
  if (wrong) document.getElementById(`rejected-${join.id}`)?.focus()
}
function reject(join: JoinOut): Promise<void> {
  return act('joins', join.id, () => api.rejectJoin(join.id), () => {
    strangerRejected.value = strange(join)
    return t('todo.joins.rejected', { name: join.agent.name })
  })
}
async function understood(id: string, of: 'joins' | 'invites' = 'joins'): Promise<void> {
  rejected.delete(id)
  turnedAway.delete(id)
  over.delete(id)
  await nextTick()
  ;(document.getElementById(`t-${of}`) ?? document.querySelector<HTMLElement>('.main .pane-head h2'))?.focus()
}
/** How long ago it was asked, and how long it still waits. */
const times = (join: JoinOut) => t('todo.joins.times', { since: duration(now.value.getTime() - Date.parse(join.requested_at)), left: duration(Date.parse(join.expires_at) - now.value.getTime()) })
/** Another network than the browser's is a warning; an unknown one is not. */
const elsewhere = (join: JoinOut) => join.same_network === false

/* --- computers --- */

/** As with an agent: a wrong tap rejects, and that stays until it is read. */
const turnedAway = reactive(new Map<string, { pairing: PairingOut; code: string }>())
async function tapPairing(pairing: PairingOut, code: string): Promise<void> {
  let wrong = false
  const approve = () =>
    api.approveLauncher(pairing.id, code).catch((reason: unknown) => {
      if (!(reason instanceof ApiError) || reason.code !== 'WRONG_CODE') throw reason
      wrong = true
      turnedAway.set(pairing.id, { pairing, code })
    })
  await act('joins', pairing.id, approve, () => (wrong ? '' : t('computer.pair.done', { name: pairing.computer })))
  if (wrong) document.getElementById(`rejected-${pairing.id}`)?.focus()
}
const turnAway = (pairing: PairingOut) => act('joins', pairing.id, () => api.rejectLauncher(pairing.id), t('computer.pair.rejected', { name: pairing.computer }))
const onCut = (cut: CutOffOut, run: () => Promise<unknown>) => act('cut', cut.launcher.id, run, '')
watch(
  () => todo.value?.cut_off,
  async (now, before) => {
    if (now?.length) said.cut = ''
    for (const was of before ?? []) {
      if (let_go.delete(was.launcher.id) || !now || now.some(({ launcher }) => launcher.id === was.launcher.id)) continue
      // The card goes as well with a computer that has no connection, or with an agent that is removed.
      await launchers.load().catch(() => {})
      const there = launchers.byId(was.launcher.id)
      const back = was.agents.every(({ agent }) => there?.agents.some((entry) => entry.agent.id === agent.id && isBack(entry)))
      if (there?.online && back && !todo.value?.cut_off.length) said.cut = t('computer.cut.allBack', { computer: there.name })
    }
  },
)
const let_go = new Set<string>()
function letGo(cut: CutOffOut, ids: string[]): Promise<void> {
  let_go.add(cut.launcher.id)
  return onCut(cut, () => api.letGo(cut.launcher.id, ids))
}

/* --- an agent that wants to bring in others --- */

/** Those that ended while this page showed them: each stays until the user has read what became of it. */
const over = reactive(new Map<string, { invite: InviteOut; how: 'undecided' | 'late' | 'withdrawn' }>())
/** Ended by a press here: the result line says so. */
const settled = new Set<string>()
const asking = computed(() => todo.value?.invites.filter((invite) => invite.status === 'pending') ?? [])
/** The user agreed, and not all have come. */
const coming = computed(() => todo.value?.invites.filter((invite) => invite.status !== 'pending') ?? [])
/** The card itself says what comes now, so it gets the focus instead of a result line. */
async function approveInvite(invite: InviteOut, changes: InviteChange[]): Promise<void> {
  // Of an earlier request: it would stand there as if it were said of this one.
  said.invites = ''
  await act('joins', invite.id, () => api.approveInvite(invite.id, changes), '', invite.group.id)
  if (!failed.has(invite.id)) document.getElementById(`item-${invite.id}`)?.focus()
}
function endInvite(section: 'joins' | 'invites', invite: InviteOut, run: (id: string) => Promise<unknown>, done: string): Promise<void> {
  return act(section, invite.id, async () => {
    settled.add(invite.id)
    await run(invite.id).catch((reason: unknown) => {
      settled.delete(invite.id)
      throw reason
    })
  }, done, invite.group.id)
}
watch(
  () => todo.value?.invites,
  async (now, before) => {
    // All have come, or the time is over: with the card goes the button that had the focus.
    if (before?.some((was) => was.status !== 'pending' && !settled.has(was.id) && !now?.some(({ id }) => id === was.id))) keepFocus('invites')
    for (const was of before ?? []) {
      if (settled.has(was.id) || now?.some((invite) => invite.id === was.id) || gone(was.group.id)) continue
      const invite = await api.inviteRequest(was.id).catch(() => null)
      if (!invite || invite.status === 'pending' || invite.status === 'approved' || gone(was.group.id)) continue
      // Decided on another page: that one said it.
      if (invite.status === 'rejected') continue
      if (invite.status !== 'done') over.set(was.id, { invite, how: invite.status === 'withdrawn' ? 'withdrawn' : was.status === 'pending' ? 'undecided' : 'late' })
      else {
        said.invites = t('todo.invites.all', { names: list([...invite.invited.map((one) => one.name), ...invite.closed.map((one) => one.agent.name)]), group: invite.group.name })
        told.set('invites', invite.group.id)
      }
    }
  },
)

function decideUser(user: UserOut, approve: boolean): Promise<void> {
  return act(
    'users',
    user.id,
    () => api.decideUser(user.id, approve ? 'approve' : 'reject'),
    approve ? t('todo.users.approved', { email: user.email }) : t('todo.users.rejected', { email: user.email }),
  )
}

/* --- groups --- */

/** A group can stand in more than one list: its item in the paused ones. */
const pausedKey = (group: GroupOut) => `p:${group.id}`

const resume = (group: GroupOut): Promise<void> =>
  act('groups', pausedKey(group), () => directory.setPaused(group.id, false), t('todo.groups.resumed', { group: group.name }), group.id)

/** Groups that need a decision about their lead: it was lost, or it is offline and will be lost. */
const leadItems = computed(() => [
  ...(todo.value?.leaderless_groups ?? []).map((group) => ({ group, lost: true })),
  ...(todo.value?.lead_offline_groups ?? []).map((group) => ({ group, lost: false })),
])
/* A lead is chosen among the members, which the to-do does not carry. */
const details = computed(() => new Map(leadItems.value.map(({ group }) => [group.id, directory.groups.get(group.id)])))
watch(
  () => leadItems.value.map(({ group }) => group.id).join(),
  () => {
    for (const { group } of leadItems.value) void directory.loadGroup(group.id).catch(() => {})
  },
  { immediate: true },
)
const NO_LEAD = 'none'
const leads = reactive(new Map<string, string>())
function setLead(group: GroupOut, detail: GroupDetail | undefined): Promise<void> {
  const choice = leads.get(group.id)
  if (!choice) {
    failed.set(group.id, t('todo.groups.chooseFirst'))
    return Promise.resolve()
  }
  const lead = detail?.members.find((member) => member.id === choice)
  return act(
    'groups',
    group.id,
    () => api.updateGroup(group.id, { lead_agent_id: lead?.id ?? null }),
    lead ? t('todo.groups.leadSet', { name: lead.name, group: group.name }) : t('todo.groups.leadNone', { group: group.name }),
    group.id,
  )
}

/* --- questions: one that ends while the user is writing stays on the page, with its end state and the unsent text --- */

const kept = drafts.ended
onUnmounted(() => kept.clear())
/** Of those: how they ended could not be read, and is not made up. */
const unclear = reactive(new Set<string>())
/** Before a card goes away: the focus inside it moves to the heading, or it would fall to the page. */
function keepFocus(name = 'questions'): void {
  const section = document.activeElement?.closest(`[aria-labelledby=t-${name}]`)
  if (section) void nextTick(() => section.contains(document.activeElement) || (document.getElementById(`t-${name}`) ?? document.querySelector<HTMLElement>('.main .pane-head h2'))?.focus())
}
onLost((gid) => {
  keepFocus()
  keepFocus('joins')
  keepFocus('invites')
  keepFocus('groups')
  for (const [id, { join }] of rejected) if (join.group?.id === gid) rejected.delete(id)
  for (const [id, { invite }] of over) if (invite.group.id === gid) over.delete(id)
  for (const [section, named] of told) if (named === gid) said[section] = ''
})
const questions = computed(() => {
  const open = todo.value?.questions ?? []
  return [...open, ...[...kept.values()].filter((question) => !open.some((item) => item.id === question.id))]
})
watch(
  () => todo.value?.questions,
  async (list, before) => {
    const gone = (before ?? []).filter((question) => !list?.some((item) => item.id === question.id))
    if (!gone.length) return
    for (const question of gone) if (!mine.has(question.id) && drafts.written(question.id)) kept.set(question.id, question)
    keepFocus()
    for (const question of gone) {
      if (mine.has(question.id)) continue
      const now = await api.question(question.id).catch(() => null)
      const end = now && now.status !== 'open' ? now : null
      // A kept card says itself how it ended: said here as well, the one would cut the other off in a screen reader.
      if (!kept.has(question.id)) said.questions = ended(question.agent.name, end)
      else if (end) kept.set(question.id, end)
      else unclear.add(question.id)
    }
  },
)
/** How a question ended that somebody or something else settled. `end`: null when its end state could not be read. */
function ended(name: string, end: QuestionOut | null): string {
  const named = { name }
  if (!end) return t('todo.questions.ended.other', named)
  if (end.status === 'answered') return end.answered_via === 'cli' ? t('todo.questions.ended.answered.cli', named) : t('todo.questions.ended.answered.other', named)
  return tCode('todo.questions.ended', end.status, named) ?? t('todo.questions.ended.other', named)
}
/** Where it was asked, and how long ago. */
function asked(question: QuestionOut): string {
  const since = duration(now.value.getTime() - Date.parse(question.created_at))
  return question.group ? t('todo.questions.inGroup', { group: chats.label(question.group), since }) : t('todo.questions.inPrivate', { since })
}
/** Answered here: the result line already says so. Also one that only seemed lost: the hub took it, its reply did not arrive. */
const mine = new Set<string>()
function answered(question: QuestionOut): void {
  mine.add(question.id)
  if (kept.has(question.id)) keepFocus()
  kept.delete(question.id)
  said.questions = t('todo.questions.answered', { name: question.agent.name })
}

/* --- own agents --- */

const launchers = useLaunchers()
const starting = useLaunching()
onMounted(() => void (launchers.all ?? launchers.load().catch(() => {})))
/** On a computer that is there and can open it again. */
function closedAt(aid: string) {
  const there = launchers.holder(aid)
  return there && startable(there.launcher, there.entry) ? there : null
}
/** After a press: how far it is, or why not. */
function opening(aid: string) {
  const run = launchers.holder(aid)?.entry.run
  return run && !run.listening ? runStanding(run, now.value) : null
}
const anyClosed = computed(() => !!todo.value?.offline_agents.some(({ id }) => closedAt(id)))
const away = (agent: OwnAgentOut) => [
  { label: t('common.action.kick'), name: t('common.action.kickOne', { name: agent.name }), danger: true, run: () => void (kicking.value = { id: agent.id, name: agent.name, groups: agent.groups }) },
  { label: t('common.action.remove'), name: t('common.action.removeOne', { name: agent.name }), danger: true, run: () => void (removing.value = { id: agent.id, name: agent.name, groups: agent.groups, linked: agent.session_linked }) },
]
function start(aid: string, press: Event): Promise<void> {
  const { launcher, entry } = closedAt(aid)!
  return starting.start(launcher, entry, press)
}
watch(
  () => todo.value?.offline_agents,
  () => keepFocus('offline'),
)

const kicking = ref<KickTarget | null>(null)
const removing = ref<RemoveTarget | null>(null)
/** The row and its buttons are gone: the focus goes to the heading of what is left, or of the page. */
async function settle(done: string): Promise<void> {
  said.offline = done
  await nextTick()
  ;(document.getElementById('t-offline') ?? document.querySelector<HTMLElement>('.main .pane-head h2'))?.focus()
}

const groupItems = computed(() => (todo.value ? todo.value.paused_groups.length + leadItems.value.length : 0))
const nothing = computed(() => todo.value && !chats.count && !todo.value.invites.length && !over.size && !kept.size && !rejected.size && !turnedAway.size && !Object.values(said).some(Boolean))
</script>

<template>
  <PaneHeader :title="t('common.page.todo')" :subtitle="todo ? (chats.count ? t('todo.count', { n: chats.count }) : t('common.empty.todo')) : t('common.loading')" />
  <div class="pane-body paper scroller" tabindex="0" role="region" :aria-label="t('todo.region')">
    <div class="column">
      <div v-if="loadError && !todo" class="card">
        <FailedNote :text="loadError" @retry="load" />
      </div>
      <template v-if="todo">
        <p v-if="nothing" class="card">{{ t('todo.nothing') }}</p>

        <section v-if="todo.joins.length || todo.launchers.length || asking.length || rejected.size || turnedAway.size || said.joins" class="card" aria-labelledby="t-joins">
          <h3 id="t-joins" tabindex="-1">{{ t('todo.joins.title') }}</h3>
          <div v-for="[id, { join, code }] in rejected" :id="`rejected-${id}`" :key="`r:${id}`" class="stack item" tabindex="-1" role="alert">
            <div class="row">
              <AppAvatar :brand="join.agent.brand" :worn="directory.worn(join.agent)" />
              <div class="grow wrap">
                <strong>{{ join.agent.name }}</strong>
                <div class="small muted">{{ t('todo.joins.summary', { cli: brandLook(join.agent.brand).label, wants: joinTarget(join) }) }}</div>
              </div>
            </div>
            <I18nT :keypath="wrongCode(join)" tag="p" class="note" scope="global">
              <template #strong><strong>{{ t('todo.wrongCode.strong') }}</strong></template>
              <template #code><span class="tapped">{{ code }}</span></template>
              <template #name>{{ join.agent.name }}</template>
            </I18nT>
            <p class="small">{{ strange(join) ? t('todo.wrongCode.againNew') : t('todo.wrongCode.again') }}</p>
            <I18nT v-if="strange(join)" keypath="todo.joins.stranger" tag="p" class="small" scope="global">
              <template #link><RouterLink :to="TO_CODE" class="link-btn inline">{{ t('todo.joins.strangerLink') }}</RouterLink></template>
            </I18nT>
            <button type="button" class="btn" :aria-label="t('todo.wrongCode.gotItAria', { name: join.agent.name })" @click="understood(id)">{{ t('common.action.gotIt') }}</button>
          </div>
          <div v-for="join in todo.joins" :id="`item-${join.id}`" :key="join.id" class="stack item" :data-kind="join.kind">
            <div class="row">
              <AppAvatar :brand="join.agent.brand" :worn="directory.worn(join.agent)" />
              <div class="grow wrap">
                <strong>{{ join.agent.name }}</strong>
                <div class="small muted">{{ t('todo.joins.summary', { cli: brandLook(join.agent.brand).label, wants: joinTarget(join) }) }}</div>
              </div>
            </div>
            <p v-if="join.kind === 'recognise'" class="small">{{ t('todo.joins.lostKey', { name: join.agent.name }) }}</p>
            <!-- What the hub itself knows. Name, CLI and target above are only what the requester chose to say. -->
            <ul class="known small" :aria-label="t('todo.joins.known')">
              <li><AppIcon name="log" :size="18" />{{ times(join) }}</li>
              <li :class="{ warn: elsewhere(join) }">
                <AppIcon :name="elsewhere(join) ? 'info' : join.same_network ? 'check' : 'question'" :size="18" />
                <I18nT v-if="elsewhere(join)" keypath="common.sentences" tag="span" scope="global">
                  <template #first>
                    <I18nT keypath="todo.joins.network.different" tag="span" scope="global">
                      <template #caution><strong>{{ t('todo.joins.caution') }}</strong></template>
                    </I18nT>
                  </template>
                  <template #second>{{ join.source ? t('todo.joins.network.from', { address: join.source }) : '' }}</template>
                </I18nT>
                <span v-else-if="join.same_network">{{ t('todo.joins.network.same') }}</span>
                <span v-else>{{ join.source ? t('common.sentences', { first: t('todo.joins.network.unknown'), second: t('todo.joins.network.from', { address: join.source }) }) : t('todo.joins.network.unknown') }}</span>
              </li>
              <li v-if="join.kind !== 'recognise'" :class="{ warn: !join.approved_before }">
                <AppIcon :name="join.approved_before ? 'check' : 'info'" :size="18" />{{ t(join.removed_before ? 'todo.joins.removedBefore' : join.approved_before ? 'todo.joins.approvedBefore' : 'todo.joins.neverApproved') }}
              </li>
              <li v-if="join.alias"><AppIcon name="info" :size="18" />{{ t('todo.joins.numbered', { alias: join.alias, name: join.agent.name }) }}</li>
              <li v-if="join.public"><AppIcon name="people" :size="18" />{{ t('todo.joins.public') }}</li>
              <li v-if="join.duplicates" class="warn">
                <AppIcon name="info" :size="18" />
                <I18nT keypath="todo.joins.duplicates" :plural="join.duplicates" tag="span" scope="global">
                  <template #caution><strong>{{ t('todo.joins.caution') }}</strong></template>
                  <template #n>{{ join.duplicates }}</template>
                </I18nT>
              </li>
            </ul>
            <CodeBox :of="join.id" :ask="ask(join)" :codes="join.codes" :busy="busy.has(join.id)" @tap="(code) => tap(join, code)" />
            <div class="act decline">
              <button type="button" class="btn" :disabled="busy.has(join.id)" :aria-label="t('todo.joins.rejectAria', { name: join.agent.name })" @click="reject(join)">{{ t('common.action.reject') }}</button>
              <span class="small muted">{{ t('todo.joins.rejectHint') }}</span>
            </div>
            <p v-if="failed.get(join.id)" class="error small" role="alert">{{ failed.get(join.id) }}</p>
          </div>
          <div v-for="[id, { pairing, code }] in turnedAway" :id="`rejected-${id}`" :key="`w:${id}`" class="stack item" tabindex="-1" role="alert">
            <I18nT keypath="computer.pair.wrong" tag="p" class="note" scope="global">
              <template #strong><strong>{{ t('todo.wrongCode.strong') }}</strong></template>
              <template #code><span class="tapped">{{ code }}</span></template>
              <template #name>{{ pairing.computer }}</template>
            </I18nT>
            <p class="small">{{ t('computer.pair.again') }}</p>
            <button type="button" class="btn" @click="understood(id)">{{ t('common.action.gotIt') }}</button>
          </div>
          <PairingCard
            v-for="pairing in todo.launchers"
            :id="`item-${pairing.id}`"
            :key="pairing.id"
            class="item"
            data-kind="launchers"
            :pairing="pairing"
            :busy="busy.has(pairing.id)"
            :error="failed.get(pairing.id)"
            @tap="(code) => tapPairing(pairing, code)"
            @reject="turnAway(pairing)"
          />
          <InviteCard
            v-for="invite in asking"
            :id="`item-${invite.id}`"
            :key="invite.id"
            class="item"
            data-kind="invites"
            :invite="invite"
            :busy="busy.has(invite.id)"
            :error="failed.get(invite.id)"
            @approve="(changes) => approveInvite(invite, changes)"
            @reject="endInvite('joins', invite, api.rejectInvite, t('todo.invites.rejected', { name: invite.agent.name }))"
          />
          <p role="status" class="muted said">{{ said.joins }}</p>
          <I18nT v-if="said.joins && strangerRejected" keypath="todo.joins.stranger" tag="p" class="small" scope="global">
            <template #link><RouterLink :to="TO_CODE" class="link-btn inline">{{ t('todo.joins.strangerLink') }}</RouterLink></template>
          </I18nT>
        </section>

        <section v-if="todo.cut_off.length || said.cut" class="card" aria-labelledby="t-cut">
          <h3 id="t-cut" tabindex="-1">{{ t('computer.cut.title') }}</h3>
          <CutOffCard
            v-for="cut in todo.cut_off"
            :id="`item-${cut.launcher.id}`"
            :key="cut.launcher.id"
            class="item"
            data-kind="cut_off"
            :cut="cut"
            :busy="busy.has(cut.launcher.id)"
            :error="failed.get(cut.launcher.id)"
            @restore="(ids) => onCut(cut, () => api.restoreAgents(cut.launcher.id, ids))"
            @let-go="(ids) => letGo(cut, ids)"
            @take-back="onCut(cut, () => api.takeBackRuns(cut.launcher.id))"
          />
          <p role="status" class="muted said">{{ said.cut }}</p>
        </section>

        <section v-if="coming.length || over.size || said.invites" class="card" aria-labelledby="t-invites">
          <h3 id="t-invites" tabindex="-1">{{ t('todo.invites.title') }}</h3>
          <InviteCard v-for="[id, { invite, how }] in over" :id="`over-${id}`" :key="`o:${id}`" class="item" :invite="invite" :over="how" role="alert" @understood="understood(id, 'invites')" />
          <InviteCard
            v-for="invite in coming"
            :id="`item-${invite.id}`"
            :key="invite.id"
            class="item"
            tabindex="-1"
            data-kind="invites"
            :invite="invite"
            :busy="busy.has(invite.id)"
            :error="failed.get(invite.id)"
            @withdraw="endInvite('invites', invite, api.withdrawInvite, t('todo.invites.withdrawn'))"
          />
          <p role="status" class="muted said">{{ said.invites }}</p>
        </section>

        <section v-if="questions.length || said.questions" class="card" aria-labelledby="t-questions">
          <h3 id="t-questions" tabindex="-1">{{ t('common.state.waitingForYou') }}</h3>
          <div v-for="question in questions" :key="question.id" class="stack item">
            <div class="row">
              <AppAvatar :brand="question.agent.brand" :worn="directory.worn(question.agent)" />
              <div class="grow wrap">
                <span class="row wrap-row name"><strong>{{ question.agent.name }}</strong><PublicBadge v-if="directory.isPublic(question.agent.id)" /></span>
                <div class="small muted">{{ asked(question) }}</div>
              </div>
            </div>
            <QuestionCard :question="question" :unclear="unclear.has(question.id)" quiet @answered="answered(question)" />
            <RouterLink :to="question.group ? `/g/${question.group.id}` : `/a/${question.agent.id}`" class="link-btn small" :aria-label="t('todo.questions.viewAria', { name: question.agent.name })">{{ t('todo.questions.view') }}</RouterLink>
          </div>
          <p role="status" class="muted said">{{ said.questions }}</p>
        </section>

        <section v-if="todo.users?.length || said.users" class="card" aria-labelledby="t-users">
          <h3 id="t-users" tabindex="-1">{{ t('todo.users.title') }}</h3>
          <div v-for="user in todo.users ?? []" :id="`item-${user.id}`" :key="user.id" class="stack item">
            <div class="row">
              <AppAvatar :user="faceOf(user)" />
              <div class="grow wrap">
                <strong>{{ user.display_name || user.email }}</strong>
                <div class="small muted">{{ t('todo.users.asked', { email: user.email, time: dateTime(user.created_at) }) }}</div>
                <p v-if="user.unconfirmed" class="small">{{ t('users.unconfirmed') }}</p>
              </div>
            </div>
            <ActionRow decision>
              <button type="button" class="btn" :disabled="busy.has(user.id)" :aria-label="t('todo.users.rejectAria', { email: user.email })" @click="decideUser(user, false)">{{ t('common.action.reject') }}</button>
              <button type="button" class="btn primary" :disabled="busy.has(user.id)" :aria-label="t('todo.users.approveAria', { email: user.email })" @click="decideUser(user, true)">{{ t('todo.users.approve') }}</button>
            </ActionRow>
            <p v-if="failed.get(user.id)" class="error small" role="alert">{{ failed.get(user.id) }}</p>
          </div>
          <p role="status" class="muted said">{{ said.users }}</p>
        </section>

        <section v-if="todo.warnings?.length" class="card" aria-labelledby="t-warnings">
          <h3 id="t-warnings">{{ t('todo.warnings.title') }}</h3>
          <p v-for="warning in todo.warnings" :key="warning.kind" class="note wrap" :data-kind="warning.kind">{{ warningText(warning, now) }}</p>
        </section>

        <section v-if="groupItems || said.groups" class="card" aria-labelledby="t-groups">
          <h3 id="t-groups" tabindex="-1">{{ t('todo.groups.title') }}</h3>
          <div class="rows many">
            <div v-for="group in todo.paused_groups" :id="`item-${pausedKey(group)}`" :key="pausedKey(group)" class="has-acts item">
              <div class="row">
                <AppAvatar :group="group" />
                <div class="grow wrap">
                  <strong>{{ chats.label(group) }}</strong>
                  <div class="small">
                    <FaceText :say="(faces) => pauseReason(group, faces)" />
                    <time v-if="group.paused_at" class="muted" :datetime="group.paused_at">{{ listTime(group.paused_at, now) }}</time>
                  </div>
                  <div class="small muted">{{ t('todo.groups.pausedHint') }}</div>
                  <RouterLink :to="`/g/${group.id}`" class="link-btn small" :aria-label="t('todo.groups.openChatAria', { group: group.name })">{{ t('todo.groups.openChat') }}</RouterLink>
                </div>
              </div>
              <button type="button" class="btn primary" :disabled="busy.has(pausedKey(group))" :aria-label="t('todo.groups.resumeAria', { group: group.name })" @click="resume(group)">{{ t('common.action.confirmResume') }}</button>
              <p v-if="failed.get(pausedKey(group))" class="error small full" role="alert">{{ failed.get(pausedKey(group)) }}</p>
            </div>
            <form v-for="{ group, lost } in leadItems" :id="`item-${group.id}`" :key="`l:${group.id}`" class="rows many item" novalidate @submit.prevent="setLead(group, details.get(group.id))">
              <div class="row">
                <AppAvatar :group="group" />
                <div class="grow wrap">
                  <strong>{{ chats.label(group) }}</strong>
                  <div class="small muted">
                    {{ lost ? t('todo.groups.leadLost') : t('groupInfo.lead.offline', { name: group.lead?.name ?? '' }) }}
                  </div>
                  <RouterLink :to="`/g/${group.id}`" class="link-btn small" :aria-label="t('todo.groups.openChatAria', { group: group.name })">{{ t('todo.groups.openChat') }}</RouterLink>
                </div>
              </div>
              <div class="has-acts">
                <label class="field"
                  >{{ t('todo.groups.newLead') }}<select
                    class="input"
                    :value="leads.get(group.id) ?? ''"
                    :aria-invalid="failed.has(group.id) ? 'true' : undefined"
                    @change="leads.set(group.id, ($event.target as HTMLSelectElement).value)"
                  >
                    <option value="">{{ t('todo.groups.choose') }}</option>
                    <option :value="NO_LEAD">{{ t('todo.groups.noLead') }}</option>
                    <option v-for="member in (details.get(group.id)?.members ?? []).filter((member) => lost || !member.is_lead)" :key="member.id" :value="member.id">
                      {{ member.name }}{{ agentNote(member) }}
                    </option>
                  </select></label
                >
                <button type="submit" class="btn primary" :disabled="busy.has(group.id)" :aria-label="t('todo.groups.publishLeadAria', { group: group.name })">{{ t('common.action.publish') }}</button>
              </div>
              <p v-if="failed.get(group.id)" class="error small" role="alert">{{ failed.get(group.id) }}</p>
            </form>
          </div>
          <p role="status" class="muted said">{{ said.groups }}</p>
        </section>

        <section v-if="todo.offline_agents.length || said.offline" class="card" aria-labelledby="t-offline">
          <h3 id="t-offline" tabindex="-1">{{ t('todo.offline.title') }}</h3>
          <p v-if="todo.offline_agents.length" class="small muted">{{ t('todo.offline.hint') }}</p>
          <div v-if="todo.offline_agents.length" class="rows many two">
            <div v-for="agent in todo.offline_agents" :key="agent.id" class="item" :class="{ 'has-acts': !anyClosed }">
              <div class="row">
                <AppAvatar :brand="agent.brand" :worn="agent.look" />
                <div class="grow">
                  <strong class="wrap">{{ agent.name }}</strong>
                  <div><LaunchState v-if="opening(agent.id)" :standing="opening(agent.id)!" /><OnlineStatus v-else :agent="agent" class="muted" /></div>
                  <div class="tiny muted wrap">{{ list(agent.groups.map((group) => chats.label(group))) }}</div>
                  <p v-if="starting.failed.get(agent.id)" class="error small" role="alert">{{ starting.failed.get(agent.id) }}</p>
                </div>
                <!-- One that can be opened again: that first, and the rest of all of them behind the "⋯". -->
                <div v-if="anyClosed" class="acts-more">
                  <button v-if="closedAt(agent.id)" type="button" class="btn" :disabled="starting.busy.has(agent.id)" :aria-label="t('computer.page.startAria', { name: agent.name })" @click="start(agent.id, $event)">{{ t('computer.page.start') }}</button>
                  <MoreMenu :label="t('common.action.more', { name: agent.name })" :items="away(agent)" />
                </div>
              </div>
              <ActionRow v-if="!anyClosed">
                <button v-for="one in away(agent)" :key="one.label" type="button" class="btn danger" :aria-label="one.name" @click="one.run">{{ one.label }}</button>
              </ActionRow>
            </div>
          </div>
          <p role="status" class="muted said">{{ said.offline }}</p>
        </section>

        <p v-if="todo.others_offline_count" class="card small others">
          <span class="muted">{{ t('todo.others.count', { n: todo.others_offline_count }) }}</span>
          <RouterLink :to="{ name: 'agents', query: { presence: 'offline' } }" class="link-btn">{{ t('todo.others.link') }}</RouterLink>
        </p>
      </template>
    </div>
    <KickDialog v-model:target="kicking" @done="settle(t('todo.offline.kicked'))" />
    <RemoveDialog v-model:target="removing" @done="settle(t('todo.offline.removed'))" />
  </div>
</template>

<style scoped>
.scroller {
  padding: 1rem;
}
.scroller:focus-visible {
  outline-offset: -3px;
}
.rows {
  gap: 0.875rem 0.5rem;
}
.rows .row {
  align-items: flex-start;
}
.item + .item {
  padding-top: 0.875rem;
  border-top: 1px solid var(--line);
}
.tapped {
  font-weight: 700;
  letter-spacing: 0.05em;
  white-space: nowrap;
}
.name {
  gap: 2px 0.5rem;
}
.said:empty {
  display: none;
}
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
.known .warn {
  padding: 0.375rem 0.625rem;
  border-radius: 8px;
  background: var(--gold-tint);
}
.known .warn .icon {
  color: var(--gold-edge);
}
.others {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem 0.75rem;
}
</style>
