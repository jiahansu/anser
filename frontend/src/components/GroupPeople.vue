<script setup lang="ts">
/** Who sees the group, and for its owner the ways to change that. What only the owner may do is not shown to anybody else.
    Leaving is asked by the pane: this part goes away with the group. */
import { computed, nextTick, ref, watch } from 'vue'
import { ApiError, errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { GroupDetail, InvitationOut, Stay, UserRef } from '../api/types.ts'
import { list, t } from '../i18n/index.ts'
import { faced } from '../lib/faces.ts'
import { agentsOf, isOwner } from '../lib/format.ts'
import { toast } from '../lib/toast.ts'
import { useChats } from '../stores/chats.ts'
import { useDirectory } from '../stores/directory.ts'
import { useSession } from '../stores/session.ts'
import { useThreads } from '../stores/threads.ts'
import AppAvatar from './AppAvatar.vue'
import ChatButton from './ChatButton.vue'
import ConfirmDialog from './ConfirmDialog.vue'
import FaceText from './FaceText.vue'
import FoldBox from './FoldBox.vue'
import IconButton from './IconButton.vue'
import InviteDialog from './InviteDialog.vue'
import MoreMenu from './MoreMenu.vue'

/** More fold away: the agents below are what one looks for more often. */
const SHOWN = 5

/** `reload`: of the group, awaited before a dialog closes, or the focus went back to a button that then goes away. */
const props = defineProps<{ group: GroupDetail; reload: () => Promise<unknown> }>()
const emit = defineEmits<{ leave: [] }>()
const directory = useDirectory()
const chats = useChats()
const threads = useThreads()
const session = useSession()
const mine = computed(() => isOwner(props.group, session.me?.id))
const stay = computed(() => props.group.people ?? [])
const guests = computed(() => props.group.members.filter((member) => props.group.guests?.includes(member.id)))
const waiting = computed(() => props.group.invited ?? [])
interface Row {
  key: string
  user?: UserRef
  /** Somebody to write to in private. */
  writable?: boolean
  invited?: InvitationOut
}
/** Of a public one the hub tells its owner alone who would stay; the others read whose it is. */
const rows = computed<Row[]>(() => {
  const { owner, owner_writable, public: open } = props.group
  const people = open && !stay.value.length ? (owner ? [{ ...owner, writable: owner_writable }] : []) : stay.value
  return [...people.map((user) => ({ key: user.id, user, writable: user.writable })), ...waiting.value.map((one) => ({ key: one.id, invited: one }))]
})
const parts = computed(() => (rows.value.length > SHOWN ? [rows.value.slice(0, SHOWN), rows.value.slice(SHOWN)] : [rows.value]))
const unfolded = ref(false)

const heading = ref<HTMLElement>()
/** The pressed button went away with the row or the right. */
const settle = () => nextTick(() => document.activeElement === document.body && heading.value?.focus())

const inviting = ref(false)
/** Kept while the dialogs close. */
const who = ref<UserRef | null>(null)
const theirs = computed(() => agentsOf(props.group, who.value?.id))
const removing = ref(false)
const giving = ref(false)
const opening = ref(false)
/** What the dialog asks must not turn around while it closes. */
const wasPublic = ref(false)
const error = ref('')
/** The group as it is now: it says what a dialog asks. */
async function read(): Promise<boolean> {
  error.value = ''
  try {
    await directory.loadGroup(props.group.id)
  } catch (reason) {
    error.value = errorText(reason)
    return false
  }
  return mine.value
}
async function ask(dialog: typeof removing, one: UserRef): Promise<void> {
  if (!(await read()) || !stay.value.some((user) => user.id === one.id)) return
  who.value = one
  wasPublic.value = props.group.public
  dialog.value = true
}
const actions = (user: UserRef) => [
  { label: t('people.give.action'), name: t('people.give.aria', { name: user.name }), run: () => ask(giving, user) },
  { label: t('people.remove.action'), name: t('people.remove.aria', { name: user.name }), danger: true, run: () => ask(removing, user) },
]

async function remove(): Promise<void> {
  const { id, name } = who.value!
  await api.removePerson(props.group.id, id)
  void toast(t('people.remove.done', { name }))
  await props.reload()
}
let handing = false
async function give(): Promise<void> {
  const { id, name } = who.value!
  handing = true
  try {
    await api.updateGroup(props.group.id, { owner_id: id })
    void toast(t('people.give.done', { name }))
    await props.reload()
  } finally {
    handing = false
  }
}
/** Somebody else is the owner now: none of this is asked any further. Handing over closes its own dialog. */
watch(mine, (now) => {
  if (now) return
  inviting.value = removing.value = opening.value = false
  if (!handing) giving.value = false
})
/** Both questions say something else then. */
watch(() => props.group.public, () => (removing.value = giving.value = false))
/** Whoever writes in a public one is on its list, and the hub tells of the message alone. */
const newcomer = computed(() => {
  if (!mine.value || !props.group.public) return undefined
  const newest = chats.chats?.groups.find((one) => one.id === props.group.id)?.last_message
  const written = [...(threads.threads.get(`g:${props.group.id}`)?.items ?? []), ...(newest ? [newest] : [])]
  return written.findLast(({ sender }) => sender.type === 'user' && !stay.value.some((user) => user.id === sender.id))?.id
})
watch(newcomer, (id) => void (id && directory.loadGroup(props.group.id).catch(() => undefined)))
/** As they stood there to be read: whoever comes into the open dialog may go unseen. */
let named: Stay = { people: [], guests: {}, invited: [] }
const staying = (): Stay => ({
  people: stay.value.map(({ id }) => id),
  guests: Object.fromEntries(guests.value.map(({ id, owner }) => [id, owner.id])),
  invited: waiting.value.map(({ id }) => id),
})
/** Who goes off the open list and comes back is new again. */
watch([stay, guests, waiting], () => {
  const now = staying()
  named = {
    people: named.people.filter((id) => now.people.includes(id)),
    guests: Object.fromEntries(Object.entries(named.guests).filter(([id, user]) => now.guests[id] === user)),
    invited: named.invited.filter((id) => now.invited.includes(id)),
  }
})
let asking = false
async function askPublic(): Promise<void> {
  // Pressed twice: the later answer must not count as read.
  if (asking || opening.value) return
  const before = props.group.public
  asking = true
  // Whoever wrote here stays, and that may be more people than when the group was read.
  const known = !before || (await read())
  asking = false
  if (!known || !mine.value || props.group.public !== before) return
  wasPublic.value = before
  named = staying()
  opening.value = true
}
async function setPublic(): Promise<void> {
  try {
    await api.updateGroup(props.group.id, wasPublic.value ? { public: false, stay: named } : { public: true })
  } catch (reason) {
    if (reason instanceof ApiError && reason.code === 'MORE_WOULD_STAY') {
      await directory.loadGroup(props.group.id).catch(() => undefined)
      named = staying()
    }
    throw reason
  }
  void toast(t(wasPublic.value ? 'people.private.done' : 'people.public.done'))
  await props.reload()
}
async function uninvite(one: InvitationOut): Promise<void> {
  error.value = ''
  try {
    await api.withdrawInvitation(props.group.id, one.id)
    void toast(t('people.uninvite.done', { email: one.email }))
  } catch (reason) {
    error.value = errorText(reason)
  }
  void props.reload()
  heading.value?.focus()
}
</script>

<template>
  <section class="people" :aria-label="t('people.aria')">
    <div class="beside told">
      <h3 ref="heading" class="grow" tabindex="-1">{{ group.public ? t('people.everybody') : t('people.count', { n: stay.length }) }}</h3>
      <IconButton v-if="mine && !group.public" icon="newPerson" :size="24" :label="t('common.action.inviteColleague')" @click="inviting = true" />
    </div>
    <p v-if="group.public && stay.length > 1" class="small muted">{{ t('people.inside', { n: stay.length }) }}</p>
    <component :is="k ? FoldBox : 'div'" v-for="(part, k) in parts" :key="k" v-bind="k ? { label: t('people.others', { n: part.length }), open: unfolded, 'onUpdate:open': (now: boolean) => (unfolded = now) } : {}">
      <ul>
        <li v-for="row in part" :key="row.key" class="row">
          <AppAvatar :user="row.user ?? row.invited!.email" :size="44" />
          <div v-if="row.user" class="grow wrap">
            <span class="name"><strong>{{ row.user.name }}{{ row.user.id === session.me?.id ? t('common.youSuffix') : '' }}</strong><span v-if="isOwner(group, row.user.id)" class="tag">{{ t('people.owner') }}</span></span>
            <div class="small muted clip mail" :title="row.user.email">{{ row.user.email }}</div>
          </div>
          <div v-else class="grow wrap">
            <!-- A long one breaks before its "@". -->
            <strong><template v-for="(half, i) in row.invited!.email.split(/(?=@)/)" :key="i"><wbr v-if="i" />{{ half }}</template></strong>
            <div class="small muted">{{ t('common.state.notUsing') }}</div>
          </div>
          <div v-if="row.user && (row.writable || (mine && !isOwner(group, row.user.id)))" class="does">
            <ChatButton v-if="row.writable" :person="row.user" />
            <MoreMenu v-if="mine && !isOwner(group, row.user.id)" :label="t('common.action.more', { name: row.user.name })" :items="actions(row.user)" />
          </div>
          <MoreMenu
            v-else-if="mine && row.invited"
            :label="t('common.action.more', { name: row.invited.email })"
            :items="[{ label: t('people.uninvite.action'), name: t('people.uninvite.aria', { email: row.invited.email }), danger: true, run: () => uninvite(row.invited!) }]"
          />
        </li>
      </ul>
    </component>
    <p v-if="error" class="error small" role="alert">{{ error }}</p>
    <div v-if="mine">
      <!-- Ticked by the hub's answer, not by the click: it is asked first. -->
      <label class="check"><input type="checkbox" :checked="group.public" aria-describedby="public-about" @click.prevent="askPublic" />{{ t('people.public.label') }}</label>
      <p v-if="!group.public" id="public-about" class="small muted about">{{ t('people.public.about') }}</p>
    </div>
    <button v-else-if="!group.public" type="button" class="btn" @click="emit('leave')">{{ t('people.leave.action') }}</button>

    <InviteDialog v-model:open="inviting" :group="group" @invited="reload" />
    <ConfirmDialog v-model:open="removing" :title="t('people.remove.title', { name: who?.name ?? '', group: group.name })" :action="t('people.remove.action')" danger :run="remove" @closed="settle">
      <p>{{ t(wasPublic ? 'people.remove.bodyPublic' : 'people.remove.body', { name: who?.name ?? '' }) }}</p>
      <p v-if="theirs.length && !wasPublic">{{ t('people.agents', { agents: list(theirs) }) }}</p>
    </ConfirmDialog>
    <ConfirmDialog v-model:open="giving" :title="t('people.give.title', { name: who?.name ?? '' })" :action="t('people.give.action')" :run="give" @closed="settle">
      <p>{{ t(wasPublic ? 'people.give.bodyPublic' : 'people.give.body', { name: who?.name ?? '' }) }}</p>
    </ConfirmDialog>
    <ConfirmDialog v-model:open="opening" :title="t(wasPublic ? 'people.private.title' : 'people.public.title', { group: group.name })" :action="t(wasPublic ? 'people.private.action' : 'people.public.action')" :run="setPublic" @closed="settle">
      <template v-if="wasPublic">
        <p>{{ t('people.private.body', { n: stay.length }) }}</p>
        <ul class="stay" tabindex="0">
          <li v-for="one in stay" :key="one.id" class="wrap"><strong><FaceText :say="(faces) => faced(one.name, one, faces)" :size="20" />{{ one.id === session.me?.id ? t('common.youSuffix') : '' }}</strong> <span class="small muted">{{ one.email }}</span></li>
        </ul>
        <template v-if="waiting.length">
          <p>{{ t('people.private.invited') }}</p>
          <ul class="stay" tabindex="0">
            <li v-for="one in waiting" :key="one.id" class="wrap"><strong>{{ one.email }}</strong></li>
          </ul>
        </template>
        <template v-if="guests.length">
          <p>{{ t('people.private.guests') }}</p>
          <ul class="stay" tabindex="0">
            <li v-for="one in guests" :key="one.id" class="wrap"><strong><FaceText :say="(faces) => t('people.private.guest', { agent: one.name, name: faced(one.owner.name, one.owner, faces) })" :size="20" /></strong> <span class="small muted">{{ one.owner.email }}</span></li>
          </ul>
        </template>
        <p>{{ t('people.private.rest') }}</p>
      </template>
      <p v-else>{{ t('people.public.body') }}</p>
    </ConfirmDialog>
  </section>
</template>

<style scoped>
.people {
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
  padding: 0.875rem 1rem;
  border-bottom: 1px solid var(--line);
}
h3 {
  font-size: 1rem;
}
.row {
  min-height: 3.25rem;
  padding: 0.25rem 0;
}
/* Large text: no picture stands here that the "⋯" could go beside, above the name. */
.people .row {
  flex-wrap: nowrap;
}
.people .row > .grow {
  order: 0;
  flex-basis: 0;
}
/* Where the longest word of a name has no room beside them, they stand below it, over the whole width. */
.people .row:has(> .does) {
  flex-wrap: wrap;
  column-gap: 0.5rem;
}
.people .row:has(> .does) > .grow {
  flex: 9999 1 min-content;
  overflow-wrap: break-word;
}
.does {
  flex: none;
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.does:has(> .btn) {
  flex: 1 0 auto;
}
.does > .btn {
  flex: 1;
}
/* An address is cut, it makes nothing wider. */
.mail {
  width: 0;
  min-width: 100%;
}
.people .row > .avatar {
  margin-right: 0.25rem;
}
/* All names begin at one line. */
.people .row:has(> .does) > .avatar {
  margin-right: 0.5rem;
}
.name {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 0.5rem;
}
/* Under the words of the box, not under the box. */
.about {
  padding-left: 2rem;
}
.stay {
  max-height: 30vh;
  overflow-y: auto;
}
</style>
