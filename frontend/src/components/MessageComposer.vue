<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { GroupDetail, MessageOut } from '../api/types.ts'
import { list, t } from '../i18n/index.ts'
import { announce } from '../lib/a11y.ts'
import { useFileDrop, type Dropped } from '../lib/drop.ts'
import { agentNote, fileSize, lengthNote } from '../lib/format.ts'
import { toast } from '../lib/toast.ts'
import { useDrafts } from '../stores/drafts.ts'
import { useOutbox, type Refused } from '../stores/outbox.ts'
import { useThreads, type ThreadKey } from '../stores/threads.ts'
import AppIcon from './AppIcon.vue'
import AttachmentTray from './AttachmentTray.vue'

const props = defineProps<{
  threadKey: ThreadKey
  /** One of the two: a group, or the agent of a private chat. */
  group?: GroupDetail
  agent?: { id: string; name: string }
  /** Something to know before writing here. */
  note?: string
}>()
const hintId = useId()
const textId = useId()
const threads = useThreads()
const drafts = useDrafts()
const outbox = useOutbox()
const draft = computed(() => drafts.message(props.threadKey))
const parcel = computed(() => outbox.parcel(props.threadKey))
const form = ref<HTMLFormElement>()
const box = ref<HTMLTextAreaElement>()
const picker = ref<HTMLInputElement>()
/** A text without files. */
const posting = ref(false)
const sending = computed(() => posting.value || !!parcel.value.phase)
const error = ref('')

/** The lead first: whoever writes for the group most often means it. */
const members = computed(() => [...(props.group?.members ?? [])].sort((a, b) => Number(b.is_lead) - Number(a.is_lead)))
const chosen = computed(() => members.value.find((member) => member.id === draft.value.to))
const everyone = computed(() => !props.agent && draft.value.to === 'all')
/** The chosen agent left: never fall back to "everyone", the text was meant for one. */
const gone = computed(() => !props.agent && !everyone.value && !chosen.value)
const target = computed(() => props.agent?.name ?? chosen.value?.name ?? draft.value.toName)
const single = computed(() => !props.agent && !everyone.value)
const placeholder = computed(() => (props.agent ? t('composer.placeholder.direct', { name: target.value }) : everyone.value ? t('composer.placeholder.all') : t('messages.onlyTo', { name: target.value })))
const length = computed(() => lengthNote(draft.value.text))
/** What ended the last upload stays with its files, also while another chat is open. */
const problem = computed(() => {
  const { failed } = parcel.value
  if (!failed) return error.value
  return failed.name ? t('common.labelled', { label: failed.name, value: errorText(failed.reason) }) : errorText(failed.reason)
})

function setTarget(event: Event): void {
  const id = (event.target as HTMLSelectElement).value
  draft.value.to = id
  draft.value.toName = members.value.find((member) => member.id === id)?.name ?? ''
}

function grow(): void {
  const area = box.value
  if (!area) return
  area.style.height = 'auto'
  area.style.height = `${area.scrollHeight + 2}px`
}
watch(() => draft.value.text, () => nextTick(grow))
onMounted(grow)

function onKey(event: KeyboardEvent): void {
  // Enter that confirms an input-method candidate must not send. On touch screens Enter is the only way to a new line.
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
  if (onTouch()) return
  event.preventDefault()
  void send()
}

const onTouch = () => matchMedia('(pointer: coarse)').matches

/** A few names; of a hundred nobody reads the rest. */
const named = (names: string[]) => list(names.length > 3 ? [...names.slice(0, 3), '…'] : names)
function refusal({ why, names }: Refused): string {
  if (why === 'many') return t('composer.files.refused.many', { n: outbox.limits?.files_per_message ?? 0, names: named(names) })
  if (why === 'large') return t('composer.files.refused.large', { size: fileSize((outbox.limits?.file_max_mb ?? 0) * 1024 * 1024), names: named(names) })
  return t(why === 'empty' ? 'composer.files.refused.empty' : 'composer.files.refused.folder', { names: named(names) })
}

