<script setup lang="ts">
import { computed, nextTick, reactive, ref, useTemplateRef, watch } from 'vue'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { UserOut, UserStatus } from '../api/types.ts'
import ActionRow from '../components/ActionRow.ts'
import AppAvatar from '../components/AppAvatar.vue'
import ApprovedDomains from '../components/ApprovedDomains.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import FailedNote from '../components/FailedNote.vue'
import MoreMenu from '../components/MoreMenu.vue'
import PaneHeader from '../components/PaneHeader.vue'
import { byName, list as inARow, t, type MessageKey } from '../i18n/index.ts'
import { announce } from '../lib/a11y.ts'
import { faceOf } from '../lib/faces.ts'
import { dateTime, ruleDomain } from '../lib/format.ts'
import { stay, useHeld, useKeptFocus } from '../lib/held.ts'
import { usePaged } from '../lib/paged.ts'
import { useRest } from '../lib/rest.ts'
import { useOffered, wayName } from '../lib/ways.ts'
import { useChats } from '../stores/chats.ts'
import { useLive } from '../stores/live.ts'
import { useSession } from '../stores/session.ts'

const STATUS: Record<UserStatus, MessageKey> = { pending: 'users.status.pending', active: 'users.status.active', rejected: 'users.status.rejected', disabled: 'common.state.disabled' }
const ORDER: UserStatus[] = ['pending', 'active', 'disabled', 'rejected']

const session = useSession()
const chats = useChats()
const live = useLive()
const { google, both } = useOffered()
const list = usePaged<UserOut>((before) => api.users(before))
const { items, next, loading, loaded, error } = list
const { held, hold } = useHeld()
const users = computed<UserOut[]>((before) => {
  const now = [...items.value].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || byName(a.email, b.email))
  return held.value && before ? stay(now, before) : now
})
const rows = ref<HTMLElement>()
useKeptFocus(rows)
// The to-do changes when somebody new signs in or another admin decides.
watch(() => chats.todo?.users?.map((user) => user.id).join(), () => void list.reload(), { immediate: true })
// It does not when an approved domain lets somebody in at once: nothing waits, yet the list has one more.
watch(() => live.accountHints, () => void list.reload())

const { resting, rest } = useRest()
// Sorted by state: where this account was stands another one, or this one's opposite button.
watch(() => users.value.map(({ id, status, is_admin }) => `${id} ${status} ${is_admin}`).join(), (_, before) => void (before && rest()))
const busy = reactive(new Set<string>())
const failed = reactive(new Map<string, string>())
async function act(user: UserOut, run: () => Promise<unknown>, done: string): Promise<void> {
  if (busy.has(user.id)) return
  busy.add(user.id)
  failed.delete(user.id)
  try {
    await run()
    announce(done)
  } catch (reason) {
    failed.set(user.id, errorText(reason))
  }
  await Promise.allSettled([list.reload(), chats.loadTodo(), user.id === session.me?.id ? session.load() : null])
  busy.delete(user.id)
  await nextTick()
  // The pressed button is gone with the old state.
  if (document.activeElement === document.body) document.getElementById(`user-${user.id}`)?.focus()
}
const DECIDED: Record<'approve' | 'reject' | 'enable', MessageKey> = { approve: 'users.approve.done', reject: 'users.reject.done', enable: 'users.enable.done' }
const decide = (user: UserOut, action: 'approve' | 'reject' | 'enable') => act(user, () => api.decideUser(user.id, action), t(DECIDED[action], { email: user.email }))
const setAdmin = (user: UserOut) =>
  act(user, () => api.setAdmin(user.id, !user.is_admin), t(user.is_admin ? 'users.admin.removed' : 'users.admin.made', { email: user.email }))

const disabling = ref<UserOut | null>(null)
const asking = computed({ get: () => !!disabling.value, set: (open: boolean) => void (open || (disabling.value = null)) })
async function disable(): Promise<void> {
  const user = disabling.value
  if (!user) return
  await api.decideUser(user.id, 'disable')
  announce(t('users.disable.done', { email: user.email }))
  await Promise.allSettled([list.reload(), chats.load(), chats.loadTodo()])
}

