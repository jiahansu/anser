<script setup lang="ts">
/** Which square of a picture is taken: pushed with a finger, the mouse or the arrow keys, enlarged with two fingers, the
    wheel, the slider or + and -. Beside it the tile in its real sizes. `round`: an agent's. A tap brings a place to the middle: nobody has to drag. */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue'
import { t, tCode } from '../i18n/index.ts'
import { draw, enlarge, fromSlider, part, push, settle, SIDE, toSlider, type Source, type View } from '../lib/cutting.ts'
import IconButton from './IconButton.vue'

const view = defineModel<View>({ required: true })
const props = defineProps<{ source: Source; round?: boolean }>()
const id = useId()

/** Pixels of the large drawing: sharp at its largest on the usual dense screens. */
const LARGE = 640
/** Where the tile is shown: lists and details, and the head of a chat or a message. */
const TILES = [46, 36]
const frame = ref<HTMLElement>()
const large = ref<HTMLCanvasElement>()
const small = ref<HTMLCanvasElement[]>([])
const density = Math.ceil(window.devicePixelRatio || 1)

let waiting = 0
/** The small ones from the square that is sent, as every list shows them. */
const square = document.createElement('canvas')
square.width = square.height = SIDE
function paint(): void {
  waiting = 0
  if (!large.value) return
  draw(large.value, props.source, view.value)
  draw(square, props.source, view.value)
  for (const tile of small.value) {
    const context = tile.getContext('2d')
    if (!context) continue
    context.imageSmoothingQuality = 'high'
    context.drawImage(square, 0, 0, tile.width, tile.height)
  }
}
/** Once per picture of the screen, however many events come. */
const repaint = () => (waiting ||= requestAnimationFrame(paint))
onMounted(paint)
onBeforeUnmount(() => {
  cancelAnimationFrame(waiting)
  clearTimeout(speaking)
})
watch([view, () => props.source], repaint)

/** For whoever does not see it: what became of the last keys and buttons, once they rest. Taken away first, so that the same
    sentence is read again. The slider says its value itself. */
const said = shallowRef<(() => string) | null>(null)
let speaking = 0
function say(sentence: () => string): void {
  said.value = null
  clearTimeout(speaking)
  speaking = window.setTimeout(() => (said.value = sentence), 400)
}
/** `end`: what is said first when this changes nothing. */
function change(next: View, end: () => string): void {
  const now = view.value
  const still = next.x === now.x && next.y === now.y && next.zoom === now.zoom
  view.value = next
  const [seen, percent] = [part(props.source, next), Math.round(next.zoom * 100)]
  const place = () => tCode('groupIcon.picture.seen', seen, { percent }) ?? ''
  say(still ? () => t('common.sentences', { first: end(), second: place() }) : place)
}

/* --- fingers and mouse --- */

interface Point {
  x: number
  y: number
}
/** In parts of the square's side, from its middle. */
function place(event: MouseEvent): Point {
  const box = frame.value!.getBoundingClientRect()
  return { x: (event.clientX - box.left) / box.width - 0.5, y: (event.clientY - box.top) / box.height - 0.5 }
}
const down = new Map<number, Point>()
/** Until the last finger is up: did it stay a tap? */
let tapping = false
let begun: Point = { x: 0, y: 0 }

function onDown(event: PointerEvent): void {
  if (event.button) return
  frame.value!.setPointerCapture(event.pointerId)
  tapping = !down.size
  begun = place(event)
  down.set(event.pointerId, begun)
}
function onMove(event: PointerEvent): void {
  const was = down.get(event.pointerId)
  if (!was) return
  const now = place(event)
  // A finger is never quite still.
  if (tapping && Math.hypot(now.x - begun.x, now.y - begun.y) < 0.025) return
  tapping = false
  const other = [...down].find(([pointer]) => pointer !== event.pointerId)?.[1]
  down.set(event.pointerId, now)
  if (!other) {
    view.value = push(props.source, view.value, now.x - was.x, now.y - was.y)
    return
  }
  const middle = (point: Point) => ({ x: (point.x + other.x) / 2, y: (point.y + other.y) / 2 })
  const apart = (point: Point) => Math.max(0.01, Math.hypot(point.x - other.x, point.y - other.y))
  const [from, to] = [middle(was), middle(now)]
  const pushed = push(props.source, view.value, to.x - from.x, to.y - from.y)
  view.value = enlarge(props.source, pushed, apart(now) / apart(was), to.x, to.y)
}
function onUp(event: PointerEvent): void {
  if (!down.delete(event.pointerId) || !tapping || event.type !== 'pointerup') return
  tapping = false
  view.value = push(props.source, view.value, -begun.x, -begun.y)
}
function onWheel(event: WheelEvent): void {
  const { x, y } = place(event)
  // A line of a mouse that counts lines is about 16 px. A pinch on a touchpad comes as a wheel with small steps.
  const steps = event.deltaY * (event.deltaMode ? 16 : 1) * (event.ctrlKey ? 4 : 1)
  view.value = enlarge(props.source, view.value, Math.exp(-Math.max(-200, Math.min(200, steps)) / 500), x, y)
}

/* --- keys, buttons, slider --- */

