<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue'
import { I18nT } from 'vue-i18n'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { GroupDetail, Mention, MessageOut, Nameable } from '../api/types.ts'
import { list, t } from '../i18n/index.ts'
import { announce } from '../lib/a11y.ts'
import { useFileDrop, type Dropped } from '../lib/drop.ts'
import { agentNote, fileSize, lengthNote, lineOf, senderName } from '../lib/format.ts'
import { current, onLost } from '../lib/lost.ts'
import { asking, follow, idsOf, places, struck, withPick, type Place } from '../lib/mentions.ts'
import { MOST } from '../lib/people.ts'
import { onTouch } from '../lib/press.ts'
import { toast } from '../lib/toast.ts'
import { useDirectory } from '../stores/directory.ts'
import { unsent, useDrafts } from '../stores/drafts.ts'
import { useOutbox, type Refused } from '../stores/outbox.ts'
import { useThreads, type ThreadKey } from '../stores/threads.ts'
import AppIcon from './AppIcon.vue'
import AttachmentTray from './AttachmentTray.vue'
import FaceText from './FaceText.vue'
import IconButton from './IconButton.vue'
import MentionList from './MentionList.vue'
import NameMarks from './NameMarks.vue'

interface Partner {
  id: string
  name: string
}
const props = defineProps<{
  threadKey: ThreadKey
  /** One of the three: a group, or the agent or the person of a private chat. */
  group?: GroupDetail
  agent?: Partner
  person?: Partner
  /** Something to know before writing here. */
  note?: string
}>()
const hintId = useId()
const textId = useId()
const replyId = useId()
const namesId = useId()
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
const sending = computed(() => posting.value || !!draft.value.going || !!parcel.value.phase)
const error = ref('')
/** What an input method has in the box before its word is chosen. The draft has it only then. Null: none at work. */
const composed = ref<string | null>(null)
const typed = computed(() => (composed.value ?? draft.value.text).trim())
const empty = computed(() => !typed.value && !parcel.value.items.length)

/** Of a private chat: everything here goes to them. */
const partner = computed(() => props.agent ?? props.person)
/** The lead first: whoever writes for the group most often means it. */
const members = computed(() => [...(props.group?.members ?? [])].sort((a, b) => Number(b.is_lead) - Number(a.is_lead)))
const chosen = computed(() => members.value.find((member) => member.id === draft.value.to))
const everyone = computed(() => !partner.value && draft.value.to === 'all')
/** What the button to send does: its name and its tooltip, the picture is the same. */
const action = computed(() => t(everyone.value ? 'composer.send.all' : 'composer.send.one'))
/** The chosen agent left: never fall back to "everyone", the text was meant for one. */
const gone = computed(() => !partner.value && !everyone.value && !chosen.value)
const target = computed(() => partner.value?.name ?? chosen.value?.name ?? draft.value.toName)
const single = computed(() => !partner.value && !everyone.value)
const placeholder = computed(() => (partner.value ? t('composer.placeholder.direct', { name: target.value }) : everyone.value ? t('composer.placeholder.all') : t('messages.onlyTo', { name: target.value })))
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
  // Chosen by hand: it stays after the reply.
  delete draft.value.before
}

/** From the menu of a message. To an agent's message the reply goes to that agent, if it is here; it can be changed. */
function answer(message: MessageOut): void {
  drafts.answer(props.threadKey, message, members.value.find((member) => member.id === message.sender.id))
  box.value?.focus()
}
function cancelReply(): void {
  drafts.settle(props.threadKey)
  // The cross is gone. A phone would raise its keyboard.
  if (!onTouch()) box.value?.focus()
}
function onEscape(event: KeyboardEvent): void {
  if (!draft.value.reply || event.isComposing || event.keyCode === 229 || sending.value) return
  event.preventDefault()
  cancelReply()
}
defineExpose({ answer })

function grow(): void {
  const area = box.value
  if (!area) return
  area.style.height = 'auto'
  area.style.height = `${area.scrollHeight + 2}px`
}
watch(() => draft.value.text, () => nextTick(grow))
onMounted(grow)

/* --- "@name" --- */

