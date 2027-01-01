<script setup lang="ts">
/** A session that runs and was agreed to: its line, to be pasted there by hand. Had at once, for Safari copies only what is there
    at the press. */
import { onMounted, ref, shallowRef, watch } from 'vue'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import { t } from '../i18n/index.ts'
import { useAgain } from '../lib/again.ts'
import CopyButton from './CopyButton.vue'
import FailedNote from './FailedNote.vue'

const props = defineProps<{ invite: string; id: string; name: string }>()
/** `had`: what stood here until now goes. */
const emit = defineEmits<{ had: [] }>()
const line = ref('')
const failure = shallowRef<unknown>()
const { later } = useAgain(() => void load())

async function load(): Promise<void> {
  try {
    line.value = (await api.inviteLine(props.invite, props.id)).line
  } catch (reason) {
    failure.value = reason
    later()
  }
}
watch(line, () => emit('had'))
onMounted(load)
</script>

<template>
  <FailedNote v-if="!line && failure" class="full" :text="errorText(failure)" @retry="load" />
  <CopyButton v-else :text="line" :what="t('todo.invites.line', { name })" :disabled="!line" />
</template>
