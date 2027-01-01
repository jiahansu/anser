<script setup lang="ts">
/** Once after an update: what every version brought since the last one this account has seen. A new account has seen
    everything. Not over the answer of a visit for a picture (`?picture=`, ProfilePage.vue): then at the next load. Nor over
    another dialog: once that is closed. */
import { onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api } from '../api/index.ts'
import { t } from '../i18n/index.ts'
import { dialogs } from '../lib/dialogs.ts'
import { isLater, since, VERSIONS, type Release } from '../lib/versions.ts'
import { useSession } from '../stores/session.ts'
import AppDialog from './AppDialog.vue'
import ReleaseNotes from './ReleaseNotes.vue'

const emit = defineEmits<{ closed: [] }>()
const route = useRoute()
const router = useRouter()
const session = useSession()
const [{ version: current }] = VERSIONS
const open = ref(false)
const due = ref(false)
const releases = shallowRef<Release[]>([])
const me = session.me!.id

/** The browser's own mark, by account: a backup from before loses the hub's. */
const MARK = `anser.news.${me}`
function marked(version?: string): string | null {
  try {
    if (version) localStorage.setItem(MARK, version)
    return localStorage.getItem(MARK)
  } catch {
    return null
  }
}
/** The later one of the two. */
function lastSeen(): string | null {
  const [hub, here] = [session.me?.news_seen ?? null, marked()]
  return hub && here ? (isLater(here, hub) ? here : hub) : (hub ?? here)
}

function see(version: string): void {
  marked(version)
  if (!session.me?.news_seen || isLater(version, session.me.news_seen)) void api.seeNews(version).catch(() => {})
}

let gone = false
onBeforeUnmount(() => (gone = true))
// Before that the address is not known.
void router.isReady().then(() => {
  if (gone || session.me?.id !== me) return
  const seen = lastSeen()
  if (!seen) return see(current)
  releases.value = since(seen)
  if (!releases.value.length) see(seen)
  else if (!route.query.picture) due.value = true
})
watch([due, dialogs], () => {
  if (!due.value || dialogs.value.length) return
  due.value = false
  // Read in another tab while it waited here.
  releases.value = since(lastSeen()!)
  open.value = !!releases.value.length
})
/** Closed in another tab. */
watch(
  () => session.me?.news_seen,
  (version) => version && open.value && !since(version).length && (open.value = false),
)
function onClosed(): void {
  see(current)
  emit('closed')
}
</script>

<template>
  <AppDialog v-model:open="open" firm :title="t('about.notes.heading')" @closed="onClosed"><ReleaseNotes :releases="releases" /></AppDialog>
</template>