const names = ref<InstanceType<typeof MentionList>>()
const asked = ref<ReturnType<typeof asking>>(null)
/** The `@` whose list was closed with Escape. */
let shut = -1
const directory = useDirectory()
/** In a private chat, as the hub says. */
const beside = shallowRef<Nameable | null>(null)
async function learn(): Promise<void> {
  const { agent, person } = props
  if (person) beside.value = await current(() => api.personNames(person.id))
  else if (agent) beside.value = await current(() => api.directNames(agent.id))
  look()
}
onLost(() => (beside.value = null))
const who = computed<Nameable | null>(() => {
  const { group } = props
  return group ? { groups: [], agents: group.members, people: (!group.public && group.people) || [], everybody: group.public } : beside.value
})
/** As far as the page knows who can be called, and the two of a private chat: "@Ann Lee" is not Ann. Each person once, or one would
    be taken for two of one name. */
const known = computed(() => {
  const { groups = [], agents = [], people = [], everybody } = who.value ?? {}
  const listed = everybody ? new Map([...directory.met.values(), ...(directory.people ?? [])].map((one) => [one.id, one])).values() : people
  return [...groups, ...agents, ...listed].map(({ name }) => name).concat(partner.value?.name && !everybody ? partner.value.name : [])
})
/** The list of people is not all of them. */
const more = computed(() => !!who.value?.everybody && (directory.people?.length ?? 0) >= MOST)
function look(): void {
  const area = box.value
  const here = area && document.activeElement === area && area.selectionStart === area.selectionEnd
  const found = here ? asking(area.value, area.selectionStart, draft.value.named ?? [], known.value, more.value) : null
  if (found?.at !== shut) shut = -1
  const before = asked.value?.at
  asked.value = found?.at === shut ? null : found
  if (partner.value && asked.value && asked.value.at !== before) void learn().catch(() => {})
}
/** Names picked may begin others: "@Ann Lee" is not Ann. */
if (partner.value && draft.value.named?.length) void learn().catch(() => {})
function call(one: Mention): void {
  const area = box.value!
  const { at } = asked.value!
  // As in `send`: the word in the making stands in the box then.
  if (composed.value !== null) {
    area.blur()
    area.focus()
  }
  const text = area.value
  const end = area.selectionStart
  const rest = text.slice(end)
  // Without what was typed of it: directly before another name both would be one word. After the text, whose watcher would take all
  // behind this place for deleted.
  const named = withPick(draft.value.named ?? [], one, `${text.slice(0, at)} ${rest}`, at)
  const put = `@${one.name}${/^[^\S\n]/.test(rest) ? '' : ' '}`
  // By the browser's own way, as in `take`: its undo and redo go over it.
  area.setSelectionRange(at, end)
  if (!document.execCommand?.('insertText', false, put)) draft.value.text = `${text.slice(0, at)}${put}${rest}`
  draft.value.named = named
  // The same letters mean somebody else now.
  lost.clear()
  asked.value = null
  const caret = at + one.name.length + 2
  void nextTick(() => {
    area.focus()
    area.setSelectionRange(caret, caret)
  })
}
/** Of texts that lost a name of which there are two, or were sent: who was picked in them. */
const lost = new Map<string, Mention[]>()
/** What was sent out of this box last. */
let emptied = ''
watch(
  () => [draft.value, draft.value.text] as const,
  ([now, text], [before, old]) => {
    if (now !== before || !text) shut = -1
    if (now !== before) lost.clear()
    else if (now.named) {
      const kept = follow(old, text, now.named, known.value, box.value?.value === text ? box.value.selectionEnd : undefined)
      if (kept.length < now.named.length) lost.set(old, now.named)
      now.named = kept
    }
  },
  { flush: 'sync' },
)
/** As they stand in the box, also while an input method is at work: what will be marked where it is read. */
const written = computed(() => composed.value ?? draft.value.text)
const marks = computed(() => (draft.value.named?.length ? places(written.value, draft.value.named, known.value) : []))
/** The name that is about to lose a letter where the browser does not let that be stopped. */
let torn: (Place & { text: string; sure: boolean }) | undefined
let taking = false
/** At the last key something was selected. An input method selects its own word before it changes it. */
let ranged = false
/** By the browser's own way, so that it can be undone at once. */
function take(from: number, to: number): void {
  const area = box.value!
  taking = true
  area.setSelectionRange(from, to)
  if (!document.execCommand?.('delete')) {
    area.setRangeText('', from, to, 'end')
    area.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }))
  }
  taking = false
}
/** One key takes a whole name. With something selected it is the browser's. */
function onBefore(event: Event): void {
  if (taking) return
  const { inputType, isComposing } = event as InputEvent
  const area = box.value!
  const caret = area.selectionStart
  torn = undefined
  const [, kind, way] = /^delete(Content|Word)(Backward|Forward)$/.exec(inputType) ?? []
  const ahead = way === 'Forward'
  // An input method at work is left alone. But the keyboards of some phones take up a word that stands there as one in the making.
  if (isComposing || composed.value !== null || inputType === 'insertCompositionText') {
    const name = ranged ? undefined : struck(marks.value, area.selectionEnd, ahead)
    if (name) torn = { ...name, text: area.value, sure: !!kind }
    return
  }
  if (!kind || caret !== area.selectionEnd) return
  // A whole word goes with the blank before it, not with the end of a line.
  const blank = kind === 'Word' ? (ahead ? /^[^\S\n]*/.exec(area.value.slice(caret))! : /[^\S\n]*$/.exec(area.value.slice(0, caret))!)[0].length : 0
  const name = struck(marks.value, ahead ? caret + blank : caret - blank, ahead)
  if (!name) return
  if (event.cancelable) {
    event.preventDefault()
    take(Math.min(name.at, caret), Math.max(name.end, caret))
  } else torn = { ...name, text: area.value, sure: true }
}
/** It lost one, and nothing else has changed: the rest of it goes too. */
function onTorn(): void {
  if (!torn) return
  const { at, end, text, sure } = torn
  torn = undefined
  const now = box.value!.value
  const till = end - (text.length - now.length)
  if (till <= at || till >= end || now.slice(0, at) !== text.slice(0, at) || now.slice(till) !== text.slice(end)) return
  let same = at
  while (same < till && now[same] === text[same]) same++
  // A keyboard may also put a shorter word there: a deletion for sure is only that of one sign, as one sees it.
  const one = () => [...new Intl.Segmenter('en').segment(text.slice(same, same + end - till))].length === 1
  if ((sure || one()) && text.slice(0, end).endsWith(now.slice(same, till))) take(at, till)
}
/** While the list is open the box is one that chooses from it, though the focus stays where one types. */
const listed = computed(() =>
  names.value?.size ? { role: 'combobox', 'aria-autocomplete': 'list' as const, 'aria-expanded': true, 'aria-controls': namesId, 'aria-activedescendant': names.value.activeId } : {},
)
/** With the list open these keys are its own. */
function forNames(event: KeyboardEvent): boolean {
  if (!asked.value || !names.value?.size || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false
  if (event.key === 'ArrowDown') names.value.move(1)
  else if (event.key === 'ArrowUp') names.value.move(-1)
  else if (event.key === 'Enter') names.value.pick()
  else if (event.key === 'Escape') {
    shut = asked.value.at
    asked.value = null
  } else return false
  event.preventDefault()
  event.stopPropagation()
  return true
}

function onInput(event: Event): void {
  if (composed.value !== null) composed.value = box.value!.value
  // Undone, or cut and put back: nothing was deleted. Not `insertFromComposition`, a word of an input method in WebKit.
  const named = /^(history|insertFrom(Paste|Drop|Yank))/.test((event as InputEvent).inputType) && lost.get(draft.value.text)
  if (named) draft.value.named = named
  if (!taking) onTorn()
  if ((event as InputEvent).inputType === 'historyUndo') {
    // A name that is back stands there selected, and so does what was sent: the next letter would take it again.
    const { selectionStart: from, selectionEnd: to, value } = box.value!
    if (value === emptied || marks.value.some(({ at, end }) => at === from && end === to)) box.value!.setSelectionRange(to || value.length, to || value.length)
  }
  look()
}
/** What the box is to hold once an input method is done: until then the browser keeps its own text there. */
let after: (() => void) | undefined
function settle(): void {
  after?.()
  after = undefined
}
onBeforeUnmount(settle)
function onComposed(): void {
  composed.value = null
  settle()
  look()
}
function onKey(event: KeyboardEvent): void {
  ranged = box.value!.selectionStart !== box.value!.selectionEnd
  // Enter that confirms an input-method candidate must not send. On touch screens Enter is the only way to a new line.
  if (event.isComposing || event.keyCode === 229 || forNames(event)) return
  if (event.key !== 'Enter' || event.shiftKey) return
  if (onTouch()) return
  event.preventDefault()
  void send()
}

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
  const { agent, person, group } = props
  const to = everyone.value ? undefined : draft.value.to
  const reply = draft.value.reply?.id
  const mentions = idsOf(text, draft.value.named ?? [], known.value)
  if (parcel.value.items.length)
    return outbox.send(props.threadKey, (ids) => {
      if (person) return api.sendFilesToPerson(person.id, ids, text, reply, mentions)
      return agent ? api.sendFilesDirect(agent.id, ids, text, reply, mentions) : api.sendFilesToGroup(group!.id, ids, text, to, reply, mentions)
    })
  posting.value = true
  if (person) return [await api.sendToPerson(person.id, text, reply, mentions)]
  return [agent ? await api.sendDirect(agent.id, text, reply, mentions) : await api.sendToGroup(group!.id, text, to, reply, mentions)]
}

