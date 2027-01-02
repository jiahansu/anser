<script setup lang="ts">
/** In the details of an agent: the computer of its user that can open it, how it is there, and the way to start or close it. */
import { computed, onMounted, ref, useId } from 'vue'
import { t } from '../i18n/index.ts'
import { useNow } from '../lib/clock.ts'
import { standing, windowOf } from '../lib/launch.ts'
import { closable, startable, useLaunching } from '../lib/launching.ts'
import { useLaunchers } from '../stores/launchers.ts'
import AnswerHere from './AnswerHere.vue'
import LaunchState from './LaunchState.vue'
import MoreMenu from './MoreMenu.vue'

const props = defineProps<{ aid: string }>()
const launchers = useLaunchers()
const now = useNow()
const { busy, failed, start, menu } = useLaunching()
onMounted(() => void (launchers.all ?? launchers.load().catch(() => {})))
const there = computed(() => launchers.holder(props.aid))
const how = computed(() => there.value && standing(there.value.entry, now.value))
const open = ref(false)
const panel = useId()
</script>

<template>
  <div v-if="there && how" class="has-acts">
    <div class="wrap">
      <div class="tiny muted">{{ t('computer.tab') }}</div>
      <RouterLink :to="`/computers/${there.launcher.id}`" class="link-btn wrap">{{ there.launcher.name }}</RouterLink>
      <!-- That it waits for messages stands above. -->
      <div v-if="how.kind !== 'back'" class="how"><LaunchState v-model:open="open" :standing="how" :panel="panel" /></div>
      <AnswerHere v-if="how.waits && open" :id="panel" :what="windowOf(there.entry)" :brand="there.entry.agent.brand" :waits="how.waits" />
      <p v-if="failed.get(aid)" class="error small" role="alert">{{ failed.get(aid) }}</p>
    </div>
    <button v-if="startable(there.launcher, there.entry)" type="button" class="btn" :disabled="busy.has(aid)" :aria-label="t('computer.page.startAria', { name: there.entry.agent.name })" @click="start(there.launcher, there.entry, $event)">
      {{ t('computer.page.start') }}
    </button>
    <MoreMenu v-else-if="closable(there.launcher, there.entry)" :label="t('common.action.more', { name: there.entry.agent.name })" :items="menu(there.launcher, there.entry)" />
  </div>
</template>

<style scoped>
/* The line of the state opens by a press anywhere on it. */
.how {
  position: relative;
}
</style>
