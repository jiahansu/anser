<script setup lang="ts">
/** A computer went down with agents on it: one press brings back those that are chosen. Then how far each of them is. */
import { computed, reactive, ref, useId, watch } from 'vue'
import type { CutOffOut, LaunchedAgent } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { useNow } from '../lib/clock.ts'
import { isBusy, standing } from '../lib/launch.ts'
import ActionRow from './ActionRow.ts'
import AnswerHere from './AnswerHere.vue'
import AppAvatar from './AppAvatar.vue'
import ComputerTile from './ComputerTile.vue'
import FoldBox from './FoldBox.vue'
import LaunchState from './LaunchState.vue'

const props = defineProps<{ cut: CutOffOut; busy?: boolean; error?: string }>()
defineEmits<{ restore: [ids: string[]]; letGo: [ids: string[]]; takeBack: [] }>()
const now = useNow()
/** What the user has changed; the rest as the computer told it. */
const picked = reactive(new Map<string, boolean>())
const unfolded = ref(false)
/** Of those that wait for an answer: how to give it is shown. */
const shown = reactive(new Set<string>())
const self = useId()
watch(
  () => props.cut.launcher.id,
  () => picked.clear(),
)
const how = (entry: LaunchedAgent) => standing(entry, now.value, 'computer.state.back')
const back = (entry: LaunchedAgent) => how(entry).kind === 'back'
/** Can be asked for: not there, and not on its way. Open and only late is not asked for again: it is there. */
const open = (entry: LaunchedAgent) => entry.state !== 'open' && !isBusy(entry.run)
const isPicked = (entry: LaunchedAgent, usual: boolean) => open(entry) && (picked.get(entry.agent.id) ?? usual)
const wanted = computed(() => [...props.cut.agents.filter((entry) => isPicked(entry, true)), ...props.cut.closed.filter((entry) => isPicked(entry, false))].map(({ agent }) => agent.id))
const missing = computed(() => props.cut.agents.filter((entry) => !back(entry)).length)
/** Pressed: from now on it is about how far they are. */
const begun = computed(() => props.cut.agents.some(({ run }) => run))
const queued = computed(() => [...props.cut.agents, ...props.cut.closed].some(({ run }) => run?.state === 'asked'))
const moving = computed(() => [...props.cut.agents, ...props.cut.closed].some(({ run }) => isBusy(run)))
const groups = computed(() => [
  { usual: true, entries: props.cut.agents },
  { usual: false, entries: props.cut.closed },
])
const name = computed(() => props.cut.launcher.name)
</script>

<template>
  <div class="stack">
    <div class="row">
      <ComputerTile />
      <div class="grow wrap">
        <strong>{{ name }}</strong>
        <div class="small muted" role="status">{{ begun ? t('computer.cut.progress', { done: cut.agents.length - missing, all: cut.agents.length }) : t('computer.cut.count', { n: missing }) }}</div>
      </div>
    </div>
    <template v-for="{ usual, entries } in groups" :key="`${usual}`">
      <component :is="usual ? 'div' : FoldBox" v-if="entries.length" v-bind="usual ? {} : { label: t('computer.cut.closed', { n: entries.length }), open: unfolded }" @update:open="unfolded = $event">
        <ul :aria-label="usual ? t('computer.cut.choose') : t('computer.cut.closed', { n: entries.length })">
          <li v-for="entry in entries" :key="entry.agent.id">
            <component :is="open(entry) ? 'label' : 'div'" class="pick">
              <input v-if="open(entry)" type="checkbox" :checked="isPicked(entry, usual)" @change="picked.set(entry.agent.id, ($event.target as HTMLInputElement).checked)" />
              <span v-else-if="entries.some(open)" class="done" aria-hidden="true" />
              <AppAvatar :brand="entry.agent.brand" :worn="entry.agent.look" :size="34" />
              <span class="grow wrap">
                <strong>{{ entry.agent.name }}</strong> <span v-if="entry.folder" class="tiny muted">{{ entry.folder }}</span>
                <span v-if="entry.run || entry.state === 'open'" class="how"><LaunchState :open="shown.has(entry.agent.id)" :standing="how(entry)" :panel="`${self}-${entry.agent.id}`" @update:open="(now) => (now ? shown.add(entry.agent.id) : shown.delete(entry.agent.id))" /></span>
              </span>
            </component>
            <AnswerHere v-if="how(entry).waits && shown.has(entry.agent.id)" :id="`${self}-${entry.agent.id}`" :what="entry.agent.id" :brand="entry.agent.brand" :waits="how(entry).waits!" />
          </li>
        </ul>
      </component>
    </template>
    <p v-if="error" class="error small" role="alert">{{ error }}</p>
    <ActionRow v-if="!moving" decision>
      <button type="button" class="btn" :disabled="busy" :aria-label="t('computer.cut.letGoAria', { computer: name })" @click="$emit('letGo', cut.agents.map(({ agent }) => agent.id))">{{ t('computer.cut.letGo') }}</button>
      <button type="button" class="btn primary" :disabled="busy || !wanted.length" :aria-label="wanted.length ? t('computer.cut.restoreAria', { computer: name, n: wanted.length }) : undefined" @click="$emit('restore', wanted)">
        {{ wanted.length ? t('computer.cut.restore', { n: wanted.length }) : t('computer.cut.restoreNone') }}
      </button>
    </ActionRow>
    <button v-else-if="queued" type="button" class="btn" :disabled="busy" @click="$emit('takeBack')">{{ t('computer.cut.takeBack') }}</button>
  </div>
</template>

<style scoped>
ul {
  margin: 0;
  padding: 0;
  list-style: none;
}
.pick {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.625rem;
  min-height: 2.75rem;
  padding: 0.25rem 0;
}
label.pick {
  cursor: pointer;
}
/* Large text on a small screen: the words below the picture. */
.pick {
  flex-wrap: wrap;
}
.pick > .grow {
  flex: 1 1 8rem;
}
.pick input,
.done {
  flex: none;
  width: 1.375rem;
  height: 1.375rem;
  margin: 0;
  accent-color: var(--navy);
}
.how {
  display: block;
}
</style>