let waiting = false
/** Until files chosen a moment ago are in the box. False: not to be sent now, one was refused or another chat is open. */
async function settled(): Promise<boolean> {
  const key = props.threadKey
  const place = partner.value ?? props.group
  const coming = outbox.coming(key)
  if (!coming) return true
  waiting = true
  await coming.finally(() => (waiting = false))
  if (left || props.threadKey !== key) {
    // It waits there, and this screen does not show it.
    void toast(t('composer.files.failed', { name: place?.name }))
    return false
  }
  return !parcel.value.refused.length
}

async function send(): Promise<void> {
  const typing = document.activeElement === box.value
  // A press that left the focus here: the word in the making goes along, and the box can be emptied after. Back at once: a phone
  // would lower its keyboard.
  if (composed.value !== null) {
    box.value?.blur()
    box.value?.focus()
  }
  // Not every browser ends the word with that: then as it stands in the box now.
  const making = composed.value === null ? null : typed.value
  if (waiting || !(await settled())) return
  // Not what an input method has begun since the press.
  const text = making ?? draft.value.text.trim()
  const files = !!parcel.value.items.length
  if ((!text && !files) || sending.value || after || gone.value || length.value.over) return
  error.value = ''
  // All of it as it is now: with files this takes a while, and another chat may be open at its end.
  const { threadKey } = props
  const place = partner.value ?? props.group
  const mine = draft.value
  /** The box, where the browser can change it its own way: its undo and redo go over that, and would double the words else. */
  const own = () => (mine === draft.value && composed.value === null && box.value && document.activeElement === box.value && box.value.value === mine.text ? box.value : null)
  const clear = () => {
    const area = own()
    lost.clear()
    if (area?.value) {
      emptied = area.value
      if (mine.named) lost.set(emptied, mine.named)
      take(0, emptied.length)
    } else mine.text = ''
    delete mine.named
  }
  /** The box is free for the next message. */
  const go = () => {
    const there = new Set(marks.value.map(({ index }) => index))
    mine.going = { text: mine.text, named: mine.named?.filter((_, k) => there.has(k)) }
    clear()
  }
  const back = () => {
    const { text, named } = unsent(mine)
    delete mine.going
    const area = own()
    const before = text.length - mine.text.length
    const caret = (area?.selectionEnd ?? 0) + before
    taking = true
    area?.setSelectionRange(0, 0)
    if (!area || !document.execCommand?.('insertText', false, text.slice(0, before))) mine.text = text
    taking = false
    area?.setSelectionRange(caret, caret)
    asked.value = null
    if (named) mine.named = named
  }
  /** Not out of another place where somebody went on meanwhile. */
  const stay = () => {
    const at = document.activeElement
    if (!at || at === document.body || form.value?.contains(at)) box.value?.focus()
  }
  const reply = mine.reply?.id
  const all = everyone.value
  const name = target.value
  if (files) announce(t('composer.files.sending'))
  try {
    const posted = post(text)
    // With files the box is closed until they are there.
    if (!files && making === null) {
      stay()
      go()
    } else if (!files) after = go
    const sent = await posted
    if (!sent) return announce(t('composer.files.stopped'))
    delete mine.going
    if (files) {
      // Until then it cannot be written in.
      await nextTick()
      clear()
    } else if (after) after = clear
    delete mine.lost
    // Meanwhile another message may have been chosen to reply to: that is the next one.
    if (mine.reply?.id === reply) drafts.settle(threadKey)
    for (const message of sent) threads.add(threadKey, message)
    announce(all ? t('composer.sent.all') : t('composer.sent.one', { name }))
  } catch (reason) {
    if (!files) {
      error.value = errorText(reason)
      if (after) after = undefined
      else if (composed.value !== null && !left) after = back
      else back()
    } else if (left) void toast(t('composer.files.failed', { name: place?.name }))
  } finally {
    posting.value = false
    await nextTick()
    if (!files || typing || !onTouch()) stay()
  }
}
</script>

