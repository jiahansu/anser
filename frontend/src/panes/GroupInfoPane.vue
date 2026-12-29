<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { MemberOut, Presence } from '../api/types.ts'
import ActionRow from '../components/ActionRow.ts'
import AddPublicDialog from '../components/AddPublicDialog.vue'
import AnnouncementDialog from '../components/AnnouncementDialog.vue'
import AppAvatar from '../components/AppAvatar.vue'
import AppIcon from '../components/AppIcon.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import CopyButton from '../components/CopyButton.vue'
import GroupIconDialog from '../components/GroupIconDialog.vue'
import GroupPeople from '../components/GroupPeople.vue'
import KickDialog, { type KickTarget } from '../components/KickDialog.vue'
import LeadBadge from '../components/LeadBadge.vue'
import NameInPlace from '../components/NameInPlace.vue'
import OnlineStatus from '../components/OnlineStatus.vue'
import OwnName from '../components/OwnName.vue'
import PaneHeader from '../components/PaneHeader.vue'
import PublicBadge from '../components/PublicBadge.vue'
import { brandLook } from '../lib/brand.ts'
import { byName, list, t } from '../i18n/index.ts'
import { agentNote, agentsOf, canBringIn, canKick, canTakeOut, isOwner, mayChange } from '../lib/format.ts'
import { toast } from '../lib/toast.ts'
import { useChats } from '../stores/chats.ts'
import { useDirectory } from '../stores/directory.ts'
import { useDrafts } from '../stores/drafts.ts'
import { forgetGroup } from '../stores/forget.ts'
import { useSession } from '../stores/session.ts'

const ORDER: Presence[] = ['listening', 'idle', 'offline']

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
const members = computed(() =>
  [...(group.value?.members ?? [])].sort(
    (a, b) => Number(b.is_lead) - Number(a.is_lead) || ORDER.indexOf(a.presence) - ORDER.indexOf(b.presence) || byName(a.name, b.name),
  ),
)

const inside = (id: string) => members.value.some((member) => member.id === id)
const goes = (member: MemberOut) => canTakeOut(member, group.value!, session.me)
const kickable = (member: MemberOut) => canKick(member, group.value!, session.me)
/** Somebody here can be kicked or taken out: a second column of actions. */
const anyOut = computed(() => members.value.some((member) => goes(member) || kickable(member)))
/** In a private group of somebody else: only with an agent of one's own to bring. */
const mayBring = computed(() => !!group.value && (may.value || (directory.agents ?? []).some((agent) => canBringIn(agent, group.value!, session.me?.id) && !inside(agent.id))))
watch(
  () => !!group.value && !group.value.deleted && !may.value,
  (now) => now && !directory.agents && void directory.loadAgents().catch(() => {}),
  { immediate: true },
)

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
/** Or with the last agent that this user can bring in. */
const brought = () => caught(() => membersHeading.value)
async function added(): Promise<void> {
  await reload()
  await brought()
}
async function takeOut(): Promise<void> {
  await api.removeMember(props.gid, out.value!.id)
  void toast(t('groupInfo.takeOut.done', { name: out.value!.name }))
  await reload()
}

