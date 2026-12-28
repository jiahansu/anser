<script setup lang="ts">
import { t } from '../i18n/index.ts'
import AppIcon from './AppIcon.vue'
</script>

<template>
  <span class="tag gold"><AppIcon name="crown" :size="14" :weight="2.4" />{{ t('common.label.lead') }}</span>
</template>