<template>
  <form ref="form" class="composer" :class="{ single }" :aria-label="t('composer.aria')" @submit.prevent="send" @keydown.esc="onEscape">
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
    <div v-if="draft.reply" class="reply">
      <p :id="replyId" class="clip grow"><I18nT keypath="common.labelled" scope="global"><template #label><strong><FaceText :say="(faces) => t('composer.reply.to', { name: senderName(draft.reply!, faces) })" :size="20" /></strong></template><template #value><span>{{ lineOf(draft.reply) }}</span></template></I18nT></p>
      <IconButton class="plain" :disabled="sending" icon="close" :size="20" :label="t('composer.reply.cancel')" @mousedown.prevent @click="cancelReply" />
    </div>
    <AttachmentTray v-if="parcel.items.length" :thread-key="threadKey" @emptied="box?.focus()" />
    <div class="line">
      <div class="grow text">
        <label :for="textId" class="sr-only">{{ t('composer.text') }}</label>
        <MentionList v-if="who && asked" :id="namesId" ref="names" :who="who" :partner="partner?.id" :query="asked.query" :making="composed !== null" @pick="call" />
        <IconButton class="plain attach" :disabled="sending" icon="clip" :label="t('composer.files.attach')" @click="pick" />
        <div class="writing">
          <textarea
            :id="textId"
            ref="box"
            v-model="draft.text"
            rows="1"
            autocomplete="off"
            :readonly="!!parcel.phase"
            :placeholder="placeholder"
            :aria-invalid="length.over ? 'true' : undefined"
            :aria-describedby="[draft.reply && replyId, (single || note) && hintId].filter(Boolean).join(' ') || undefined"
            v-bind="listed"
            @keydown="onKey"
            @keyup="look"
            @click="look"
            @blur="asked = null"
            @compositionstart="composed = box!.value"
            @beforeinput="onBefore"
            @input="onInput"
            @compositionend="onComposed"
            @paste="onPaste"
          />
          <NameMarks v-if="box && marks.length" :box="box" :text="written" :names="marks" />
        </div>
      </div>
      <button type="submit" class="send" :disabled="sending || gone || length.over || (empty && !outbox.coming(threadKey))" :aria-label="action" :title="action"><AppIcon name="send" /></button>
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
.reply {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding-left: 0.625rem;
  border-left: 3px solid var(--blue);
}
/* Both are cut, so that a long name leaves something of the message. */
.reply p {
  display: flex;
  white-space: pre;
}
.reply :is(strong, span) {
  overflow: hidden;
  text-overflow: ellipsis;
}
.reply strong {
  flex: none;
  max-width: 65%;
}
.line {
  display: flex;
  align-items: flex-end;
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
}
/* The box, and over it what colours the names. */
.writing {
  position: relative;
  display: flex;
  width: 100%;
  border-radius: 1.5rem;
  --pad: 0.6875rem 1rem 0.6875rem 2.875rem;
}
.attach {
  position: absolute;
  z-index: 1;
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
  padding: var(--pad);
  border: 1px solid var(--edge);
  border-radius: inherit;
  background: var(--white);
  color: var(--ink);
  line-height: 1.5;
  resize: none;
}
.send {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 3rem;
  height: 3rem;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 50%;
  background: var(--blue);
  color: var(--white);
  cursor: pointer;
}
.send:hover {
  background: var(--navy);
}
/* Pale: a grey as dark as the blue looks as if it could be pressed. */
.send:disabled {
  border-color: var(--edge);
  background: var(--tint);
  color: var(--muted);
  cursor: default;
}
</style>
