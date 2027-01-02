<script setup lang="ts">
/** A new agent on its way: it has a name, and no id until it has joined. */
import { computed, ref, useId } from 'vue'
import type { LaunchedNew } from '../api/types.ts'
import { useNow } from '../lib/clock.ts'
import { runStanding } from '../lib/launch.ts'
import AnswerHere from './AnswerHere.vue'
import AppAvatar from './AppAvatar.vue'
import LaunchState from './LaunchState.vue'

const props = defineProps<{ one: LaunchedNew }>()
const now = useNow()
const open = ref(false)
const panel = useId()
const how = computed(() => runStanding(props.one.run, now.value))
</script>

<template>
  <div>
    <div class="row whole">
      <AppAvatar :brand="one.cli" :size="40" />
      <div class="grow wrap">
        <strong>{{ one.name }}</strong> <span v-if="one.folder" class="tiny muted">{{ one.folder }}</span>
        <div v-if="how"><LaunchState v-model:open="open" :standing="how" :panel="panel" /></div>
      </div>
    </div>
    <AnswerHere v-if="how?.waits && open" :id="panel" :what="one.run.id" :brand="one.cli" :waits="how.waits" />
  </div>
</template>

<style scoped>
.whole {
  position: relative;
}
</style>
