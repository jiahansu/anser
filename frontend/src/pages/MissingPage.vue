<script setup lang="ts">
import PaneHeader from '../components/PaneHeader.vue'
import { t } from '../i18n/index.ts'
</script>

<template>
  <PaneHeader top :title="t('shell.title.missing')" />
  <div class="pane-body paper pad">
    <div class="column">
      <div class="card">
        <p>{{ t('shell.missing.text') }}</p>
        <RouterLink to="/chats" class="btn">{{ t('shell.missing.back') }}</RouterLink>
      </div>
    </div>
  </div>
</template>
