<script setup lang="ts">
/** A session that runs and was agreed to: its line, to be pasted there by hand. Had at once, for Safari copies only what is there
    at the press. */
import { onMounted, ref } from 'vue'
import { api } from '../api/index.ts'
import { t } from '../i18n/index.ts'
import { useAgain } from '../lib/again.ts'
import CopyButton from './CopyButton.vue'

const props = defineProps<{ invite: string; id: string; name: string }>()
const line = ref('')
const { later } = useAgain(() => void load())

async function load(): Promise<void> {
  try {
    line.value = (await api.inviteLine(props.invite, props.id)).line
  } catch {
    later()
  }
}
onMounted(load)
</script>

<template>
  <CopyButton :text="line" :what="t('todo.invites.line', { name })" :disabled="!line" />
</template>
