<script setup lang="ts">
import { computed, nextTick, onBeforeUpdate, onUpdated, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { MemberOut } from '../api/types.ts'
import AddAgentDialog from '../components/AddAgentDialog.vue'
import AnnouncementDialog from '../components/AnnouncementDialog.vue'
import AppAvatar from '../components/AppAvatar.vue'
import AppIcon from '../components/AppIcon.vue'
import ChatButton from '../components/ChatButton.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import CopyButton from '../components/CopyButton.vue'
import FaceText from '../components/FaceText.vue'
import GroupIconDialog from '../components/GroupIconDialog.vue'
import GroupPeople from '../components/GroupPeople.vue'
import IconButton from '../components/IconButton.vue'
import KickDialog, { type KickTarget } from '../components/KickDialog.vue'
import LeadBadge from '../components/LeadBadge.vue'
import MoreMenu from '../components/MoreMenu.vue'
import NameInPlace from '../components/NameInPlace.vue'
import OnlineStatus from '../components/OnlineStatus.vue'
import OwnName from '../components/OwnName.vue'
import PaneHeader from '../components/PaneHeader.vue'
import PublicBadge from '../components/PublicBadge.vue'
import { brandLook } from '../lib/brand.ts'
import { list, t } from '../i18n/index.ts'
import { faced } from '../lib/faces.ts'
import { agentNote, agentsOf, byPresence, canKick, canTakeOut, isOwner, mayChange } from '../lib/format.ts'
import { useHeld } from '../lib/held.ts'
import { toast } from '../lib/toast.ts'
import { useChats } from '../stores/chats.ts'
import { useDirectory } from '../stores/directory.ts'
import { useDrafts } from '../stores/drafts.ts'
import { forgetGroup } from '../stores/forget.ts'
import { useSession } from '../stores/session.ts'


const props = defineProps<{ gid: string }>()
const router = useRouter()
const directory = useDirectory()
const chats = useChats()
const drafts = useDrafts()
const session = useSession()
const group = computed(() => directory.groups.get(props.gid))
const failed = computed(() => directory.failures.has(`g:${props.gid}`) || directory.lost.has(props.gid))
const mine = computed(() => !!group.value && isOwner(group.value, session.me?.id))
/** Who may not, sees the facts without the buttons that change them. */
const may = computed(() => !!group.value && !group.value.deleted && mayChange(group.value, session.me?.id))
/** Who comes meanwhile stands last. */
const { held, hold } = useHeld()
const members = computed<MemberOut[]>((before) => {
  const now = [...(group.value?.members ?? [])].sort((a, b) => Number(b.is_lead) - Number(a.is_lead) || byPresence(a, b))
  if (!held.value || !before) return now
  const at = new Map(before.map(({ id }, n) => [id, n]))
  return now.sort((a, b) => (at.get(a.id) ?? at.size) - (at.get(b.id) ?? at.size))
})
/** The browser takes the focus from a row that is moved. */
const rows = ref<HTMLElement>()
let focused: HTMLElement | undefined
onBeforeUpdate(() => void (focused = rows.value?.contains(document.activeElement) ? (document.activeElement as HTMLElement) : undefined))
onUpdated(() => void (focused?.isConnected && document.activeElement === document.body && focused.focus({ preventScroll: true })))

const goes = (member: MemberOut) => canTakeOut(member, group.value!, session.me)
const kickable = (member: MemberOut) => canKick(member, group.value!, session.me)
/** In words: a bubble for the group would be taken for the private chat. */
const actions = (member: MemberOut) => [
  ...(member.presence !== 'offline' || member.kind === 'standing' ? [{ label: t('groupInfo.member.write'), name: t('groupInfo.member.writeAria', { name: member.name }), run: () => write(member) }] : []),
  ...(goes(member)
    ? [{ label: t('groupInfo.takeOut.action'), name: t('groupInfo.takeOut.aria', { name: member.name }), danger: true, run: () => (removing.value = out.value = member) }]
    : kickable(member)
      ? [{ label: t('common.action.kick'), name: t('common.action.kickOne', { name: member.name }), danger: true, run: () => kick(member) }]
      : []),
]

/** Under a member's name: its CLI, and whose it is. */
function about(member: MemberOut): string {
  const brand = brandLook(member.brand).label
  return t(member.owner.id === session.me?.id ? 'groupInfo.member.lineMine' : 'groupInfo.member.line', { brand, owner: member.owner.name })
}

const reload = () => Promise.allSettled([directory.loadGroup(props.gid), chats.load(), chats.loadTodo()])

const announcing = ref(false)
const dressing = ref(false)
async function dressed(picture: boolean): Promise<void> {
  void toast(t(picture ? 'groupIcon.picture.done' : 'groupIcon.done'))
  await reload()
}
const sameName = (name: string) => (chats.taken(name, props.gid) ? t('group.name.taken') : '')
async function rename(name: string): Promise<void> {
  await api.updateGroup(props.gid, { name })
  void toast(t('groupInfo.rename.done'))
  await reload()
}

/* Every change of the lead is announced to the whole group: choose first, then confirm. */
const leadChoice = ref('')
const leadBusy = ref(false)
const leadError = ref('')
const leadField = ref<HTMLElement>()
const leadChanged = computed(() => leadChoice.value !== (group.value?.lead?.id ?? ''))
watch(
  () => group.value?.lead?.id ?? '',
  (lead) => (leadChoice.value = lead),
  { immediate: true },
)
/** Refused because the right is gone: so is the button, and the line beside it. */
const outlives = (line: string) => void (line && group.value && !may.value && toast(line))
/** The pressed button went away with what it had to say. */
async function caught(next: () => HTMLElement | null | undefined): Promise<void> {
  await nextTick()
  if (document.activeElement === document.body) next()?.focus()
}
const heading = () => document.querySelector<HTMLElement>('.info .pane-head h2')
/** The button went away with the first announcement, or with the right to write one. */
const announced = () => caught(heading)
async function setLead(): Promise<void> {
  if (leadBusy.value || !leadChanged.value) return
  const choice = leadChoice.value
  leadBusy.value = true
  leadError.value = ''
  try {
    await api.updateGroup(props.gid, { lead_agent_id: choice || null })
    void toast(choice ? t('groupInfo.lead.set') : t('groupInfo.lead.cleared'))
  } catch (reason) {
    leadError.value = errorText(reason)
  } finally {
    await reload()
    leadBusy.value = false
    outlives(leadError.value)
    await caught(() => leadField.value ?? heading())
  }
}

const pauseError = ref('')
const pausing = ref(false)
async function setPaused(paused: boolean): Promise<void> {
  pausing.value = true
  pauseError.value = ''
  try {
    await directory.setPaused(props.gid, paused)
    void toast(paused ? t('groupInfo.pause.done') : t('group.resumed'))
  } catch (reason) {
    pauseError.value = errorText(reason)
    outlives(pauseError.value)
  }
  pausing.value = false
  if (!may.value) await caught(heading)
}

async function write(member: MemberOut): Promise<void> {
  const draft = drafts.message(`g:${props.gid}`)
  draft.to = member.id
  draft.toName = member.name
  await router.push(`/g/${props.gid}`)
  await nextTick()
  document.querySelector<HTMLElement>('.main .composer textarea')?.focus()
}

const adding = ref(false)
const removing = ref<MemberOut | null>(null)
/** Keeps the name while the dialog closes. */
const out = ref<MemberOut | null>(null)
const asking = computed({ get: () => !!removing.value, set: (open: boolean) => void (open || (removing.value = null)) })
const membersHeading = ref<HTMLElement>()
/** The pressed button went away with the member. */
const settle = () => nextTick(() => membersHeading.value?.focus())
async function takeOut(): Promise<void> {
  await api.removeMember(props.gid, out.value!.id)
  void toast(t('groupInfo.takeOut.done', { name: out.value!.name }))
  await reload()
}

const kicking = ref<KickTarget | null>(null)
function kick({ id, name, presence }: MemberOut): void {
  kicking.value = { id, name, groups: [{ id: props.gid, name: group.value!.name }], online: presence !== 'offline' }
}
const deleting = ref(false)
async function remove(): Promise<void> {
  await api.deleteGroup(props.gid)
  chats.last = ''
  void toast(t('groupInfo.delete.done'))
  await Promise.allSettled([chats.load(), chats.loadTodo()])
}
/** Once the dialog is gone, so that the focus can follow to the list. */
async function leave(): Promise<void> {
  const gone = props.gid
  await router.replace('/chats')
  directory.groups.delete(gone)
}
/** The right has ended, for this user or for this group: nothing that needs it is asked any further. Only an announcement
    that is being written stays: the hub refuses it, and the words are not lost. */
watch([may, mine, () => !group.value || group.value.deleted], ([, , gone]) => {
  if (!may.value) dressing.value = false
  if (!mine.value) deleting.value = false
  if (gone) adding.value = false
  if (!group.value) return
  const now = (one: { id: string } | null) => members.value.find((member) => member.id === one?.id)
  const [taken, kicked] = [now(removing.value), now(kicking.value)]
  if (taken && !goes(taken)) removing.value = null
  if (kicked && !kickable(kicked)) kicking.value = null
})

/** Oneself. The hub's hint may take the group away before the dialog has closed: it keeps what it says, and stands outside of
    all that needs the group. */
const quitting = ref(false)
const quit = ref({ gid: '', name: '', agents: [] as string[] })
function askQuit(): void {
  quit.value = { gid: props.gid, name: group.value!.name, agents: agentsOf(group.value!, session.me?.id) }
  quitting.value = true
}
async function goOut(): Promise<void> {
  await api.removePerson(quit.value.gid, session.me!.id)
  void toast(t('people.leave.done', { group: quit.value.name }))
}
async function wentOut(): Promise<void> {
  await router.replace('/chats')
  forgetGroup(quit.value.gid)
}
</script>

<template>
  <aside class="pane info" :aria-label="t('groupInfo.aria')">
    <PaneHeader :title="t('groupInfo.title')" :back="{ to: `/g/${gid}`, label: t('groupInfo.back') }" />
    <template v-if="group">
      <!-- One column of actions for the facts and the members. -->
      <div class="details rows slim">
        <div class="facts">
          <div class="row top">
            <div class="dressed">
              <AppAvatar :group="group" />
              <button v-if="may" type="button" class="dress" :aria-label="t('groupIcon.change')" :title="t('groupIcon.change')" @click="dressing = true"><AppIcon name="pencil" :size="20" /></button>
            </div>
            <NameInPlace
              v-if="may"
              :shown="group.name"
              :action="t('common.action.renameOne', { name: group.name })"
              :label="t('group.name.label')"
              :hint="t('groupInfo.rename.hint')"
              :missing="t('group.name.missing')"
              :initial="group.name"
              :warn="sameName"
              :run="rename"
            />
            <strong v-else class="grow wrap">{{ group.name }}</strong>
          </div>
          <div>
            <div class="tiny muted">{{ t('groupInfo.id.label') }}</div>
            <div class="value"><strong class="wrap id">{{ group.id }}</strong><CopyButton small :text="group.id" :what="t('groupInfo.id.what')" /></div>
          </div>
          <div v-if="group.deleted && group.owner">
            <div class="tiny muted">{{ t('people.owner') }}</div>
            <FaceText :say="(faces) => faced(group!.owner!.name, group!.owner, faces)" :size="20" />{{ mine ? t('common.youSuffix') : '' }}
            <span class="small muted wrap">{{ group.owner.email }}</span>
          </div>
          <!-- Once there is one, it stands above the conversation, with its own button. -->
          <button v-if="may && !group.announcement" type="button" class="line-btn" @click="announcing = true"><AppIcon name="megaphone" :size="20" />{{ t('announcement.write') }}</button>
          <form v-if="may" class="stack lead" novalidate @submit.prevent="setLead">
            <label class="field"
              >{{ t('groupInfo.lead.label') }}<select ref="leadField" v-model="leadChoice" class="input" :disabled="leadBusy">
                <option value="">{{ t('groupInfo.lead.none') }}</option>
                <option v-for="member in members" :key="member.id" :value="member.id">{{ member.name }}{{ agentNote(member) }}</option>
              </select></label
            >
            <!-- Only with something to publish. -->
            <button v-if="leadChanged" type="submit" class="btn primary" :disabled="leadBusy" :aria-label="t('groupInfo.lead.publishAria')">{{ t('common.action.publish') }}</button>
            <p v-if="group.lead_offline" class="small note">{{ t('groupInfo.lead.offline', { name: group.lead?.name }) }}</p>
            <p v-if="leadError" class="error small" role="alert">{{ leadError }}</p>
          </form>
          <div v-else-if="!group.deleted">
            <div class="tiny muted">{{ t('groupInfo.lead.label') }}</div>
            <strong class="wrap">{{ group.lead?.name ?? t('groupInfo.lead.nobody') }}</strong>
            <p v-if="group.lead_offline" class="small">{{ t('groupInfo.lead.away', { name: group.lead?.name }) }}</p>
          </div>
        </div>
        <GroupPeople v-if="!group.deleted" :group="group" :reload="reload" @leave="askQuit" />
        <p v-if="group.deleted" class="pane-body gone">{{ t('group.deleted') }}</p>
        <template v-else>
          <div class="bring beside told">
            <h3 ref="membersHeading" class="grow" tabindex="-1">{{ t('common.agents', { n: members.length }) }}</h3>
            <!-- Above the members, however many they are. -->
            <IconButton icon="joinAgent" :size="26" :label="t('addAgent.title')" @click="adding = true" />
            <IconButton :to="{ path: '/me/connect', query: { group: gid } }" icon="newAgent" :size="26" :label="t('agentList.connect')" />
          </div>
          <ul ref="rows" class="pane-body members rows">
            <li v-for="member in members" :key="member.id" class="row">
              <RouterLink :to="`/agents/${member.id}`" class="who grow" :title="t('groupInfo.member.history', { name: member.name })">
                <AppAvatar :brand="member.brand" :owner="member.owner" :size="44" />
                <span class="grow">
                  <span class="name"><strong class="wrap">{{ member.name }}</strong><LeadBadge v-if="member.is_lead" /><PublicBadge v-if="member.public" /><OwnName :agent="member" class="wrap" /></span>
                  <span class="tiny muted wrap line">{{ about(member) }}</span>
                  <OnlineStatus :agent="member" class="muted" />
                </span>
              </RouterLink>
              <MoreMenu v-if="actions(member).length" :label="t('common.action.more', { name: member.name })" :items="actions(member)" @hold="hold(member.id, $event)" />
              <ChatButton :agent="member" />
            </li>
            <li v-if="!members.length" class="muted">{{ t('groupInfo.members.empty') }}</li>
          </ul>
        </template>
      </div>
      <div v-if="may" class="foot">
        <p v-if="pauseError" class="error small" role="alert">{{ pauseError }}</p>
        <div class="beside told">
          <span id="pause-hint" class="tiny muted grow">{{ group.paused ? t('groupInfo.pause.hintPaused') : t('groupInfo.pause.hint') }}</span>
          <!-- One button for both, so that the focus stays on it. -->
          <IconButton aria-describedby="pause-hint" :icon="group.paused ? 'play' : 'pause'" :label="group.paused ? t('common.action.confirmResume') : t('groupInfo.pause.action')" :disabled="pausing" @click="setPaused(!group.paused)" />
        </div>
        <div v-if="mine" class="beside told">
          <span id="delete-hint" class="tiny muted grow">{{ members.length ? t('groupInfo.delete.hintMembers') : t('groupInfo.delete.hint') }}</span>
          <IconButton class="danger" :disabled="members.length > 0" aria-describedby="delete-hint" icon="trash" :label="t('groupInfo.delete.action')" @click="deleting = true" />
        </div>
      </div>
      <AnnouncementDialog v-if="!group.deleted" v-model:open="announcing" :group="group" @closed="announced" />
      <GroupIconDialog v-model:open="dressing" :group="group" @saved="dressed" />
      <KickDialog v-model:target="kicking" @done="settle" />
      <AddAgentDialog v-model:open="adding" :group="group" @added="reload" />
      <ConfirmDialog v-model:open="asking" :title="t('groupInfo.takeOut.title', { name: out?.name ?? '' })" :action="t('groupInfo.takeOut.action')" danger :run="takeOut" @done="settle">
        <p>{{ t('groupInfo.takeOut.body', { group: group.name }) }}</p>
      </ConfirmDialog>
      <ConfirmDialog v-model:open="deleting" :title="t('common.confirm.delete', { name: group.name })" :action="t('groupInfo.delete.action')" danger :run="remove" @done="leave">
        <p>{{ t('groupInfo.delete.effect') }}</p>
        <p>{{ t('groupInfo.delete.kept') }}</p>
      </ConfirmDialog>
    </template>
    <p v-else class="facts muted">{{ failed ? t('common.empty.data') : t('common.loading') }}</p>
    <ConfirmDialog v-model:open="quitting" :title="t('people.leave.title', { group: quit.name })" :action="t('people.leave.action')" danger :run="goOut" @done="wentOut">
      <p>{{ t('people.leave.body') }}</p>
      <p v-if="quit.agents.length">{{ t('people.agents', { agents: list(quit.agents) }) }}</p>
    </ConfirmDialog>
  </aside>
</template>

<style scoped>
/* The pane scrolls as one, under its title and the way back. */
.pane {
  scroll-padding-top: 4.25rem;
}
.pane-head {
  position: sticky;
  z-index: 2;
  top: 0;
}
.facts {
  display: flex;
  flex-direction: column;
  gap: 0.875rem;
  padding: 0.875rem 1rem;
  border-bottom: 1px solid var(--line);
}
.id {
  letter-spacing: 0.02em;
}
.gone {
  padding: 0.875rem 1rem;
}
.bring {
  padding: 0.875rem 1rem 0;
}
h3 {
  font-size: 1rem;
}
.details {
  flex: 1 0 auto;
  grid-template-rows: auto auto auto;
  /* The members: what is left, so that the buttons below stand at the end of a high window. */
  grid-auto-rows: 1fr;
}
.members {
  min-height: 0;
  overflow: visible;
  align-content: start;
  padding: 0.5rem 1rem;
}
.members li {
  padding: 0.625rem 0;
}
.members .row {
  column-gap: 0.5rem;
}
/* The words first: beside the name the "⋯", beside the state the button with its word. Each line is as long as its own button lets it. */
@container pane (width >= 15rem) {
  .members .row {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto auto;
    row-gap: 0;
  }
  .members .who {
    display: grid;
    grid-area: 1 / 1 / span 3 / -1;
    grid-template: subgrid / subgrid;
    gap: 0 0.5rem;
  }
  .members .who > :first-child {
    grid-area: 1 / 1 / span 3;
    margin-right: 0.25rem;
  }
  .members .who > .grow {
    display: grid;
    grid-area: 1 / 2 / span 3 / -1;
    grid-template: subgrid / subgrid;
  }
  .members .who > .grow > * {
    grid-column: 1 / -1;
  }
  .members .row:has(> .more) :is(.name, .line) {
    grid-column-end: -2;
  }
  .members .row:has(> .btn) .presence {
    grid-column-end: 2;
  }
  .members .presence {
    align-self: center;
    justify-self: start;
  }
  /* 2.75rem high in the middle of the first line, without making the row higher. */
  .members .row > .more {
    grid-area: 1 / 4 / span 2;
    align-self: start;
    margin-top: -0.65rem;
  }
  .members .row > .btn {
    grid-area: 3 / 3 / auto / -1;
    margin-block: -0.3125rem;
  }
}
/* Large text: the buttons under the agent, the one with words as wide as what is left. */
@container pane (width < 15rem) {
  .members .row > .who {
    order: 0;
  }
  .members .row > .btn {
    flex: 1;
  }
  .members .row > .more {
    order: 1;
    margin-left: auto;
  }
}
.who {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 0.75rem;
  border-radius: 8px;
  color: var(--ink);
  line-height: 1.45;
  text-decoration: none;
}
.who:hover strong {
  text-decoration: underline;
}
.name {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 0.5rem;
}
.line {
  display: block;
}
</style>
