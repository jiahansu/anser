<script setup lang="ts">
/** The picture of a file over the whole window, as large as it goes; a press, two fingers or the button bring it nearer. Then it
    is moved by the mouse, a finger, the wheel or the arrow keys. */
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { fileUrl } from '../api/index.ts'
import type { FileOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import type { Size } from '../lib/cutting.ts'
import { pictureOf } from '../lib/pictures.ts'
import { closer, drawnAt, fitted, isTall, pinched } from '../lib/viewing.ts'
import AppDialog from './AppDialog.vue'
import IconButton from './IconButton.vue'
import StillPicture from './StillPicture.vue'

interface Point {
  x: number
  y: number
}

const open = defineModel<boolean>('open', { required: true })
defineProps<{ file: FileOut }>()
const frame = ref<HTMLElement>()
let canvas: HTMLCanvasElement | undefined
/** The picture's own. */
const size = shallowRef<Size | null>(null)
const room = shallowRef<Size | null>(null)
/** `null`: as large as it goes, also after the window has changed. */
const zoom = ref<number | null>(null)
const tall = computed(() => !!size.value && isTall(size.value))
const fit = computed(() => (size.value && room.value?.width ? fitted(size.value, room.value) : null))
const drawn = computed(() => (size.value && fit.value ? drawnAt(size.value, zoom.value ?? fit.value) : null))
/** There is more of it than the window shows. */
const scrolls = computed(() => !!drawn.value && !!room.value && (drawn.value.width > room.value.width || drawn.value.height > room.value.height))
watch(fit, (now) => {
  if (now && zoom.value && zoom.value <= now) zoom.value = null
})

// Not `clientWidth`, which is rounded, upwards too: on a screen at 150 % the picture would be half a pixel larger than its room.
const sizes = new ResizeObserver((entries) => {
  const { width, height } = entries.at(-1)!.contentRect
  room.value = { width, height }
})
watch(frame, (now, before) => {
  if (before) sizes.unobserve(before)
  if (now) return sizes.observe(now)
  // The next opening draws on another canvas.
  zoom.value = size.value = null
  canvas = undefined
  onUp()
})
function onDrawn(now: HTMLCanvasElement): void {
  canvas = now
  size.value = { width: now.width, height: now.height }
}

/** What of the picture lies under a point of the window, in parts of it. */
function under({ x, y }: Point): Point {
  const box = canvas!.getBoundingClientRect()
  return { x: (x - box.left) / box.width, y: (y - box.top) / box.height }
}
function middle(): Point {
  const box = frame.value!.getBoundingClientRect()
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
}
/** This part of the picture comes to that point of the window. */
async function show(next: number | null, part: Point, at: Point): Promise<void> {
  zoom.value = next
  await nextTick()
  const box = frame.value
  if (!box || !canvas) return
  const { left, top } = box.getBoundingClientRect()
  box.scrollTo(part.x * canvas.offsetWidth - (at.x - left), part.y * canvas.offsetHeight - (at.y - top))
}
/** What was pressed comes to the middle; by the button: what is there stays. */
function turn(event?: MouseEvent): void {
  if (!fit.value || !canvas || (event && moved)) return
  void show(zoom.value ? null : closer(fit.value), under(event ? { x: event.clientX, y: event.clientY } : middle()), middle())
}

/* --- the mouse: what a finger does anyway --- */
let held: (Point & { left: number; top: number; scrolls: boolean }) | null = null
/** So the press that ends it is none, also where there is nothing to move. */
let moved = false
const moving = ref(false)
function onDown(event: PointerEvent): void {
  moved = false
  const box = frame.value
  // With Ctrl a Mac opens its menu, and never says that the button was let go.
  if (event.pointerType === 'mouse' && !event.button && !event.ctrlKey && box) held = { x: event.clientX, y: event.clientY, left: box.scrollLeft, top: box.scrollTop, scrolls: scrolls.value }
}
function onMove(event: PointerEvent): void {
  if (!held) return
  // Let go where nobody heard of it.
  if (!(event.buttons & 1)) return onUp()
  const [right, down] = [event.clientX - held.x, event.clientY - held.y]
  if (!moved) {
    if (Math.hypot(right, down) < 4) return
    moved = true
    moving.value = held.scrolls
    // Also where the pointer leaves the picture.
    if (held.scrolls) canvas?.setPointerCapture(event.pointerId)
  }
  if (held.scrolls) frame.value?.scrollTo(held.left - right, held.top - down)
}
function onUp(): void {
  held = null
  moving.value = false
}

/* --- two fingers --- */
let pinch: { apart: number; zoom: number; part: Point } | null = null
function fingers({ touches: [a, b] }: TouchEvent): Point & { apart: number } {
  return { x: (a!.clientX + b!.clientX) / 2, y: (a!.clientY + b!.clientY) / 2, apart: Math.hypot(a!.clientX - b!.clientX, a!.clientY - b!.clientY) || 1 }
}
function onTouch(event: TouchEvent): void {
  pinch = null
  const now = zoom.value ?? fit.value
  if (event.touches.length !== 2 || !now || !canvas) return
  // Else the browser moves it with the first of them, or enlarges the page.
  if (event.cancelable) event.preventDefault()
  const at = fingers(event)
  pinch = { apart: at.apart, zoom: now, part: under(at) }
}
function onPinch(event: TouchEvent): void {
  if (!pinch || event.touches.length !== 2 || !fit.value) return
  if (event.cancelable) event.preventDefault()
  const at = fingers(event)
  void show(pinched(fit.value, (pinch.zoom * at.apart) / pinch.apart), pinch.part, at)
}
/** Two fingers on a touchpad come as a wheel with Ctrl. */
function onWheel(event: WheelEvent): void {
  const now = zoom.value ?? fit.value
  if (!event.ctrlKey || !now || !fit.value || !canvas) return
  event.preventDefault()
  const at = { x: event.clientX, y: event.clientY }
  void show(pinched(fit.value, now * Math.exp(-Math.max(-25, Math.min(25, event.deltaY)) / 72)), under(at), at)
}

/* --- the keys, wherever in the dialog the focus is, and before it is there --- */
const FAR = 1e6
/** In parts of the window. */
const STEPS: Record<string, [right: number, down: number]> = { ArrowLeft: [-0.15, 0], ArrowRight: [0.15, 0], ArrowUp: [0, -0.15], ArrowDown: [0, 0.15], PageUp: [0, -0.9], PageDown: [0, 0.9], Home: [0, -FAR], End: [0, FAR] }
function onKey(event: KeyboardEvent): void {
  const [step, box] = [STEPS[event.key], frame.value]
  if (!step || !box || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
  event.preventDefault()
  box.scrollBy(step[0] * box.clientWidth, step[1] * box.clientHeight)
}
watch(open, (now) => (now ? document.addEventListener('keydown', onKey) : document.removeEventListener('keydown', onKey)), { immediate: true })
onBeforeUnmount(() => {
  sizes.disconnect()
  document.removeEventListener('keydown', onKey)
})
</script>

<template>
  <AppDialog v-model:open="open" :title="file.name" whole>
    <template #acts>
      <IconButton class="plain" :href="fileUrl(file.id)" :download="file.name" icon="download" :label="t('file.download.aria', { name: file.name })" />
      <IconButton class="plain" :icon="zoom ? 'smaller' : 'larger'" :label="zoom ? t('groupIcon.picture.smaller') : t('groupIcon.picture.larger')" @click="turn()" />
    </template>
    <div
      ref="frame"
      class="frame"
      :class="{ tall, near: zoom, moving }"
      :role="scrolls ? 'group' : undefined"
      :aria-label="scrolls ? file.name : undefined"
      :tabindex="scrolls ? 0 : undefined"
      @touchstart="onTouch"
      @touchmove="onPinch"
      @touchend="onTouch"
      @touchcancel="onTouch"
      @wheel="onWheel"
    >
      <StillPicture
        class="full"
        :load="() => pictureOf(file)"
        :side="4000"
        :label="file.name"
        :style="drawn && { width: `${drawn.width}px`, height: `${drawn.height}px` }"
        @click="turn"
        @pointerdown="onDown"
        @pointermove="onMove"
        @pointerup="onUp"
        @pointercancel="onUp"
        @drawn="onDrawn"
        @failed="open = false"
      />
    </div>
  </AppDialog>
</template>

<style scoped>
.frame {
  flex: 1;
  display: flex;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  /* One finger moves it; two are ours. */
  touch-action: pan-x pan-y;
}
.frame:focus-visible {
  outline-offset: -3px;
}
/* Its width must not hang on whether there is a bar. */
.frame.tall {
  scrollbar-gutter: stable;
}
/* In the middle, and where there is more of it than room from its first corner on. */
.full {
  flex: none;
  margin: auto;
  /* What is clear in a picture was made for paper. */
  background: var(--white);
  cursor: zoom-in;
  user-select: none;
}
.frame.near .full {
  cursor: grab;
}
.frame.moving .full {
  cursor: grabbing;
}
</style>
