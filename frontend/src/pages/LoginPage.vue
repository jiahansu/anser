<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { errorText } from '../api/client.ts'
import { api, signInStart } from '../api/index.ts'
import type { AuthOptions } from '../api/types.ts'
import { t, tCode } from '../i18n/index.ts'
import { wayName, wayOf } from '../lib/ways.ts'
import { safeNext, useSession } from '../stores/session.ts'
import OperatorLogo from '../components/OperatorLogo.vue'
import LanguageSwitch from '../components/LanguageSwitch.vue'
import ProductLogo from '../components/ProductLogo.vue'

/** A sign-in comes back here with ?error=<code>&by=<way>&next=<path>: worded by `login.failure.<code>`.
    This one is no failure: the silent renewal found no live session there, and the user only has to click. */
const EXPIRED = 'LOGIN_REQUIRED'

const route = useRoute()
const router = useRouter()
const session = useSession()
const options = ref<AuthOptions | null>(null)
/** What went wrong is kept, not its text: this page carries the language switch, and its lines follow it. */
const loadFailure = shallowRef<{ reason: unknown } | null>(null)
const error = computed(() => (loadFailure.value ? errorText(loadFailure.value.reason) : ''))
const next = computed(() => safeNext(route.query.next))
const expired = computed(() => route.query.error === EXPIRED)
const failure = computed(() => {
  const code = String(route.query.error ?? '')
  // A code this page has no text for gets the general sentence.
  const ways = { way: wayName(wayOf(route.query.by)), first: wayName(wayOf(route.query.way)) }
  return code && !expired.value ? (tCode('login.failure', code, ways) ?? t('login.failure.other')) : ''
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
      <h1><ProductLogo /></h1>
      <p>{{ t('login.intro') }}</p>
      <p v-if="failure" class="note" role="alert">{{ failure }}</p>
      <p v-if="expired" class="note" role="status">{{ t('login.failure.LOGIN_REQUIRED') }}</p>

      <div v-if="options?.microsoft || options?.google" class="stack">
        <a v-if="options.microsoft" :href="signInStart('microsoft', next)" class="provider microsoft" @click="session.pressed('microsoft')">
          <svg viewBox="0 0 21 21" aria-hidden="true">
            <path fill="#f25022" d="M1 1h9v9H1z" />
            <path fill="#7fba00" d="M11 1h9v9h-9z" />
            <path fill="#00a4ef" d="M1 11h9v9H1z" />
            <path fill="#ffb900" d="M11 11h9v9h-9z" />
          </svg>
          {{ t('login.microsoft.action') }}
        </a>
        <a v-if="options.google" :href="signInStart('google', next)" class="provider google" @click="session.pressed('google')">
          <svg viewBox="0 0 48 48" aria-hidden="true">
            <path fill="#ea4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
            <path fill="#4285f4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
            <path fill="#fbbc05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
            <path fill="#34a853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
          </svg>
          {{ t('login.google.action') }}
        </a>
        <p class="small muted">{{ options.google ? t('login.hint') : t('login.microsoft.hint') }}</p>
      </div>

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

      <p v-if="options && !options.microsoft && !options.google && !options.dev" class="note">{{ t('login.notConfigured') }}</p>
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
/* Their own colours, as both ask for; one look for the two. */
.provider {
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
.provider:hover {
  background: var(--tint);
  color: var(--ink);
}
.provider svg {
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