/** Prepared, and not used yet: the row goes. Both keep the words while the dialog closes. */
const withdrawing = ref<UserOut | null>(null)
const letIn = ref('')
const askingToWithdraw = ref(false)
const approved = useTemplateRef('approved')
function askToWithdraw(user: UserOut): void {
  withdrawing.value = user
  const domain = ruleDomain(user.email)
  letIn.value = (domain && approved.value?.domains?.find((item) => item.domain === domain)?.domain) || ''
  askingToWithdraw.value = true
}
const heading = ref<HTMLElement>()
/** The pressed button went with its row, by this withdrawal or by another admin's. */
const settle = () => nextTick(() => void (items.value.some((user) => user.id === withdrawing.value?.id) || heading.value?.focus()))
async function withdraw(): Promise<void> {
  const user = withdrawing.value!
  try {
    await api.withdrawUser(user.id)
  } catch (reason) {
    // Somebody has just come: what the list says of the account is old.
    void list.reload()
    throw reason
  }
  // What the form still says of an add is over, most of all when it was this address.
  added.value = ''
  announce(t('users.withdraw.done', { email: user.email }))
  await list.reload()
}

const active = (user: UserOut) => [
  { label: t(user.is_admin ? 'users.admin.remove' : 'users.admin.make'), name: t(user.is_admin ? 'users.admin.removeAria' : 'users.admin.makeAria', { email: user.email }), run: () => setAdmin(user) },
  { label: t('common.action.disable'), name: t('users.disable.aria', { email: user.email }), danger: true, run: () => (disabling.value = user) },
]
const more = (user: UserOut) => [
  ...(user.status === 'active' ? active(user) : []),
  ...(user.withdrawable ? [{ label: t('users.withdraw.action'), name: t('users.withdraw.aria', { email: user.email }), danger: true, run: () => askToWithdraw(user) }] : []),
]

const form = reactive({ email: '', name: '', admin: false })
const adding = ref(false)
const addError = ref('')
const added = ref('')
async function add(): Promise<void> {
  const email = form.email.trim()
  added.value = ''
  addError.value = /^\S+@\S+$/.test(email) ? '' : t('users.add.invalid')
  if (addError.value || adding.value) return
  adding.value = true
  try {
    await api.addUser({ email, is_admin: form.admin, ...(form.name.trim() ? { display_name: form.name.trim() } : {}) })
    added.value = t(google.value ? 'users.add.doneAny' : 'users.add.done', { email })
    Object.assign(form, { email: '', name: '', admin: false })
    await list.reload()
  } catch (reason) {
    addError.value = errorText(reason)
  } finally {
    adding.value = false
  }
}

/** A new domain let waiting accounts in: they are no longer to approve, here or in the to-do. */
const refresh = () => Promise.allSettled([list.reload(), chats.loadTodo()])
</script>

