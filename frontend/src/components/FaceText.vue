<script setup lang="ts">
/** A sentence with the faces of the people it names (`lib/faces.ts`). The names are read out, the faces are not. */
import { computed } from 'vue'
import { pieces, type Face } from '../lib/faces.ts'
import AppAvatar from './AppAvatar.vue'

const props = withDefaults(defineProps<{ say: (faces: Face[]) => string; size?: number }>(), { size: 16 })
const parts = computed(() => {
  const faces: Face[] = []
  const text = props.say(faces)
  return pieces(text, faces)
})
</script>

<template>
  <template v-for="(part, i) in parts" :key="i"
    ><span v-if="part.face" class="faced" :class="{ whole: part.whole }"><AppAvatar :user="part.face" :size="size" />{{ part.first }}</span
    ><template v-else>{{ part.first }}</template
    >{{ part.rest }}</template
  >
</template>

<style scoped>
.faced {
  white-space: nowrap;
}
/* A whole word has no letter behind it to stay with: wider than its line, it may break. */
.faced.whole {
  display: inline-block;
  max-width: 100%;
  white-space: inherit;
  overflow-wrap: anywhere;
}
.faced > .avatar {
  display: inline-flex;
  margin-inline-end: 0.25em;
  /* Its middle on that of the letters, whatever its size: the browser's own middle is that of small Latin ones. */
  vertical-align: middle;
  position: relative;
  top: -0.1em;
}
</style>
