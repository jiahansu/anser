<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ApiError, errorText } from '../api/client.ts'
import type { MessageOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { scrollInPane } from '../lib/a11y.ts'
import { useNow } from '../lib/clock.ts'
import { dialogs } from '../lib/dialogs.ts'
import { answerable, copiedText, dayKey, dayLabel } from '../lib/format.ts'
import { usePress } from '../lib/press.ts'
import { useThreads, type ThreadKey } from '../stores/threads.ts'
import ActionRow from './ActionRow.ts'
import AppIcon from './AppIcon.vue'
import FailedNote from './FailedNote.vue'
import MessageBubble from './MessageBubble.vue'
import MessageMenu from './MessageMenu.vue'

const props = defineProps<{
  threadKey: ThreadKey
  name: string
  context: 'group' | 'direct' | 'history'
  lead?: string | null
  /** Message to open the list at, from a search result. */
  target?: string
  /** A reply can be sent from here. */
  writable?: boolean
  /** Up to which message the other person of a private chat has read it. */
  readUpTo?: string | null
}>()
const emit = defineEmits<{ seen: [message: MessageOut]; reply: [message: MessageOut] }>()

const threads = useThreads()
const now = useNow()
const state = computed(() => threads.thread(props.threadKey))
const scroller = ref<HTMLElement>()
const content = ref<HTMLElement>()
const topMark = ref<HTMLElement>()
const atEnd = ref(true)
const missed = ref(0)
/** What the button to the newest message says; it shows the number alone. */
const below = computed(() => (missed.value ? t('messages.missed', { n: missed.value }) : t('messages.latest')))
const olderError = ref('')
const newerError = ref('')
const seeking = ref('')
/** Kept still for somebody who answers a form: until something new arrives there is nothing to go to. */
const held = ref(false)
/** A window around a search hit: newer messages exist that are not loaded. */
const windowed = computed(() => !!state.value.later)
/** Messages are being added by hand: do not follow them to the end. */
let stepping = false
let lastTop = 0
let lastHeight = 0
/** Where the page itself put the conversation, and how to find that place again: what comes late (the lead's badge, the
    message box, an announcement) changes the heights around it. Until the reader scrolls, or does anything else. */
let chosen: { at: number; room: number; all: number; again: () => boolean } | null = null
/** A screen reader may press and write without a pointer or a key. */
const ACTS = ['pointerdown', 'keydown', 'wheel', 'click', 'input'] as const
const release = () => void (chosen = null)
/** Not while the information of the group covers the conversation: the way back is no word about the place. */
const acted = () => void (scroller.value?.clientHeight && release())
/** `again` puts the conversation in its place; false: that place is no more. */
function choose(again: () => boolean): void {
  const there = again()
  const box = scroller.value!
  chosen = there ? { at: box.scrollTop, room: box.clientHeight, all: box.scrollHeight, again } : null
}
/** Moved, and no height has changed: that was the reader, whatever they scroll with. With another height it may be the
    browser, which moves up what has too little left below it, also for a moment that nothing here gets to see. */
const moved = (box: HTMLElement) => !!chosen && Math.abs(box.scrollTop - chosen.at) >= 1 && box.clientHeight === chosen.room && box.scrollHeight === chosen.all

const rows = computed(() => {
  let last = ''
  return state.value.items.map((message) => {
    const key = dayKey(message.created_at)
    const day = key === last ? '' : dayLabel(message.created_at, now.value)
    last = key
    return { message, day, menu: hasMenu(message) }
  })
})

/* --- the menu of a message --- */

const menu = ref<InstanceType<typeof MessageMenu>>()
const hasMenu = (message: MessageOut) => (!!props.writable && answerable(message)) || !!copiedText(message)
/** The message whose text a finger selects a part of, until nothing of it is selected any more. */
const selecting = ref('')
usePress(
  content,
  (row, opener, spot, held) => {
    const message = state.value.items.find(({ id }) => id === row.dataset.id)
    if (message) void menu.value!.open(message, opener, spot, held)
    return !!message
  },
  () => selecting.value,
)
async function select({ id }: MessageOut): Promise<void> {
  selecting.value = id
  await nextTick()
  const words = rowOf(id)?.querySelector('.bubble > .text, .question > .text, .question legend .message-text, .sheet')
  if (words) getSelection()?.selectAllChildren(words)
  else selecting.value = ''
}
function onSelection(): void {
  const all = getSelection()
  if (selecting.value && (!all || all.isCollapsed || !rowOf(selecting.value)?.contains(all.anchorNode))) selecting.value = ''
}

/** Of all messages one is a stop for the Tab key, or the way to the message box would be as long as the conversation: the
    newest, then the one that was gone to. Up and down lead to the others. */
const gone = ref('')
const stop = computed(() => {
  const all = state.value.items
  return (all.find(({ id }) => id === gone.value) ?? all.findLast(hasMenu))?.id
})
const OPENERS = '.item .opener'
function onKey(event: KeyboardEvent): void {
  const from = event.target as HTMLElement
  if (!from.matches(OPENERS) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const all = [...content.value!.querySelectorAll<HTMLElement>(OPENERS)]
  const at = all.indexOf(from)
  const to = { ArrowUp: all[at - 1], ArrowDown: all[at + 1], Home: all[0], End: all.at(-1) }[event.key]
  if (!to) return
  event.preventDefault()
  to.focus()
}
function onFocus({ target }: FocusEvent): void {
  if ((target as HTMLElement).matches(OPENERS)) gone.value = (target as HTMLElement).closest<HTMLElement>('.item')!.dataset.id!
}

function scrollDown(): void {
  release()
  if (scroller.value) scroller.value.scrollTop = scroller.value.scrollHeight
  atEnd.value = true
  held.value = false
  missed.value = 0
  report()
}

function inView(el: Element): boolean {
  const [part, box] = [el.getBoundingClientRect(), scroller.value!.getBoundingClientRect()]
  return part.bottom > box.top && part.top < box.bottom
}
/** The forms this reader can answer that are on the screen. */
const forms = () => [...(content.value?.querySelectorAll('.question .form') ?? [])].filter(inView)
const playing = () => [...(content.value?.querySelectorAll<HTMLMediaElement>('video, audio') ?? [])].some((player) => !player.paused && inView(player))
/** Somebody is in one of them, or watches something: it must not move out of sight. */
const busy = () => playing() || forms().some((form) => form.matches(':focus-within'))
/** One of them was begun: something is entered, or the focus is inside. Not the focus alone: Safari gives none to a radio
    button that is tapped. The choices must not move under the finger. */
const answering = () => busy() || forms().some((form) => form.matches('[data-begun]'))

/** The end is where it is: say so, or messages that nobody saw count as read, and nothing tells of them. `still`: no way to
    the end is offered, for the sake of a form in view. */
function hold(still = true): void {
  atEnd.value = !!scroller.value && nearEnd(scroller.value)
  held.value = still && !atEnd.value
}

const rowOf = (id: string | undefined) => (id ? content.value?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`) : null)
const hasForm = (row: Element | null | undefined) => !!row?.querySelector('.question .form')

/** The newest message. A form for this reader that is taller than the window from its first line, everything else by its end. */
function toNewest(): void {
  const id = state.value.items.at(-1)?.id
  if (!scroller.value || !rowOf(id)) return scrollDown()
  let first = false
  choose(() => {
    const row = rowOf(id)
    const form = hasForm(row)
    first ||= form && row!.offsetHeight > scroller.value!.clientHeight
    if (!first) scrollDown()
    else {
      if (form) scrollInPane(row!)
      hold(form)
    }
    // A form that was settled elsewhere has no first line to begin with: from now on as if the reader had scrolled here.
    return !!row && (form || !first)
  })
}

/** To the newest message, also out of a window. */
async function toEnd(): Promise<void> {
  if (windowed.value) {
    newerError.value = ''
    stepping = true
    try {
      await threads.latest(props.threadKey)
    } catch (reason) {
      newerError.value = errorText(reason)
      return
    } finally {
      stepping = false
    }
    await nextTick()
  }
  scrollDown()
}

/** The newest message counts as read only when it is really in view, and nothing lies over it. */
function report(): void {
  const newest = state.value.items.at(-1)
  if (newest && !dialogs.value.length && !windowed.value && atEnd.value && document.visibilityState === 'visible' && scroller.value?.getClientRects().length) emit('seen', newest)
}

watch(dialogs, report)

/** Covered it measures 0, and is nowhere. */
const nearEnd = (box: HTMLElement) => box.clientHeight > 0 && box.scrollHeight - box.scrollTop - box.clientHeight < 48

function onScroll(): void {
  const box = scroller.value
  if (!box) return
  if (moved(box)) release()
  const before = atEnd.value
  // Content that grew also leaves a gap, before the resize observer closes it: only moving up means leaving the end.
  if (nearEnd(box)) atEnd.value = true
  else if (box.scrollTop < lastTop) atEnd.value = false
  lastTop = box.scrollTop
  if (atEnd.value) {
    held.value = false
    missed.value = 0
    report()
  } else if (before) held.value = answering()
  // By the whole card: with large text its name and its heading fill the window before the form does.
  else if (held.value) held.value = [...(content.value?.querySelectorAll('.question:has(.form)') ?? [])].some(inView)
}

async function load(): Promise<void> {
  if (props.target) return seek(props.target)
  // Left over from a search hit: this visit asks for the conversation as it is now.
  await (windowed.value ? threads.latest(props.threadKey) : threads.refresh(props.threadKey)).catch(() => {})
  await nextTick()
  toNewest()
}

async function older(): Promise<void> {
  const box = scroller.value
  if (!box || state.value.loadingOlder || !state.value.next) return
  olderError.value = ''
  const fromBottom = box.scrollHeight - box.scrollTop
  try {
    await threads.older(props.threadKey)
    await nextTick()
    box.scrollTop = box.scrollHeight - fromBottom
  } catch (reason) {
    olderError.value = errorText(reason)
  }
}

async function newer(): Promise<void> {
  newerError.value = ''
  stepping = true
  try {
    await threads.newer(props.threadKey)
    await nextTick()
  } catch (reason) {
    newerError.value = errorText(reason)
  } finally {
    stepping = false
  }
}

/** What a reply answers, marked for a moment. */
const original = ref('')
let fading: ReturnType<typeof setTimeout> | undefined
async function toOriginal(id: string): Promise<void> {
  clearTimeout(fading)
  await seek(id)
  original.value = id
  fading = setTimeout(() => (original.value = ''), 4000)
}

/** One request, however far back the message is: the page around it replaces what was loaded. */
async function seek(id: string): Promise<void> {
  seeking.value = t('messages.seek.busy')
  stepping = true
  try {
    if (!state.value.loaded || !state.value.items.some((message) => message.id === id)) await threads.around(props.threadKey, id)
  } catch (reason) {
    seeking.value = reason instanceof ApiError && reason.status === 404 ? t('messages.seek.missing') : errorText(reason)
    await threads.refresh(props.threadKey).catch(() => {})
    await nextTick()
    stepping = false
    return scrollDown()
  }
  // Before the place is measured: its line stands above the messages.
  seeking.value = ''
  await nextTick()
  stepping = false
  const row = rowOf(id)
  if (!scroller.value || !row) return scrollDown()
  choose(() => {
    const row = rowOf(id)
    if (row) scrollInPane(row, 'center')
    // Of a form that is the newest one there is no newer to go to, as when the conversation opens at it.
    hold(hasForm(row) && id === state.value.items.at(-1)?.id)
    return !!row
  })
  row.focus({ preventScroll: true })
  onScroll()
}
watch(
  () => props.target,
  (id) => id && void seek(id),
)

watch(
  () => state.value.items.at(-1)?.id,
  async (id, before) => {
    if (!id || !before || id === before || stepping) return
    const at = state.value.items.findIndex((message) => message.id === before)
    // Gone with its group: ids are in the order of time.
    const added = at < 0 ? state.value.items.filter((message) => message.id > before) : state.value.items.slice(at + 1)
    if (!added.length) return
    const own = added.some((message) => message.mine)
    // By the place itself as well: the event of a scroll to the end may still be on its way.
    const follow = own || ((atEnd.value || (!!scroller.value && nearEnd(scroller.value))) && !answering())
    await nextTick()
    if (follow) return own ? scrollDown() : toNewest()
    if (atEnd.value) {
      release()
      hold()
    }
    if (atEnd.value) report()
    else missed.value += added.length
  },
)

let sizes: ResizeObserver | undefined
let marks: IntersectionObserver | undefined
onMounted(() => {
  void load()
  // Keyboard, composer growth and late fonts change the height: stay at the end if we were there.
  sizes = new ResizeObserver(() => {
    const box = scroller.value
    if (!box) return
    // A form is held where it is: when the keyboard takes room, its field must come along.
    if (box.clientHeight < lastHeight) box.querySelector('.question .form textarea:focus')?.scrollIntoView({ block: 'nearest' })
    lastHeight = box.clientHeight
    if (moved(box) || busy()) release()
    // Before the end is looked for: a form a little taller than the window counts as at the end, too.
    if (chosen && box.clientHeight && !stepping) {
      choose(chosen.again)
      // Nothing scrolled, so no event says it.
      if (atEnd.value) {
        missed.value = 0
        report()
      }
      if (chosen) return
    }
    if (!atEnd.value || windowed.value || stepping) return
    if (answering()) hold()
    else box.scrollTop = box.scrollHeight
  })
  if (scroller.value) sizes.observe(scroller.value)
  if (content.value) sizes.observe(content.value)
  marks = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting) && state.value.loaded && !atEnd.value) void older()
    },
    { root: scroller.value ?? null, rootMargin: '200px 0px 0px' },
  )
  document.addEventListener('visibilitychange', report)
  document.addEventListener('selectionchange', onSelection)
  for (const act of ACTS) document.addEventListener(act, acted, { capture: true, passive: true })
})
watch(topMark, (mark, before) => {
  if (before) marks?.unobserve(before)
  if (mark) marks?.observe(mark)
})
onBeforeUnmount(() => {
  sizes?.disconnect()
  marks?.disconnect()
  document.removeEventListener('visibilitychange', report)
  document.removeEventListener('selectionchange', onSelection)
  clearTimeout(fading)
  for (const act of ACTS) document.removeEventListener(act, acted, { capture: true })
})
defineExpose({ toEnd })
</script>

<template>
  <div class="holder">
    <div ref="scroller" class="pane-body paper scroller" tabindex="0" role="region" :aria-label="t('messages.region', { name })" @scroll.passive="onScroll">
      <!-- New messages are read out by the live region in App.vue; here it would also read older ones as they load. -->
      <div ref="content" class="column broad thread" role="log" aria-live="off" :aria-label="t('common.label.messages')" @keydown="onKey" @focusin="onFocus">
        <div v-if="state.next" ref="topMark" class="older">
          <button type="button" class="btn" :disabled="state.loadingOlder" @click="older">
            {{ state.loadingOlder ? t('common.loading') : t('messages.older') }}
          </button>
          <p v-if="olderError" class="error" role="alert">{{ olderError }}</p>
        </div>
        <div v-if="state.error" class="card">
          <FailedNote :text="state.error" @retry="load" />
        </div>
        <p v-else-if="!state.loaded" class="chip" role="status">{{ t('common.loading') }}</p>
        <slot v-else-if="!state.items.length" name="empty"><p class="chip">{{ t('common.empty.messages') }}</p></slot>
        <p v-if="seeking" class="chip" role="status">{{ seeking }}</p>
        <template v-for="{ message, day, menu: has } in rows" :key="message.id">
          <div v-if="day" class="chip day">{{ day }}</div>
          <div class="item" :data-id="message.id" :class="{ found: message.id === (original || target) }" tabindex="-1">
            <MessageBubble :message="message" :context="context" :lead="lead" :menu="has" :opened="menu?.of === message.id" :stop="message.id === stop" :selecting="message.id === selecting" :read="message.mine && !!readUpTo && message.id <= readUpTo" @original="toOriginal" />
          </div>
        </template>
        <!-- Both ways on from a window, in the flow: a floating button would lie on top of the other one. -->
        <div v-if="windowed" class="older">
          <p class="chip">{{ t('messages.window') }}</p>
          <ActionRow>
            <button type="button" class="btn" :disabled="state.loadingNewer" @click="newer">
              {{ state.loadingNewer ? t('common.loading') : t('messages.newer') }}
            </button>
            <button type="button" class="btn" @click="toEnd"><AppIcon name="down" :size="18" />{{ t('messages.toLatest') }}</button>
          </ActionRow>
        </div>
        <p v-if="newerError" class="error chip-error" role="alert">{{ newerError }}</p>
      </div>
    </div>
    <MessageMenu ref="menu" :writable="writable" @reply="emit('reply', $event)" @select="select" />
    <button v-if="!atEnd && !windowed && !(held && !missed)" type="button" class="btn jump" :class="{ 'icon-only': !missed }" :aria-label="below" :title="below" @click="toEnd">
      <AppIcon name="down" :size="20" />{{ missed || '' }}
    </button>
  </div>
</template>

<style scoped>
.holder {
  position: relative;
  flex: 1;
  min-height: 12rem;
  display: flex;
  flex-direction: column;
}
.scroller {
  padding: 1rem;
  overflow-anchor: none;
}
.scroller:focus-visible {
  outline-offset: -3px;
}
.thread {
  gap: 0.625rem;
}
.item {
  display: flex;
  flex-direction: column;
  border-radius: 16px;
}
.item.found {
  box-shadow: 0 0 0 4px var(--gold);
}
.chip {
  align-self: center;
  padding: 0.1875rem 0.875rem;
  border-radius: 14px;
  background: var(--navy);
  color: var(--white);
  font-size: 0.8125rem;
  text-align: center;
}
.older {
  align-self: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.5rem;
}
.chip-error {
  align-self: center;
  padding: 0.25rem 0.875rem;
  border-radius: 14px;
  background: var(--white);
}
.older .btn {
  padding-inline: 1rem;
}
.jump {
  position: absolute;
  right: 1rem;
  bottom: 0.75rem;
  border-radius: 1.375rem;
  box-shadow: 0 2px 8px rgb(19 41 75 / 0.25);
}
.jump:not(.icon-only) {
  padding-inline: 0.875rem;
}
</style>