async function attach({ files, folders }: Dropped): Promise<void> {
  if (sending.value) return
  error.value = ''
  const added = await outbox.attach(props.threadKey, files, folders)
  if (!added) return
  delete draft.value.lost
  announce(t('composer.files.attached', { n: added }))
  // On to the words that go with them. A phone would raise its keyboard over what was just chosen.
  if (!onTouch()) box.value?.focus()
}
function onPicked(): void {
  const files = [...(picker.value?.files ?? [])]
  // The same file again must be a change, too.
  picker.value!.value = ''
  void attach({ files, folders: [] })
}
function pick(): void {
  void outbox.learn()
  picker.value?.click()
}
function onPaste(event: ClipboardEvent): void {
  const data = event.clipboardData
  const files = [...(data?.files ?? [])]
  // Copied from a spreadsheet or a text program, with a picture of it on the side: the text is meant.
  if (!files.length || (data!.getData('text/html') && data!.getData('text/plain').trim())) return
  event.preventDefault()
  void attach({ files, folders: [] })
}
/** The whole conversation takes them, not this narrow strip alone. */
const pane = () => form.value?.closest('.pane')
const dragged = useFileDrop(pane, () => !sending.value, (what) => void attach(what))
watch(dragged, (is) => is && void outbox.learn())

let left = false
onBeforeUnmount(() => (left = true))

/** What was sent. Null: stopped by hand. */
async function post(text: string): Promise<MessageOut[] | null> {
  const { agent, group } = props
  const to = everyone.value ? undefined : draft.value.to
  if (parcel.value.items.length)
    return outbox.send(props.threadKey, (ids) => (agent ? api.sendFilesDirect(agent.id, ids, text) : api.sendFilesToGroup(group!.id, ids, text, to)))
  posting.value = true
  return [agent ? await api.sendDirect(agent.id, text) : await api.sendToGroup(group!.id, text, to)]
}

let waiting = false
/** Until files chosen a moment ago are in the box. False: not to be sent now, one was refused or another chat is open. */
async function settled(): Promise<boolean> {
  const { threadKey: key, agent, group } = props
  const coming = outbox.coming(key)
  if (!coming) return true
  waiting = true
  await coming.finally(() => (waiting = false))
  if (left || props.threadKey !== key) {
    // It waits there, and this screen does not show it.
    void toast(t('composer.files.failed', { name: agent?.name ?? group?.name }))
    return false
  }
  return !parcel.value.refused.length
}

async function send(): Promise<void> {
  if (waiting || !(await settled())) return
  const text = draft.value.text.trim()
  const files = !!parcel.value.items.length
  if ((!text && !files) || sending.value || gone.value || length.value.over) return
  error.value = ''
  // All of it as it is now: with files this takes a while, and another chat may be open at its end.
  const { threadKey, group, agent } = props
  const mine = draft.value
  const all = everyone.value
  const name = target.value
  const typing = document.activeElement === box.value
  if (files) announce(t('composer.files.sending'))
  try {
    const sent = await post(text)
    if (!sent) return announce(t('composer.files.stopped'))
    mine.text = ''
    delete mine.lost
    for (const message of sent) threads.add(threadKey, message)
    announce(all ? t('composer.sent.all') : t('composer.sent.one', { name }))
  } catch (reason) {
    if (!files) error.value = errorText(reason)
    else if (left) void toast(t('composer.files.failed', { name: agent?.name ?? group?.name }))
  } finally {
    posting.value = false
    await nextTick()
    // Not out of another place where somebody went on meanwhile.
    const at = document.activeElement
    if ((!files || typing || !onTouch()) && (!at || at === document.body || form.value?.contains(at))) box.value?.focus()
  }
}
</script>

