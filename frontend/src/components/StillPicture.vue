<script setup lang="ts">
/** A picture without movement, read only once it is on the screen. */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useAgain } from '../lib/again.ts'
import { Away, drawStill } from '../lib/pictures.ts'

const props = defineProps<{
  load: () => Promise<Blob>
  /** At most as many pixels as a square of this side has. */
  side: number
  /** What it is. Without: decoration beside its name. */
  label?: string
}>()
/** `failed`: it is none that can be drawn. One that did not come is asked for again. */
const emit = defineEmits<{ drawn: [canvas: HTMLCanvasElement]; failed: [] }>()
const canvas = ref<HTMLCanvasElement>()
let seen: IntersectionObserver | undefined
const { later } = useAgain(() => seen?.observe(canvas.value!))

async function draw(): Promise<void> {
  try {
    const blob = await props.load()
    if (!canvas.value) return
    await drawStill(canvas.value, blob, props.side)
    if (canvas.value) emit('drawn', canvas.value)
  } catch (error) {
    if (!(error instanceof Away)) emit('failed')
    else if (canvas.value) later()
  }
}

onMounted(() => {
  seen = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return
    seen?.disconnect()
    void draw()
  })
  seen.observe(canvas.value!)
})
onBeforeUnmount(() => seen?.disconnect())
</script>

<template>
  <canvas ref="canvas" width="1" height="1" :role="label ? 'img' : undefined" :aria-label="label" :aria-hidden="label ? undefined : 'true'" />
</template>
