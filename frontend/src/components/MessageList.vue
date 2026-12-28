<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ApiError, errorText } from '../api/client.ts'
import type { MessageOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { scrollInPane } from '../lib/a11y.ts'
import { useNow } from '../lib/clock.ts'
import { dayKey, dayLabel } from '../lib/format.ts'
import { useThreads, type ThreadKey } from '../stores/threads.ts'
import ActionRow from './ActionRow.ts'
import AppIcon from './AppIcon.vue'
import MessageBubble from './MessageBubble.vue'

const props = defineProps<{
  threadKey: ThreadKey
  name: string
  context: 'group' | 'direct' | 'history'
  lead?: string | null
  /** Message to open the list at, from a search result. */
  target?: string
}>()
const emit = defineEmits<{ seen: [message: MessageOut] }>()

const threads = useThreads()
const now = useNow()
const state = computed(() => threads.thread(props.threadKey))
const scroller = ref<HTMLElement>()
const content = ref<HTMLElement>()
const topMark = ref<HTMLElement>()
const atEnd = ref(true)
const missed = ref(0)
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

const rows = computed(() => {
  let last = ''
  return state.value.items.map((message) => {
    const key = dayKey(message.created_at)
    const day = key === last ? '' : dayLabel(message.created_at, now.value)
    last = key
    return { message, day }
  })
})

function scrollDown(): void {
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
/** One of them was begun: something is entered, or the focus is inside. Not the focus alone: Safari gives none to a radio
    button that is tapped. The choices must not move under the finger. Nor what somebody watches out of sight. */
const answering = () => playing() || forms().some((form) => form.matches('[data-begun], :focus-within'))

/** The end is where it is: say so, or messages that nobody saw count as read, and nothing tells of them. */
function hold(): void {
  atEnd.value = !!scroller.value && nearEnd(scroller.value)
  held.value = !atEnd.value
}

/** The newest message. A form for this reader that is taller than the window from its first line, everything else by its end. */
function toNewest(): void {
  const id = state.value.items.at(-1)?.id
  const row = id ? content.value?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`) : null
  if (!scroller.value || !row?.querySelector('.question .form') || row.offsetHeight <= scroller.value.clientHeight) return scrollDown()
  scrollInPane(row)
  hold()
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

/** The newest message counts as read only when it is really in view. */
function report(): void {
  const newest = state.value.items.at(-1)
  if (newest && !windowed.value && atEnd.value && document.visibilityState === 'visible' && scroller.value?.getClientRects().length) emit('seen', newest)
}

const nearEnd = (box: HTMLElement) => box.scrollHeight - box.scrollTop - box.clientHeight < 48

function onScroll(): void {
  const box = scroller.value
  if (!box) return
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
  await nextTick()
  stepping = false
  const row = content.value?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)
  seeking.value = ''
  if (!row) return scrollDown()
  scrollInPane(row, 'center')
  row.focus({ preventScroll: true })
  if (scroller.value) atEnd.value = nearEnd(scroller.value)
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
    const added = state.value.items.slice(state.value.items.findIndex((message) => message.id === before) + 1)
    const own = added.some((message) => message.mine)
    // By the place itself as well: the event of a scroll to the end may still be on its way.
    const follow = own || ((atEnd.value || (!!scroller.value && nearEnd(scroller.value))) && !answering())
    await nextTick()
    if (follow) return own ? scrollDown() : toNewest()
    if (atEnd.value) hold()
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
})
watch(topMark, (mark, before) => {
  if (before) marks?.unobserve(before)
  if (mark) marks?.observe(mark)
})
onBeforeUnmount(() => {
  sizes?.disconnect()
  marks?.disconnect()
  document.removeEventListener('visibilitychange', report)
})
defineExpose({ toEnd })
</script>

<template>
  <div class="holder">
    <div ref="scroller" class="pane-body paper scroller" tabindex="0" role="region" :aria-label="t('messages.region', { name })" @scroll.passive="onScroll">
      <!-- New messages are read out by the live region in App.vue; here it would also read older ones as they load. -->
      <div ref="content" class="column broad thread" role="log" aria-live="off" :aria-label="t('common.label.messages')">
        <div v-if="state.next" ref="topMark" class="older">
          <button type="button" class="btn" :disabled="state.loadingOlder" @click="older">
            {{ state.loadingOlder ? t('common.loading') : t('messages.older') }}
          </button>
          <p v-if="olderError" class="error" role="alert">{{ olderError }}</p>
        </div>
        <div v-if="state.error" class="card">
          <p class="error" role="alert">{{ state.error }}</p>
          <button type="button" class="btn" @click="load">{{ t('common.action.retry') }}</button>
        </div>
        <p v-else-if="!state.loaded" class="chip" role="status">{{ t('common.loading') }}</p>
        <slot v-else-if="!state.items.length" name="empty"><p class="chip">{{ t('common.empty.messages') }}</p></slot>
        <p v-if="seeking" class="chip" role="status">{{ seeking }}</p>
        <template v-for="{ message, day } in rows" :key="message.id">
          <div v-if="day" class="chip day">{{ day }}</div>
          <div class="item" :data-id="message.id" :class="{ found: message.id === target }" tabindex="-1">
            <MessageBubble :message="message" :context="context" :lead="lead" />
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
    <button v-if="!atEnd && !windowed && !(held && !missed)" type="button" class="btn jump" @click="toEnd">
      <AppIcon name="down" :size="18" />{{ missed ? t('messages.missed', { n: missed }) : t('messages.latest') }}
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
  padding-inline: 1rem;
  border-radius: 1.375rem;
  box-shadow: 0 2px 8px rgb(19 41 75 / 0.25);
}
</style>
