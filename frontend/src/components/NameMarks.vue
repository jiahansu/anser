<script setup lang="ts">
/** The names picked with an `@`, coloured over the message box: the box keeps its own text, so that without this layer nothing is
    missing. The same words in the same font break at the same places; where they do not, or while something is selected, it is not
    shown. No screen reader has it. */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Place } from '../lib/mentions.ts'

const props = defineProps<{ box: HTMLTextAreaElement; text: string; names: readonly Place[] }>()
const parts = computed(() => {
  // By turns what stands between, and a name. A last line without a word has its height, too: nothing else behind a last blank, it
  // would be on a line of its own.
  const text = props.text.endsWith('\n') ? `${props.text}\u{200b}` : props.text
  const ends = [0, ...props.names.flatMap(({ at, end }) => [at, end])]
  return ends.map((from, k) => text.slice(from, ends[k + 1]))
})
const pane = ref<HTMLElement>()
const words = ref<HTMLElement>()
const whole = ref<HTMLElement>()
const width = ref('')
const fits = ref(true)
/** The bar of a long text takes room from its lines. */
function measure(): void {
  const { box } = props
  width.value = `${box.clientWidth}px`
  void nextTick(() => {
    follow()
    const high = words.value?.offsetHeight ?? 0
    fits.value = Math.abs(Math.max(high, box.clientHeight) - box.scrollHeight) < 4 && lies()
  })
}
/** Cut into pieces a line that just fits may break elsewhere: each name has to lie where the same words in one piece have it. */
function lies(): boolean {
  const one = whole.value?.firstChild
  const drawn = words.value?.querySelectorAll('.called')
  const range = document.createRange()
  // Not in jsdom.
  if (!one || !drawn || !range.getClientRects) return true
  return props.names.every(({ at, end }, k) => {
    range.setStart(one, at)
    range.setEnd(one, end)
    const [a, b] = [range.getClientRects()[0], drawn[k]?.getClientRects()[0]]
    return !!a && !!b && Math.abs(a.left - b.left) < 2 && Math.abs(a.top - b.top) < 2
  })
}
/** Scrolled as the box is, not moved: the browser sets both on the same dots. It names whole ones alone, but the end may lie at half
    of one. */
function follow(): void {
  const { scrollTop, clientHeight, scrollHeight } = props.box
  if (pane.value) pane.value.scrollTop = scrollTop + clientHeight > scrollHeight - 1 ? scrollHeight : scrollTop
}
/** What is selected has the system's colours: on its ground ours could not be read. */
const ranged = ref(false)
const select = () => void (ranged.value = document.activeElement === props.box && props.box.selectionStart !== props.box.selectionEnd)
watch(() => props.text, () => void nextTick(measure))
let sizes: ResizeObserver | undefined
onMounted(() => {
  measure()
  props.box.addEventListener('scroll', follow, { passive: true })
  select()
  document.addEventListener('selectionchange', select)
  for (const type of ['focus', 'blur']) props.box.addEventListener(type, select)
  sizes = new ResizeObserver(measure)
  sizes.observe(props.box)
})
onBeforeUnmount(() => {
  props.box.removeEventListener('scroll', follow)
  document.removeEventListener('selectionchange', select)
  for (const type of ['focus', 'blur']) props.box.removeEventListener(type, select)
  sizes?.disconnect()
})
</script>

<template>
  <div ref="pane" class="marks" :class="{ off: !fits || ranged }" aria-hidden="true">
    <div ref="words" class="words" :style="{ width }">
      <template v-for="(part, k) in parts" :key="k"><span v-if="k % 2" class="called">{{ part }}</span><template v-else>{{ part }}</template></template>
    </div>
    <div ref="whole" class="words unseen" :style="{ width }">{{ parts.join('') }}</div>
  </div>
</template>

<style scoped>
.marks {
  position: absolute;
  inset: 1px;
  overflow: hidden;
  border-radius: inherit;
  color: transparent;
  pointer-events: none;
  user-select: none;
}
.marks.off,
.unseen {
  visibility: hidden;
}
.unseen {
  position: absolute;
  top: 0;
  left: 0;
}
/* As the browser sets the words of the box. */
.words {
  box-sizing: border-box;
  padding: var(--pad);
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: break-word;
}
/* WebKit on a phone leaves 3 px more at both sides of the words of a box. */
@supports (-webkit-touch-callout: none) {
  .words {
    border: solid transparent;
    border-width: 0 3px;
  }
}
/* No wider than in the box: no padding, no other weight. Its tint lies over the words and the caret. */
.called {
  border-radius: 4px;
  background: rgb(29 78 216 / 0.12);
  color: var(--blue);
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}
/* The colours are the system's: the words of the box have them already. */
@media (forced-colors: active) {
  .marks {
    display: none;
  }
}
</style>
