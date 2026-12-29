<script setup lang="ts">
import decoder from '#heic-decoder'
import { computed, ref, watch } from 'vue'
import { errorText } from '../api/client.ts'
import LanguageSwitch from '../components/LanguageSwitch.vue'
import PaneHeader from '../components/PaneHeader.vue'
import { list, t } from '../i18n/index.ts'
import { notify } from '../lib/notify.ts'
import { useOffered, wayName } from '../lib/ways.ts'
import { useSession } from '../stores/session.ts'

const session = useSession()
const { google } = useOffered()
const name = ref('')
const busy = ref(false)
/** What happened to the last save, not its sentence: the page carries the language switch, and a sentence kept as a
    text would stay in the language it was made in. */
const outcome = ref<{ saved: true } | { missing: true } | { refused: unknown } | null>(null)
const error = computed(() => {
  const now = outcome.value
  if (!now || 'saved' in now) return ''
  return 'missing' in now ? t('profile.name.invalid') : errorText(now.refused)
})
const done = computed(() => (outcome.value && 'saved' in outcome.value ? t('common.saved') : ''))
watch(
  () => session.me?.display_name,
  (value) => (name.value = value ?? ''),
  { immediate: true },
)

/* Notices outside the page: a choice per device, on top of the browser's own permission. */
const noticeState = computed(() => {
  if (notify.permission.value === 'unsupported') return t('profile.notices.unsupported')
  if (notify.permission.value === 'denied') return t('profile.notices.denied')
  return notify.on.value ? t('profile.notices.on') : t('profile.notices.off')
})
const asking = ref(false)
async function toggleNotices(): Promise<void> {
  if (notify.on.value) return notify.turnOff()
  asking.value = true
  await notify.turnOn().catch(() => {})
  asking.value = false
}

async function save(): Promise<void> {
  const text = name.value.trim()
  outcome.value = text ? null : { missing: true }
  if (!text || busy.value) return
  busy.value = true
  try {
    await session.rename(text)
    outcome.value = { saved: true }
  } catch (reason) {
    outcome.value = { refused: reason }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <PaneHeader :title="t('common.page.profile')" :back="{ to: '/me', label: t('common.back.account') }" />
  <div class="pane-body paper pad">
    <div v-if="session.me" class="column">
      <form class="card" novalidate @submit.prevent="save">
        <label class="field"
          >{{ t('profile.name.label')
          }}<input
            v-model="name"
            class="input"
            type="text"
            maxlength="60"
            autocomplete="name"
            :aria-invalid="error ? 'true' : undefined"
            aria-describedby="name-error"
        /></label>
        <p id="name-error" class="error small" role="alert">{{ error }}</p>
        <div class="act">
          <button type="submit" class="btn primary" :disabled="busy">{{ t('common.action.save') }}</button>
          <p role="status" class="muted">{{ done }}</p>
        </div>
      </form>
      <section class="card" aria-labelledby="account-title">
        <h3 id="account-title">{{ t('common.label.account') }}</h3>
        <dl class="stack">
          <div>
            <dt class="tiny muted">{{ t('profile.account.email') }}</dt>
            <dd class="wrap">{{ session.me.email }}</dd>
            <dd class="small muted">{{ t('profile.account.emailNote') }}</dd>
          </div>
          <div v-if="google && session.me.ways.length">
            <dt class="tiny muted">{{ t('profile.account.ways') }}</dt>
            <dd>{{ list(session.me.ways.map(wayName)) }}</dd>
          </div>
          <div>
            <dt class="tiny muted">{{ t('profile.account.role') }}</dt>
            <dd>{{ session.me.is_admin ? t('common.label.admin') : t('profile.account.user') }}</dd>
          </div>
        </dl>
      </section>
      <LanguageSwitch class="card" />
      <section class="card" aria-labelledby="notice-title">
        <h3 id="notice-title">{{ t('profile.notices.heading') }}</h3>
        <p>{{ t('profile.notices.about') }}</p>
        <p class="small muted">{{ t('profile.notices.limits') }}</p>
        <p role="status" class="wrap">
          <strong>{{ noticeState }}</strong>
        </p>
        <button type="button" class="btn" :disabled="asking || notify.permission.value === 'unsupported' || notify.permission.value === 'denied'" @click="toggleNotices">
          {{ notify.on.value ? t('profile.notices.turnOff') : t('profile.notices.turnOn') }}
        </button>
      </section>
      <section class="card" aria-labelledby="licence-title">
        <h3 id="licence-title">{{ t('profile.licenses.heading') }}</h3>
        <ul>
          <li>
            <a href="/licenses/noto-sans.txt" target="_blank" class="link-btn">{{ t('profile.licenses.font') }}</a>
          </li>
          <li>
            <a href="/licenses/lobe-icons.txt" target="_blank" class="link-btn">{{ t('profile.licenses.icons') }}</a>
          </li>
          <li v-if="decoder">
            <a :href="decoder.notice" target="_blank" class="link-btn">{{ t('profile.licenses.heic') }}</a>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>

<style scoped>
.error:empty {
  display: none;
}
</style>
