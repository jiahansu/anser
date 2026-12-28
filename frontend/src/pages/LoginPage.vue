<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { errorText } from '../api/client.ts'
import { api, microsoftStart } from '../api/index.ts'
import type { AuthOptions } from '../api/types.ts'
import { t, tCode } from '../i18n/index.ts'
import { safeNext, useSession } from '../stores/session.ts'
import OperatorLogo from '../components/OperatorLogo.vue'
import LanguageSwitch from '../components/LanguageSwitch.vue'
import ProductLogo from '../components/ProductLogo.vue'

/** The Microsoft sign-in comes back here with ?error=<code>&next=<path>: worded by `login.failure.<code>`.
    This one is no failure: the silent renewal found no live Microsoft session, and the user only has to click. */
const EXPIRED = 'LOGIN_REQUIRED'

const route = useRoute()
const router = useRouter()
const session = useSession()
const options = ref<AuthOptions | null>(null)
/** What went wrong is kept, not its text: this page carries the language switch, and its lines follow it. */
const loadFailure = shallowRef<{ reason: unknown } | null>(null)
const error = computed(() => (loadFailure.value ? errorText(loadFailure.value.reason) : ''))
const next = computed(() => safeNext(route.query.next))
const microsoft = computed(() => microsoftStart(next.value))
const expired = computed(() => route.query.error === EXPIRED)
const failure = computed(() => {
  const code = String(route.query.error ?? '')
  // A code this page has no text for gets the general sentence.
  return code && !expired.value ? (tCode('login.failure', code) ?? t('login.failure.other')) : ''
})

async function load(): Promise<void> {
  loadFailure.value = null
  options.value = await api.authOptions().catch((reason: unknown) => {
    loadFailure.value = { reason }
    return null
  })
}
onMounted(load)

const email = ref('')
const busy = ref(false)
const devFailure = shallowRef<'missing' | { reason: unknown } | null>(null)
const devError = computed(() => (devFailure.value === 'missing' ? t('login.dev.missing') : devFailure.value ? errorText(devFailure.value.reason) : ''))
async function devLogin(): Promise<void> {
  if (!email.value.trim()) {
    devFailure.value = 'missing'
    return
  }
  busy.value = true
  devFailure.value = null
  try {
    await api.devLogin(email.value.trim())
    await session.load()
    await router.replace(next.value)
  } catch (reason) {
    devFailure.value = { reason }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="pane-body paper door">
    <div class="card door-card">
      <OperatorLogo />
      <h1><ProductLogo>{{ t('login.name') }}</ProductLogo></h1>
      <p>{{ t('login.intro') }}</p>
      <p v-if="failure" class="note" role="alert">{{ failure }}</p>
      <p v-if="expired" class="note" role="status">{{ t('login.failure.LOGIN_REQUIRED') }}</p>

      <template v-if="options?.microsoft">
        <a :href="microsoft" class="microsoft">
          <svg viewBox="0 0 21 21" aria-hidden="true">
            <path fill="#f25022" d="M1 1h9v9H1z" />
            <path fill="#7fba00" d="M11 1h9v9h-9z" />
            <path fill="#00a4ef" d="M1 11h9v9H1z" />
            <path fill="#ffb900" d="M11 11h9v9h-9z" />
          </svg>
          {{ t('login.microsoft.action') }}
        </a>
        <p class="small muted">{{ t('login.microsoft.hint') }}</p>
      </template>

      <form v-if="options?.dev" class="stack dev" novalidate @submit.prevent="devLogin">
        <h2>{{ t('login.dev.title') }}</h2>
        <label class="field">
          {{ t('common.label.email') }}
          <input
            v-model="email"
            class="input"
            type="email"
            autocomplete="email"
            :aria-invalid="devError ? 'true' : undefined"
            aria-describedby="dev-error"
          />
        </label>
        <p id="dev-error" class="error small" role="alert">{{ devError }}</p>
        <button type="submit" class="btn" :disabled="busy">{{ t('login.dev.action') }}</button>
      </form>

      <p v-if="options && !options.microsoft && !options.dev" class="note">{{ t('login.notConfigured') }}</p>
      <p v-if="!options && !error" role="status" class="muted">{{ t('common.loading') }}</p>
      <template v-if="error">
        <p class="error" role="alert">{{ error }}</p>
        <button type="button" class="btn" @click="load">{{ t('common.action.retry') }}</button>
      </template>
      <LanguageSwitch />
    </div>
  </main>
</template>

<style scoped>
.microsoft {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.75rem;
  min-height: 2.75rem;
  box-sizing: border-box;
  padding: 0.25rem 1rem;
  border: 1px solid #8c8c8c;
  background: var(--white);
  color: #5e5e5e;
  font-weight: 700;
  text-decoration: none;
}
.microsoft:hover {
  background: var(--tint);
  color: var(--ink);
}
.microsoft svg {
  flex: none;
  width: 1.3125rem;
  height: 1.3125rem;
}
.dev {
  padding-top: 0.875rem;
  border-top: 1px solid var(--line);
}
.dev h2 {
  font-size: 1rem;
}
.error:empty {
  display: none;
}
</style>