const STEP = 0.05
const PUSH: Record<string, [number, number]> = { ArrowLeft: [-STEP, 0], ArrowRight: [STEP, 0], ArrowUp: [0, -STEP], ArrowDown: [0, STEP] }
const NEARER: Record<string, number> = { '+': 1.15, '=': 1.15, '-': 1 / 1.15, _: 1 / 1.15 }
function onKey(event: KeyboardEvent): void {
  // Those with one of these belong to the browser: Ctrl and + is its own zoom.
  if (event.ctrlKey || event.metaKey || event.altKey) return
  const to = PUSH[event.key]
  const by = NEARER[event.key]
  if (to) change(push(props.source, view.value, ...to), () => t('groupIcon.picture.edge'))
  else if (by) near(by)
  else return
  event.preventDefault()
}
const near = (by: number) => change(enlarge(props.source, view.value, by), () => t(by > 1 ? 'groupIcon.picture.largest' : 'groupIcon.picture.smallest'))
const slider = computed({
  get: () => toSlider(props.source, view.value.zoom),
  set: (value: number) => (view.value = settle(props.source, { ...view.value, zoom: fromSlider(props.source, value) })),
})
const percent = computed(() => t('common.percent', { percent: Math.round(view.value.zoom * 100) }))
</script>

<template>
  <div class="cutter" :class="{ round }">
    <div class="look">
      <div
        ref="frame"
        class="frame"
        role="application"
        tabindex="0"
        autofocus
        :aria-label="t('groupIcon.picture.frame')"
        :aria-describedby="`${id}-keys`"
        @pointerdown="onDown"
        @pointermove="onMove"
        @pointerup="onUp"
        @pointercancel="onUp"
        @lostpointercapture="onUp"
        @wheel.prevent="onWheel"
        @keydown="onKey"
      >
        <canvas ref="large" :width="LARGE" :height="LARGE" />
      </div>
      <p class="sr-only" role="status">{{ said?.() }}</p>
      <div class="tiles">
        <canvas v-for="side in TILES" :key="side" ref="small" :width="side * density" :height="side * density" :style="{ '--side': `${side / 16}rem` }" />
      </div>
    </div>
    <p :id="`${id}-keys`" hidden>{{ t('groupIcon.picture.keys') }}</p>
    <div class="zoom">
      <IconButton icon="minus" :label="t('groupIcon.picture.smaller')" @click="near(1 / 1.25)" />
      <input v-model.number="slider" type="range" min="0" max="100" step="any" :aria-label="t('groupIcon.picture.zoom')" :aria-valuetext="percent" />
      <IconButton icon="plus" :label="t('groupIcon.picture.larger')" @click="near(1.25)" />
    </div>
  </div>
</template>

<style scoped>
.cutter {
  --corner: 30.4%;
  container-type: inline-size;
  /* Holds the `.sr-only` in it. */
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
}
.cutter.round {
  --corner: 50%;
}
.look {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.75rem;
}
.frame {
  position: relative;
  flex: none;
  box-sizing: border-box;
  /* All of it stands above the buttons, also in a low window: 11rem are the dialog's margins, its heading and its buttons.
     The rest is seen without scrolling where that leaves a square of 10rem. */
  --rest: 18rem;
  --most: min(17.5rem, max(8rem, min(10rem, 100cqh - 11rem), 100cqh - var(--rest)));
  width: min(100%, var(--most));
  aspect-ratio: 1;
  border-radius: 6px;
  overflow: hidden;
  /* A finger here moves the picture, not the page. */
  touch-action: none;
  user-select: none;
  cursor: grab;
}
.frame:active {
  cursor: grabbing;
}
.frame canvas {
  display: block;
  width: 100%;
  height: 100%;
}
/* The tile inside the square: what the corners lose is still seen, darker. */
.frame::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: var(--corner);
  box-shadow: 0 0 0 6rem rgb(19 41 75 / 0.55);
  pointer-events: none;
}
.tiles {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.75rem;
}
.tiles canvas {
  width: var(--side);
  height: var(--side);
  border-radius: var(--corner);
  /* As on the tile itself: a white picture on the white dialog. */
  outline: 1px solid rgb(19 41 75 / 0.14);
  outline-offset: -1px;
}
.zoom {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.zoom input {
  flex: 1;
  min-width: 0;
  height: 2.75rem;
  margin: 0;
  accent-color: var(--navy);
}
/* Large text on a small screen: the slider above its two buttons, in equal shares. */
@container (width < 12rem) {
  .zoom {
    flex-wrap: wrap;
  }
  .zoom .btn {
    flex: 1 1 0;
    min-width: 0;
  }
  .zoom input {
    order: -1;
    flex: 1 0 100%;
  }
}
@container (width >= 17rem) {
  .look {
    flex-direction: row;
    justify-content: center;
    align-items: flex-start;
    gap: 1rem;
  }
  .frame {
    --rest: 14.5rem;
    flex: 0 1 var(--most);
    width: auto;
  }
  .tiles {
    flex: none;
    flex-direction: column;
  }
}
/* A low window, such as a phone that lies: everything else stands beside the square, or it would be out of sight. */
@container dialog (height < 36rem) and (width >= 29.5rem) {
  .cutter {
    display: grid;
    grid-template: repeat(2, auto) 1fr / auto minmax(0, 1fr);
    align-items: start;
    gap: 0.375rem 1rem;
  }
  .look {
    display: contents;
  }
  .frame {
    grid-area: 1 / 1 / -1 / 2;
    --rest: 11rem;
    width: min(13.5rem, var(--most));
  }
  .cutter > *,
  .tiles {
    grid-column: 2;
  }
  .tiles {
    flex-direction: row;
    justify-content: flex-start;
  }
}
@media (forced-colors: active) {
  .frame {
    outline: 1px solid CanvasText;
  }
  .frame:focus-visible {
    outline: 3px solid Highlight;
  }
}
</style>
