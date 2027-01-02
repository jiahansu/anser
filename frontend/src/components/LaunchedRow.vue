<script setup lang="ts">
/** An agent on a computer: who, in which folder, and how it is. What can be done with it stands behind it. */
import { computed, ref, useId } from 'vue'
import type { LaunchedAgent } from '../api/types.ts'
import { tCode } from '../i18n/index.ts'
import { useNow } from '../lib/clock.ts'
import { standing, windowOf } from '../lib/launch.ts'
import AnswerHere from './AnswerHere.vue'
import AppAvatar from './AppAvatar.vue'
import LaunchState from './LaunchState.vue'

const props = defineProps<{ entry: LaunchedAgent }>()
const now = useNow()
const open = ref(false)
const panel = useId()
const how = computed(() => standing(props.entry, now.value))
</script>

<template>
  <div class="row whole">
    <AppAvatar :brand="entry.agent.brand" :worn="entry.agent.look" :size="40" />
    <div class="grow wrap">
      <strong>{{ entry.agent.name }}</strong> <span v-if="entry.folder" class="tiny muted">{{ entry.folder }}</span>
      <div><LaunchState v-model:open="open" :standing="how" :panel="panel" /></div>
      <div v-if="entry.barred" class="tiny muted">{{ tCode('computer.error', entry.barred) }}</div>
    </div>
    <slot />
  </div>
  <AnswerHere v-if="how.waits && open" :id="panel" class="full" :what="windowOf(entry)" :brand="entry.agent.brand" :waits="how.waits" />
</template>

<style scoped>
/* The line that opens takes presses anywhere on it, but for its menu. */
.whole {
  position: relative;
}
.whole > :deep(.more) {
  position: relative;
  z-index: 1;
}
</style>
