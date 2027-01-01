<script setup lang="ts">
/** The names picked with an `@`, coloured over the message box: the box keeps its own text, so that without this layer nothing is
    missing. The same words in the same font break at the same places; where they do not, it is not shown. No screen reader has it. */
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
const width = ref('')
const fits = ref(true)
/** The bar of a long text takes room from its lines. */
function measure(): void {
  const { box } = props
  width.value = `${box.clientWidth}px`
  void nextTick(() => {
    follow()
    const high = words.value?.offsetHeight ?? 0
    fits.value = Math.abs(Math.max(high, box.clientHeight) - box.scrollHeight) < 4
  })
}
/** Scrolled as the box is, not moved: the browser sets both on the same dots. It names whole ones alone, but the end may lie at half
    of one. */
function follow(): void {
  const { scrollTop, clientHeight, scrollHeight } = props.box
  if (pane.value) pane.value.scrollTop = scrollTop + clientHeight > scrollHeight - 1 ? scrollHeight : scrollTop
}
watch(() => props.text, () => void nextTick(measure))
let sizes: ResizeObserver | undefined
onMounted(() => {
  measure()
  props.box.addEventListener('scroll', follow, { passive: true })
  sizes = new ResizeObserver(measure)
  sizes.observe(props.box)
})
onBeforeUnmount(() => {
  props.box.removeEventListener('scroll', follow)
  sizes?.disconnect()
})
</script>

<template>
  <div ref="pane" class="marks" :class="{ off: !fits }" aria-hidden="true">
    <div ref="words" class="words" :style="{ width }">
      <template v-for="(part, k) in parts" :key="k"><span v-if="k % 2" class="called">{{ part }}</span><template v-else>{{ part }}</template></template>
    </div>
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
.marks.off {
  visibility: hidden;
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