const kicking = ref<KickTarget | null>(null)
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
watch([may, mine, mayBring], () => {
  if (!may.value) dressing.value = false
  if (!mine.value) deleting.value = false
  if (!mayBring.value) adding.value = false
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
      <div class="details rows" :class="{ both: anyOut }">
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
            {{ group.owner.name }}{{ mine ? t('common.youSuffix') : '' }}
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
          <div class="bring">
            <h3 ref="membersHeading" tabindex="-1">{{ t('common.agents', { n: members.length }) }}</h3>
            <!-- Above the members, however many they are. -->
            <ActionRow>
              <RouterLink :to="{ path: '/me/connect', query: { group: gid } }" class="btn">{{ t('agentList.connect') }}</RouterLink>
              <button v-if="mayBring" type="button" class="btn" @click="adding = true">{{ t('addPublic.title') }}</button>
            </ActionRow>
          </div>
          <ul class="pane-body members rows">
            <li v-for="member in members" :key="member.id" class="has-acts">
              <RouterLink :to="`/agents/${member.id}`" class="who" :title="t('groupInfo.member.history', { name: member.name })">
                <AppAvatar :brand="member.brand" :size="44" />
                <span class="grow">
                  <span class="name"><strong class="wrap">{{ member.name }}</strong><LeadBadge v-if="member.is_lead" /><PublicBadge v-if="member.public" /><OwnName :agent="member" class="wrap" /></span>
                  <span class="tiny muted wrap line">{{ about(member) }}</span>
                  <OnlineStatus :agent="member" class="muted" />
                </span>
              </RouterLink>
              <ActionRow>
                <button v-if="member.presence !== 'offline' || member.kind === 'standing'" type="button" class="btn icon-only" :aria-label="t('groupInfo.member.write', { name: member.name })" @click="write(member)">
                  <AppIcon name="chats" :size="20" />
                </button>
                <button v-if="goes(member)" type="button" class="btn" :aria-label="t('groupInfo.takeOut.aria', { name: member.name })" @click="removing = out = member">
                  {{ t('groupInfo.takeOut.action') }}
                </button>
                <button
                  v-else-if="kickable(member)"
                  type="button"
                  class="btn danger"
                  :aria-label="t('common.action.kickOne', { name: member.name })"
                  @click="kicking = { id: member.id, name: member.name, groups: [{ id: group.id, name: group.name }], online: member.presence !== 'offline' }"
                >
                  {{ t('common.action.kick') }}
                </button>
              </ActionRow>
            </li>
            <li v-if="!members.length" class="muted">{{ t('groupInfo.members.empty') }}</li>
          </ul>
        </template>
      </div>
      <div v-if="may" class="foot">
        <p v-if="pauseError" class="error small" role="alert">{{ pauseError }}</p>
        <div class="act">
          <!-- One button for both, so that the focus stays on it. -->
          <button type="button" class="btn" aria-describedby="pause-hint" :disabled="pausing" @click="setPaused(!group.paused)">
            {{ group.paused ? t('common.action.confirmResume') : t('groupInfo.pause.action') }}
          </button>
          <span id="pause-hint" class="tiny muted">{{ group.paused ? t('groupInfo.pause.hintPaused') : t('groupInfo.pause.hint') }}</span>
        </div>
        <div v-if="mine" class="act">
          <button type="button" class="btn danger" :disabled="members.length > 0" aria-describedby="delete-hint" @click="deleting = true">{{ t('groupInfo.delete.action') }}</button>
          <span id="delete-hint" class="tiny muted">{{ members.length ? t('groupInfo.delete.hintMembers') : t('groupInfo.delete.hint') }}</span>
        </div>
      </div>
      <AnnouncementDialog v-if="!group.deleted" v-model:open="announcing" :group="group" @closed="announced" />
      <GroupIconDialog v-model:open="dressing" :group="group" @saved="dressed" />
      <KickDialog v-model:target="kicking" @done="settle" />
      <AddPublicDialog v-model:open="adding" :group="group" @added="added" @closed="brought" />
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
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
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
/* A phone has room for the two beside each other: a column for the icons, square, and one for the labels. */
@container pane (width >= 22rem) {
  .details.both {
    --beside: minmax(0, 1fr) auto minmax(4rem, auto);
  }
  .both .members .actions {
    grid-column: 2 / -1;
    grid-template-columns: subgrid;
  }
  .members .actions > .icon-only {
    grid-column: 1;
    width: 2.75rem;
  }
  /* Alone in its row: in the column of the labels, as wide as they are. */
  .members .actions > .icon-only:only-child {
    grid-column: -2;
    width: auto;
  }
}
.members li {
  padding: 0.625rem 0;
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
