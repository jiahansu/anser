<script setup lang="ts">
/** Admins: how a CLI that can do it runs without a session, from its key to its first run. The steps are of
    `ConnectBrand.standing_steps`; the first one, its key, is the form above it on the page. */
import { I18nT } from 'vue-i18n'
import type { ConnectBrand } from '../api/types.ts'
import { brandName, stepTitle } from '../i18n/connect.ts'
import { t } from '../i18n/index.ts'
import SetupStep from './SetupStep.vue'

defineProps<{ item: ConnectBrand; server: string }>()

/** Hermes in Docker: its command line, and what makes its container read a changed file of secrets. */
const IN_DOCKER = 'docker exec -it CONTAINER hermes'
const UP = 'docker compose up -d'
</script>

<template>
  <div class="stack">
    <p class="small muted">{{ t('standing.steps.untried', { name: brandName(item) }) }}</p>
    <I18nT keypath="connect.hermes.docker" tag="p" class="names" scope="global">
      <template #home><code>~/.hermes</code></template>
      <template #command><code>hermes</code></template>
      <template #docker
        ><code>{{ IN_DOCKER }}</code></template
      >
      <template #name><code>CONTAINER</code></template>
      <template #envFile><code>env_file</code></template>
      <template #up
        ><code>{{ UP }}</code></template
      >
    </I18nT>
    <ol>
      <li v-for="step in item.standing_steps" :key="step.kind">
        <p v-if="step.kind === 'hermes_key'" class="wrap">{{ stepTitle(step) }}</p>
        <template v-else>
          <!-- What has to stand before the job is started, before the command that starts it. -->
          <I18nT v-if="step.kind === 'hermes_start'" keypath="connect.hermes.guard" tag="p" class="names guard" scope="global">
            <template #server
              ><code>{{ server }}</code></template
            >
            <template #read><code>read_file</code></template>
            <template #search><code>search_files</code></template>
            <template #files><code>file</code></template>
          </I18nT>
          <SetupStep :step="step" />
        </template>
      </li>
    </ol>
    <p>{{ t('connect.hermes.rights') }}</p>
    <p>{{ t('standing.steps.limit', { sources: t('standing.sources.action') }) }}</p>
  </div>
</template>

<style scoped>
ol {
  display: flex;
  flex-direction: column;
  gap: 1.125rem;
  padding-left: 1.5rem;
  list-style: decimal;
}
li::marker {
  color: var(--navy);
  font-weight: 700;
}
.guard {
  margin-bottom: 0.875rem;
}
.names code {
  overflow-wrap: anywhere;
}
</style>
