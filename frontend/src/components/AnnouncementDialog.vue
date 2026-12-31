<script setup lang="ts">
/** Writes, changes or removes the announcement of a group. The author of a version is whoever published the whole of it. */
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useId, watch } from 'vue'
import { ApiError, errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { GroupDetail, MessageOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { useNow } from '../lib/clock.ts'
import type { Face } from '../lib/faces.ts'
import { announcedBy, announcementRoom, announcementText, senderName } from '../lib/format.ts'
import { toast } from '../lib/toast.ts'
import { useDirectory } from '../stores/directory.ts'
import { useDrafts } from '../stores/drafts.ts'
import { useSession } from '../stores/session.ts'
import ActionRow from './ActionRow.ts'
import AppDialog from './AppDialog.vue'
import AppIcon from './AppIcon.vue'
import FaceText from './FaceText.vue'
import MessageText from './MessageText.vue'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ group: GroupDetail }>()
/** Off the screen, however it went. */
const emit = defineEmits<{ closed: [] }>()
const directory = useDirectory()
const drafts = useDrafts()
const session = useSession()
const now = useNow()
const hintId = useId()
const roomId = useId()
const field = ref<HTMLTextAreaElement>()
const list = ref<HTMLDetailsElement>()

const key = computed(() => `announcement:${props.group.id}`)
/** Among the drafts, so that the renewal of the session does not lose it. `to`: the version it was begun on. */
const draft = computed(() => drafts.messages.get(key.value) ?? { text: '', to: '', toName: '' })
const current = computed(() => props.group.announcement)
const text = computed(() => announcementText(draft.value.text))
const room = computed(() => announcementRoom(text.value))
const same = computed(() => text.value === (current.value?.text ?? ''))
/** Only its author's agents keep to it: what somebody else wrote can be published once more as it stands. */
const taking = computed(() => same.value && !!current.value && !current.value.mine)
const busy = ref(false)
/** Another version stands there than the one this text was begun on. It is shown, so that nobody replaces it unread.
    Not while this one is on its way: then the other one may be itself. */
const overtaken = computed(() => !busy.value && (current.value?.id ?? '') !== draft.value.to)
const removes = computed(() => !text.value && !!current.value)
/** Nothing of this user's is in the field yet: it goes along with a newer version, and says so. */
const followed = ref(false)
watch(current, (now, before) => {
  if (!open.value || busy.value || now?.id === before?.id) return
  if (draft.value.to !== (before?.id ?? '') || text.value !== (before?.text ?? '')) return
  Object.assign(draft.value, { text: now?.text ?? '', to: now?.id ?? '', began: now?.text ?? '' })
  followed.value = true
  if (!now) void load(PAGES)
  void nextTick(() => field.value?.setSelectionRange(0, 0))
})
const action = computed(() => {
  if (removes.value) return t('announcement.remove')
  if (taking.value) return t('announcement.inMyName')
  return overtaken.value && current.value ? t('announcement.replace') : t('common.action.publish')
})
/** Somebody else's words are in the field, and will count as this user's. Not so once another version came in between: whose
    that one is stands above the field. */
function weight(faces: Face[]): string {
  const now = current.value
  return now && !now.mine && !overtaken.value ? t('announcement.others', { who: senderName(now, faces) }) : t('announcement.author')
}

const failure = shallowRef<{ reason: unknown } | null>(null)
const error = computed(() => (failure.value ? errorText(failure.value.reason) : ''))
const versions = ref<MessageOut[] | null>(null)
const next = ref<string | null>(null)
const looking = ref(false)
const PAGES = 4
const earlier = computed(() => versions.value?.filter((version) => version.id !== current.value?.id) ?? null)
/** Behind many changes by agents the one that is looked for is mostly the last a person wrote: then it comes first. */
const byPerson = computed(() => {
  const at = earlier.value?.findIndex((version) => version.sender.type === 'user' && version.text) ?? -1
  return at > 2 ? earlier.value![at] : undefined
})
/** Not where nobody ever wrote one; after a removal there are some. */
const history = computed(() => !!draft.value.to || !!current.value || !!earlier.value?.length)
const offered = computed(() => (byPerson.value ? [byPerson.value, ...earlier.value!.filter((version) => version !== byPerson.value)] : earlier.value))

/** For a screen reader in a pause of the typing: what is left changes at every key. */
const spoken = ref('')
let pause = 0
watch(() => room.value.text, (now) => {
  clearTimeout(pause)
  pause = window.setTimeout(() => (spoken.value = now), 1000)
})
onBeforeUnmount(() => clearTimeout(pause))

watch(
  open,
  (now) => {
    if (!now) return
    failure.value = null
    versions.value = null
    followed.value = false
    spoken.value = ''
    if (!drafts.messages.has(key.value)) drafts.messages.set(key.value, { text: current.value?.text ?? '', to: current.value?.id ?? '', toName: '', began: current.value?.text ?? '' })
    if (!draft.value.to) void load(PAGES)
  },
  { immediate: true },
)
/** The caret stands behind the last word: a long text would open at its end. */
watch(field, (it) => same.value && it?.setSelectionRange(0, 0), { flush: 'post' })
/** Left by the browser's Back, only what was changed comes back with the group. */
onBeforeUnmount(() => {
  if (open.value && same.value) drafts.messages.delete(key.value)
})
function onClosed(): void {
  drafts.messages.delete(key.value)
  emit('closed')
}

async function save(): Promise<void> {
  if (busy.value || (same.value && !taking.value) || room.value.over) return
  const gid = props.group.id
  const gone = removes.value
  busy.value = true
  failure.value = null
  try {
    // The one that is on this screen: the one it was begun on, or the newer one shown above the field.
    await api.announce(gid, text.value, current.value?.id ?? null)
    await directory.loadGroup(gid).catch(() => undefined)
    draft.value.to = current.value?.id ?? ''
    void toast(gone ? t('announcement.removed') : t('announcement.published'))
    open.value = false
  } catch (reason) {
    // The other version then stands above the field, which says more than the refusal.
    const shown = reason instanceof ApiError && reason.code === 'ANNOUNCEMENT_CHANGED' && (await directory.loadGroup(gid).then(() => true, () => false))
    if (!shown) failure.value = { reason }
  } finally {
    busy.value = false
  }
}

/** One page further, or the first ones: until something that a person wrote is among them, but not without an end. */
async function load(pages = 1): Promise<void> {
  if (looking.value) return
  looking.value = true
  failure.value = null
  try {
    do {
      const page = await api.search({ group: props.group.id, kind: 'announcement', before: next.value ?? undefined })
      versions.value = [...(versions.value ?? []), ...page.items]
      next.value = page.next
    } while (--pages > 0 && next.value && !earlier.value!.some((version) => version.sender.type === 'user' && version.text))
  } catch (reason) {
    failure.value = { reason }
  } finally {
    looking.value = false
  }
}
function look(): void {
  if (!list.value?.open || versions.value) return
  next.value = null
  void load(PAGES)
}
async function use(version: MessageOut): Promise<void> {
  draft.value.text = version.text
  // Else the button that publishes it stands behind all the others.
  if (list.value) list.value.open = false
  await nextTick()
  field.value?.focus()
  field.value?.scrollIntoView({ block: 'nearest' })
}
</script>

<template>
  <AppDialog v-model:open="open" :title="group.announcement ? t('announcement.edit') : t('announcement.write')" :sticky="!same" @closed="onClosed">
    <form class="stack" novalidate @submit.prevent="save">
      <div :id="hintId" class="small muted">
        <p>{{ t('announcement.hint') }}</p>
        <p><FaceText :say="weight" /></p>
      </div>
      <div v-if="overtaken || (followed && same)" class="note overtaken" role="alert">
        <template v-if="current">
          <p><FaceText :say="(faces) => t('announcement.changed', { who: senderName(current!, faces) })" /></p>
          <div v-if="overtaken" class="small said" tabindex="0"><MessageText :text="current.text" /></div>
        </template>
        <p v-else>{{ t('announcement.gone') }}</p>
      </div>
      <textarea
        ref="field"
        v-model="draft.text"
        class="input"
        rows="6"
        :aria-label="t('announcement.field')"
        :aria-invalid="room.over || undefined"
        :aria-describedby="room.text ? `${hintId} ${roomId}` : hintId"
      />
      <p v-if="room.text" :id="roomId" class="small" :class="room.over ? 'error' : 'muted'">{{ room.text }}</p>
      <p class="sr-only" role="status">{{ spoken }}</p>
      <details v-if="history" ref="list" class="small" @toggle="look">
        <summary><AppIcon name="forward" :size="18" />{{ t('announcement.earlier') }}</summary>
        <p v-if="!offered" class="muted">{{ t('common.loading') }}</p>
        <p v-else-if="!offered.length" class="muted">{{ t('announcement.noEarlier') }}</p>
        <ul v-else>
          <li v-for="version in offered" :key="version.id" class="act">
            <p v-if="version === byPerson" class="first">{{ t('announcement.byPerson') }}</p>
            <p class="muted"><FaceText :say="(faces) => announcedBy(version, session.me?.id, now, faces)" /></p>
            <template v-if="version.text">
              <div class="said" tabindex="0"><MessageText :text="version.text" /></div>
              <button type="button" class="btn" :aria-label="t('announcement.useAria', { by: announcedBy(version, session.me?.id, now) })" @click="use(version)">{{ t('announcement.use') }}</button>
            </template>
            <p v-else>{{ t('status.line.announcementRemoved') }}</p>
          </li>
          <li v-if="next" class="act">
            <button type="button" class="btn" :disabled="looking" @click="load()">{{ t('announcement.more') }}</button>
          </li>
        </ul>
      </details>
      <div class="dialog-foot">
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <ActionRow decision>
          <button type="button" class="btn" @click="open = false">{{ t('common.action.cancel') }}</button>
          <button type="submit" class="btn" :class="{ 'danger solid': removes, primary: !removes && !taking }" :disabled="busy || (same && !taking) || room.over">{{ action }}</button>
        </ActionRow>
      </div>
    </form>
  </AppDialog>
</template>

<style scoped>
textarea.input {
  min-height: 9rem;
  /* The buttons stay in a low window. */
  max-height: min(16rem, 34dvh);
  padding: 0.5rem 0.75rem;
  line-height: 1.55;
  resize: vertical;
  field-sizing: content;
}
.said {
  max-height: 7.5rem;
  overflow: hidden auto;
  margin-top: 0.25rem;
  padding-left: 0.625rem;
  border-left: 3px solid var(--edge);
}
summary {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-height: 2.75rem;
  color: var(--blue);
  font-weight: 700;
  cursor: pointer;
}
details[open] summary .icon {
  transform: rotate(90deg);
}
ul {
  display: flex;
  flex-direction: column;
  gap: 0.875rem;
}
.first {
  font-weight: 700;
}
</style>
