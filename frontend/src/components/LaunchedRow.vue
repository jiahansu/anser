<script setup lang="ts">
/** An agent on a computer: who, in which folder, and how it is. What can be done with it stands behind it. */
import type { LaunchedAgent } from '../api/types.ts'
import { useNow } from '../lib/clock.ts'
import { standing } from '../lib/launch.ts'
import AppAvatar from './AppAvatar.vue'
import LaunchState from './LaunchState.vue'

defineProps<{ entry: LaunchedAgent }>()
const now = useNow()
</script>

<template>
  <div class="row">
    <AppAvatar :brand="entry.agent.brand" :worn="entry.agent.look" :size="40" />
    <div class="grow wrap">
      <strong>{{ entry.agent.name }}</strong> <span v-if="entry.folder" class="tiny muted">{{ entry.folder }}</span>
      <div><LaunchState :standing="standing(entry, now)" /></div>
    </div>
    <slot />
  </div>
</template>