<template>
  <form ref="form" class="composer" :class="{ single }" :aria-label="t('composer.aria')" @submit.prevent="send">
    <label v-if="group" class="to">
      {{ t('composer.to.label') }}<select class="input" :value="draft.to" :disabled="sending" @change="setTarget">
        <option value="all">{{ t('composer.to.all', { n: members.length }) }}</option>
        <option v-for="member in members" :key="member.id" :value="member.id">{{ t('composer.to.one', { name: member.name, note: agentNote(member, member.is_lead) }) }}</option>
        <option v-if="gone" :value="draft.to">{{ t('composer.to.gone', { name: draft.toName }) }}</option>
      </select>
    </label>
    <p v-if="gone" class="error small" role="alert">{{ t('composer.gone', { name: draft.toName }) }}</p>
    <!-- Not private: every user reads the group. -->
    <p v-else-if="single" :id="hintId" class="small hint">{{ t('composer.oneHint', { name: target }) }}</p>
    <p v-else-if="note" :id="hintId" class="small hint">{{ note }}</p>
    <p v-if="problem" class="error small wrap" role="alert">{{ problem }}</p>
    <p v-for="one in parcel.refused" :key="one.why" class="error small wrap" role="alert">{{ refusal(one) }}</p>
    <p v-if="draft.lost?.length" class="small wrap" role="status">{{ t('composer.files.lost', { names: named(draft.lost) }) }}</p>
    <p v-if="length.text" class="small" :class="length.over ? 'error' : 'muted'" role="status">{{ length.text }}</p>
    <AttachmentTray v-if="parcel.items.length" :thread-key="threadKey" @emptied="box?.focus()" />
    <div class="line">
      <div class="grow text">
        <label :for="textId" class="sr-only">{{ t('composer.text') }}</label>
        <button type="button" class="btn plain icon-only attach" :disabled="sending" :aria-label="t('composer.files.attach')" :title="t('composer.files.attach')" @click="pick"><AppIcon name="clip" /></button>
        <textarea
          :id="textId"
          ref="box"
          v-model="draft.text"
          rows="1"
          autocomplete="off"
          :readonly="!!parcel.phase"
          :placeholder="placeholder"
          :aria-invalid="length.over ? 'true' : undefined"
          :aria-describedby="single || note ? hintId : undefined"
          @keydown="onKey"
          @paste="onPaste"
        />
      </div>
      <button type="submit" class="send" :disabled="sending || gone || length.over">
        <AppIcon name="send" :size="20" />{{ everyone ? t('composer.send.all') : t('composer.send.one') }}
      </button>
    </div>
    <input ref="picker" type="file" multiple hidden @change="onPicked" />
    <Teleport v-if="dragged" :to="pane()">
      <p class="drop"><AppIcon name="clip" />{{ t('composer.files.drop') }}</p>
    </Teleport>
  </form>
</template>

<style scoped>
.composer {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.625rem 1rem calc(0.875rem + env(safe-area-inset-bottom));
  border-top: 1px solid var(--line);
  background: var(--white);
}
.composer.single {
  background: var(--gold-tint);
}
.hint {
  overflow-wrap: anywhere;
}
.to {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.625rem;
  font-size: 0.875rem;
  white-space: nowrap;
}
.to .input {
  width: auto;
  max-width: min(100%, 22rem);
  flex: 0 1 auto;
}
.line {
  container-type: inline-size;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: flex-end;
  gap: 0.5rem;
}
/* A low window: the files scroll away below it, the button to send does not. */
.tray ~ .line {
  position: sticky;
  z-index: 1;
  bottom: 0;
  background: inherit;
}
.text {
  position: relative;
  display: flex;
  flex-basis: 9rem;
}
.attach {
  position: absolute;
  left: 0.125rem;
  bottom: 0.125rem;
  border-radius: 1.375rem;
}
.attach:disabled {
  background: transparent;
}
.drop {
  position: absolute;
  z-index: 2;
  inset: 0.5rem;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.625rem;
  border: 2px dashed var(--blue);
  border-radius: 14px;
  background: rgb(255 255 255 / 0.94);
  color: var(--navy);
  font-size: 1.125rem;
  font-weight: 700;
  pointer-events: none;
}
textarea {
  width: 100%;
  min-height: 3rem;
  max-height: 10rem;
  box-sizing: border-box;
  padding: 0.6875rem 1rem 0.6875rem 2.875rem;
  border: 1px solid var(--edge);
  border-radius: 1.5rem;
  background: var(--white);
  color: var(--ink);
  line-height: 1.5;
  resize: none;
}
.send {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 3rem;
  padding: 0 1.25rem;
  border: 0;
  border-radius: 1.5rem;
  background: var(--blue);
  color: var(--white);
  font-weight: 700;
  cursor: pointer;
}
.send:hover {
  background: var(--navy);
}
.send:disabled {
  background: var(--off);
  cursor: default;
}
/* Large text on a narrow screen: less room around the label, so that a longer word stays whole. */
@container (width < 9rem) {
  .send {
    padding: 0 0.5rem;
  }
}
</style>