<template>
  <PaneHeader :title="t('common.page.users')" :subtitle="loaded ? t(next ? 'users.countOrMore' : 'users.count', { n: items.length }) : ''" :back="{ to: '/me', label: t('common.back.account') }" />
  <div class="pane-body paper pad" tabindex="0" role="region" :aria-label="t('users.content')">
    <div v-if="!session.me?.is_admin" class="column">
      <p class="card">{{ t('users.forbidden') }}</p>
    </div>
    <div v-else class="column broad">
      <section class="card" aria-labelledby="u-list">
        <h3 id="u-list" ref="heading" tabindex="-1">{{ t('common.label.accounts') }}</h3>
        <p v-if="both" class="small muted">{{ t('users.bothWays') }}</p>
        <FailedNote v-if="error" :text="error" @retry="list.reload()" />
        <p v-if="loading && !loaded" class="muted" role="status">{{ t('common.loading') }}</p>
        <ul ref="rows" class="rows many two" :class="{ resting }">
          <li v-for="user in users" :id="`user-${user.id}`" :key="user.id" :class="{ 'has-acts': user.status !== 'active' }" tabindex="-1">
            <div class="row">
              <AppAvatar :user="faceOf(user)" />
              <div class="grow wrap">
                <strong>{{ user.display_name || user.email }}{{ user.id === session.me.id ? t('common.youSuffix') : '' }}</strong>
                <div class="small muted">{{ user.email }}</div>
                <div class="tags">
                  <span class="tag" :class="{ gold: user.status === 'pending' }">{{ t(STATUS[user.status]) }}</span>
                  <span v-if="user.is_admin" class="tag">{{ t('common.label.admin') }}</span>
                  <span class="tiny muted">{{ user.last_login_at ? t('users.list.lastLogin', { time: dateTime(user.last_login_at) }) : t('users.list.neverLoggedIn') }}</span>
                  <span v-if="both && user.ways.length" class="tiny muted">{{ t('users.list.ways', { ways: inARow(user.ways.map(wayName)) }) }}</span>
                </div>
                <p v-if="user.unconfirmed && user.status !== 'active'" class="small">{{ t('users.unconfirmed') }}</p>
              </div>
              <MoreMenu v-if="more(user).length" :label="t('common.action.more', { name: user.email })" :disabled="busy.has(user.id)" :items="more(user)" @hold="hold(user.id, $event)" />
            </div>
            <ActionRow v-if="user.status !== 'active'" :decision="user.status === 'pending'">
              <button v-if="user.status === 'pending'" type="button" class="btn" :disabled="busy.has(user.id)" :aria-label="t('users.reject.aria', { email: user.email })" @click="decide(user, 'reject')">
                {{ t('common.action.reject') }}
              </button>
              <button v-if="user.status === 'pending' || user.status === 'rejected'" type="button" class="btn" :class="{ primary: user.status === 'pending' }" :disabled="busy.has(user.id)" :aria-label="t('users.approve.aria', { email: user.email })" @click="decide(user, 'approve')">
                {{ t('users.approve.action') }}
              </button>
              <button v-if="user.status === 'disabled'" type="button" class="btn" :disabled="busy.has(user.id)" :aria-label="t('users.enable.aria', { email: user.email })" @click="decide(user, 'enable')">
                {{ t('common.action.enable') }}
              </button>
            </ActionRow>
            <p v-if="failed.get(user.id)" class="error small full" role="alert">{{ failed.get(user.id) }}</p>
          </li>
        </ul>
        <button v-if="next" type="button" class="btn" :disabled="loading" @click="list.more()">{{ t('users.list.more') }}</button>
      </section>

      <form class="card" aria-labelledby="u-add" novalidate @submit.prevent="add">
        <h3 id="u-add">{{ t('users.add.heading') }}</h3>
        <p class="small muted">{{ google ? t('users.add.aboutAny') : t('users.add.about') }}</p>
        <div class="fields">
          <label class="field"
            >{{ t('common.label.email') }}<input v-model="form.email" class="input" type="email" autocomplete="off" :aria-invalid="addError ? 'true' : undefined" aria-describedby="add-error"
          /></label>
          <label class="field">{{ t('users.add.name') }}<input v-model="form.name" class="input" type="text" maxlength="80" autocomplete="off" /></label>
        </div>
        <label class="check"><input v-model="form.admin" type="checkbox" />{{ t('users.admin.make') }}</label>
        <p id="add-error" class="error small" role="alert">{{ addError }}</p>
        <div class="act">
          <button type="submit" class="btn primary" :disabled="adding">{{ t('users.add.action') }}</button>
          <p role="status" class="muted wrap">{{ added }}</p>
        </div>
      </form>

      <ApprovedDomains ref="approved" @added="refresh" />
    </div>
    <ConfirmDialog v-model:open="asking" :title="t('users.disable.title', { email: disabling?.email ?? '' })" :action="t('common.action.disable')" danger :run="disable">
      <p>{{ t('users.disable.signedOut') }}</p>
      <p>{{ t('users.disable.lost') }}</p>
    </ConfirmDialog>
    <ConfirmDialog v-model:open="askingToWithdraw" :title="t('users.withdraw.title', { email: withdrawing?.email ?? '' })" :action="t('users.withdraw.action')" danger :run="withdraw" @closed="settle">
      <p>{{ letIn ? t('users.withdraw.aboutApproved', { domain: letIn }) : t('users.withdraw.about') }}</p>
    </ConfirmDialog>
  </div>
</template>

<style scoped>
li {
  padding: 0.75rem 0;
}
li + li {
  border-top: 1px solid var(--line);
}
.tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem 0.5rem;
}
.fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(14rem, 100%), 1fr));
  gap: 0.625rem;
}
.error:empty {
  display: none;
}
</style>
