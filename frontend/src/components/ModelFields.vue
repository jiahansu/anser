<script setup lang="ts">
/** Model and effort of a CLI on a computer, from what that computer named. Empty: as set there. */
import { computed, watch } from 'vue'
import type { LauncherCli } from '../api/types.ts'
import { t } from '../i18n/index.ts'

const model = defineModel<string>('model', { required: true })
const effort = defineModel<string>('effort', { required: true })
const props = defineProps<{ cli?: LauncherCli }>()
const models = computed(() => ({ newer: props.cli?.models.filter(({ older }) => !older) ?? [], older: props.cli?.models.filter(({ older }) => older) ?? [] }))
const efforts = computed(() => (model.value ? props.cli?.models.find(({ id }) => id === model.value)?.efforts : props.cli?.default_efforts) ?? [])
watch(
  () => props.cli,
  (now) => now && !now.models.some(({ id }) => id === model.value) && (model.value = ''),
)
watch(efforts, (now) => !props.cli || now.includes(effort.value) || (effort.value = ''))
</script>

<template>
  <div v-if="cli?.models.length || efforts.length" class="pair-of">
    <label v-if="cli?.models.length" class="field"
      >{{ t('computer.launch.model') }}<select v-model="model" class="input">
        <option value="">{{ t('computer.launch.asSet') }}</option>
        <option v-for="one in models.newer" :key="one.id" :value="one.id">{{ one.label }}</option>
        <optgroup v-if="models.older.length" :label="t('computer.launch.older')">
          <option v-for="one in models.older" :key="one.id" :value="one.id">{{ one.label }}</option>
        </optgroup>
      </select></label
    >
    <label v-if="efforts.length" class="field"
      >{{ t('computer.launch.effort') }}<select v-model="effort" class="input">
        <option value="">{{ t('computer.launch.asSet') }}</option>
        <option v-for="one in efforts" :key="one" :value="one">{{ one }}</option>
      </select></label
    >
  </div>
</template>

<style scoped>
.pair-of {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(9rem, 100%), 1fr));
  gap: 0.875rem;
}
</style>
