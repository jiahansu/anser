<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { errorText } from '../api/client.ts'
import type { SignInWay } from '../api/types.ts'
import ActionRow from '../components/ActionRow.ts'
import AppAvatar from '../components/AppAvatar.vue'
import LanguageSwitch from '../components/LanguageSwitch.vue'
import PaneHeader from '../components/PaneHeader.vue'
import { list, t } from '../i18n/index.ts'
import { announce } from '../lib/a11y.ts'
import { faceOf } from '../lib/faces.ts'
import { notify } from '../lib/notify.ts'
import { useOffered, wayName, wayOf } from '../lib/ways.ts'
import { useDrafts } from '../stores/drafts.ts'
import { useSession } from '../stores/session.ts'

const session = useSession()
const drafts = useDrafts()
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
/** Half typed when the page left for a picture. */
name.value = drafts.messages.get('name')?.text ?? name.value
const forget = () => void drafts.messages.delete('name')
forget()
onBeforeUnmount(forget)

/* The picture: brought over by a visit to the provider, which ends here again with how it went. */
const route = useRoute()
const router = useRouter()
const ENDS = { refused: 'profile.picture.refused', none: 'profile.picture.none', other: 'profile.picture.other', failed: 'profile.picture.failed' } as const
/** `how`: of the last visit, or what a click on "show none" came to. */
const visit = ref<{ how: 'done' | 'gone' | keyof typeof ENDS; way: string } | { error: unknown } | null>(null)
const source = (way: SignInWay) => (way === 'google' ? wayName(way) : t('profile.picture.microsoft'))
const how = String(route.query.picture ?? '')
if (how === 'done' || how in ENDS) visit.value = { how: how as 'done' | keyof typeof ENDS, way: source(wayOf(route.query.by)) }
if (how) void router.replace({ path: route.path })
const pictureDone = computed(() => {
  const now = visit.value
  if (!now || 'error' in now) return ''
  return now.how === 'done' ? t('profile.picture.done') : now.how === 'gone' ? t('profile.picture.gone') : ''
})
const pictureError = computed(() => {
  const now = visit.value
  if (!now) return ''
  if ('error' in now) return errorText(now.error)
  return now.how in ENDS ? t(ENDS[now.how as keyof typeof ENDS], { way: now.way }) : ''
})
/** Not the one it is from: that one is looked at again by itself. */
const sources = computed(() => session.me?.picture_ways.filter((way) => way !== session.me!.picture_from) ?? [])
/** A page that is still here so long after it was sent away stays: asked about a file on its way, the person may choose that. */
const STAYS_MS = 10_000
/** Also while the page is leaving: a second visit would make the first worth nothing. */
const pressed = ref(false)
async function press(run: () => Promise<void>, stays = 0): Promise<void> {
  pressed.value = true
  visit.value = null
  try {
    await run()
    if (stays) await new Promise((done) => setTimeout(done, stays))
  } catch (error) {
    visit.value = { error }
  } finally {
    pressed.value = false
  }
}
const fetchPicture = (way: SignInWay) =>
  press(async () => {
    if (name.value !== session.me?.display_name) drafts.message('name').text = name.value
    await session.fetchPicture(way)
  }, STAYS_MS)
const pictureTitle = ref<HTMLElement>()
const dropPicture = () =>
  press(async () => {
    await session.dropPicture()
    visit.value = { how: 'gone', way: '' }
    // The button goes with the picture.
    pictureTitle.value?.focus()
    announce(pictureDone.value)
  })
onMounted(() => how && announce(pictureDone.value || pictureError.value))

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
      <!-- Also when no provider is offered any more: one that is there can be ended, and what became of it is still to be read. -->
      <section v-if="session.me.picture_ways.length || session.me.picture_from || pressed || pictureDone" class="card" aria-labelledby="picture-title">
        <h3 id="picture-title" ref="pictureTitle" tabindex="-1">{{ t('profile.picture.heading') }}</h3>
        <div class="row picture">
          <AppAvatar :user="faceOf(session.me)" :size="72" />
          <p class="small muted grow">{{ t('profile.picture.kept') }}</p>
        </div>
        <ActionRow>
          <button v-for="way in sources" :key="way" type="button" class="btn" :disabled="pressed" @click="fetchPicture(way)">{{ t('profile.picture.use', { way: source(way) }) }}</button>
          <button v-if="session.me.picture_from" type="button" class="btn" :disabled="pressed" @click="dropPicture">{{ t('profile.picture.drop') }}</button>
        </ActionRow>
        <p class="error small" role="alert">{{ pictureError }}</p>
        <p class="muted said">{{ pictureDone }}</p>
      </section>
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
    </div>
  </div>
</template>

<style scoped>
.error:empty,
.said:empty {
  display: none;
}
</style>
