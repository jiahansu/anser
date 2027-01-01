<script setup lang="ts">
/** Versions with their day and what each one changed: on the page "About", and after an update (NewsDialog.vue). */
import { t } from '../i18n/index.ts'
import { date } from '../lib/format.ts'
import type { Release } from '../lib/versions.ts'

defineProps<{ releases: Release[] }>()
</script>

<template>
  <ol class="releases">
    <li v-for="release in releases" :key="release.version">
      <h3>{{ t('about.version', { version: release.version }) }}</h3>
      <p class="small muted">{{ date(release.day) }}</p>
      <ul class="notes">
        <li v-for="note in release.notes" :key="note">{{ t(note) }}</li>
      </ul>
    </li>
  </ol>
</template>

<style scoped>
.releases > li + li {
  margin-top: 0.875rem;
  padding-top: 0.875rem;
  border-top: 1px solid var(--line);
}
h3 {
  font-size: 1rem;
}
.notes {
  margin-top: 0.375rem;
  padding-left: 1.25rem;
  list-style: disc;
}
.notes > li + li {
  margin-top: 0.25rem;
}
</style>
