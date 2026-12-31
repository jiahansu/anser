<script setup lang="ts">
/** What could not be read, and beside it the way to try again. */
import { t } from '../i18n/index.ts'
import IconButton from './IconButton.vue'

defineProps<{ text: string; disabled?: boolean }>()
defineEmits<{ retry: [] }>()
</script>

<template>
  <div class="beside told">
    <p class="error grow" role="alert">{{ text }}</p>
    <IconButton icon="refresh" :label="t('common.action.retry')" :disabled="disabled" @click="$emit('retry')" />
  </div>
</template>
