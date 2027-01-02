<script setup lang="ts">
/** Remote Control for a new agent. Off on the computer: nothing here turns it on. */
import { computed } from 'vue'
import type { LauncherOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'

const on = defineModel<boolean>({ required: true })
const props = defineProps<{ computer: LauncherOut | null }>()
const off = computed(() => props.computer?.settings.remote_control === false)
const checked = computed({ get: () => on.value && !off.value, set: (now) => (on.value = now) })
</script>

<template>
  <label class="check"
    ><input v-model="checked" type="checkbox" :disabled="off" /><span
      >{{ t('computer.launch.remote') }}<span v-if="off" class="why tiny muted">{{ t('computer.newWhy.off') }}</span></span
    ></label
  >
</template>

<style scoped>
.why {
  display: block;
}
</style>
