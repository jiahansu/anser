<script setup lang="ts">
/** Where a signed-in but not active account stops. /api/events and a slow poll move it on when an admin decides. */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { errorText } from '../api/client.ts'
import ActionRow from '../components/ActionRow.ts'
import AppIcon from '../components/AppIcon.vue'
import { list, t } from '../i18n/index.ts'
import { announce } from '../lib/a11y.ts'
import { clock } from '../lib/format.ts'
import { useSession } from '../stores/session.ts'
import OperatorLogo from '../components/OperatorLogo.vue'
import LanguageSwitch from '../components/LanguageSwitch.vue'
import ProductLogo from '../components/ProductLogo.vue'

const POLL_MS = 60_000

const session = useSession()
type Waiting = 'pending' | 'rejected' | 'disabled'
/** What the last check or sign-out came to. Kept as facts and worded when shown: this page carries the language switch. */
const outcome = shallowRef<{ checked: string; status: Waiting } | { reason: unknown } | null>(null)
const busy = ref(false)
const heading = ref<HTMLElement>()

/** Anything that is not one of the two refusals waits. */
const waiting = computed<Waiting>(() => (session.me?.status === 'rejected' || session.me?.status === 'disabled' ? session.me.status : 'pending'))

const page = computed(() => {
  const email = session.me?.email ?? ''
  switch (waiting.value) {
    case 'rejected':
      return { icon: 'info' as const, title: t('account.rejected.title'), text: t('account.rejected.text', { email }), next: t('account.rejected.next') }
    case 'disabled':
      return { icon: 'pause' as const, title: t('account.disabled.title'), text: t('account.disabled.text', { email }), next: t('account.disabled.next') }
    case 'pending':
      return { icon: 'log' as const, title: t('account.pending.title'), text: t('account.pending.text', { email }), next: t('account.pending.next') }
  }
})

/** Nobody is told about a new account: the page has to say whom to ask. */
const admins = computed(() => (session.me?.status === 'pending' ? (session.me.admins ?? []) : []))

const failed = computed(() => !!outcome.value && 'reason' in outcome.value)
const result = computed(() => {
  const last = outcome.value
  if (!last) return ''
  if ('reason' in last) return errorText(last.reason)
  switch (last.status) {
    case 'rejected':
      return t('account.rejected.checked', { time: last.checked })
    case 'disabled':
      return t('account.disabled.checked', { time: last.checked })
    case 'pending':
      return t('account.pending.checked', { time: last.checked })
  }
})

async function check(): Promise<void> {
  busy.value = true
  outcome.value = null
  try {
    await session.load()
    outcome.value = { checked: clock(new Date().toISOString()), status: waiting.value }
  } catch (reason) {
    outcome.value = { reason }
  } finally {
    busy.value = false
  }
}
async function logout(): Promise<void> {
  await session.logout().catch((reason: unknown) => (outcome.value = { reason }))
}

/* An admin decided again while this page was open: the heading under the focus changed without a sound. */
watch(
  () => session.me?.status,
  async (status, before) => {
    if (!before || status === before || status === 'active') return
    announce(page.value.title)
    await nextTick()
    heading.value?.focus()
  },
)

let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  heading.value?.focus()
  timer = setInterval(() => document.visibilityState === 'visible' && void session.load().catch(() => {}), POLL_MS)
})
onBeforeUnmount(() => clearInterval(timer))
</script>

<template>
  <main class="pane-body paper door">
    <div class="card door-card">
      <OperatorLogo />
      <div class="product-name"><ProductLogo /></div>
      <span class="mark"><AppIcon :name="page.icon" :size="30" /></span>
      <h1 ref="heading" tabindex="-1">{{ page.title }}</h1>
      <p class="wrap">{{ page.text }}</p>
      <p v-if="session.me?.status === 'pending'" class="note wrap">
        {{ admins.length ? t('account.pending.tell', { admins: list(admins) }) : t('account.pending.tellAnyone') }}
      </p>
      <p>{{ page.next }}</p>
      <ActionRow decision>
        <button type="button" class="btn" @click="logout">{{ t('common.action.signOut') }}</button>
        <button type="button" class="btn primary" :disabled="busy" @click="check">{{ t('account.check') }}</button>
      </ActionRow>
      <p class="small" :class="failed ? 'error' : 'muted'" role="status">{{ result }}</p>
      <LanguageSwitch />
    </div>
  </main>
</template>

<style scoped>
.product-name {
  color: var(--navy);
  font-size: 1.125rem;
  font-weight: 700;
}
.mark {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 3.25rem;
  height: 3.25rem;
  border-radius: 50%;
  background: var(--gold-tint);
  color: var(--navy);
}
.small:empty {
  display: none;
}
</style>
