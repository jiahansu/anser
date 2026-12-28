<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { errorText } from '../api/client.ts'
import { t } from '../i18n/index.ts'
import ActionRow from './ActionRow.ts'
import AppDialog from './AppDialog.vue'

const open = defineModel<boolean>('open', { required: true })
/** `blocked`: nothing is chosen yet, so there is nothing to confirm. `keep`: the way back in words of its own, where the
    action's name begins with "cancel" in one of the languages. */
const props = defineProps<{ title: string; action: string; keep?: string; danger?: boolean; blocked?: boolean; run: () => Promise<unknown> }>()
/** `done`: closed after `run` went through, and off the screen: the moment to move the focus.
    `closed`: off the screen however it went, after `done`: for an opener that `run` may take away even when it fails. */
const emit = defineEmits<{ done: []; closed: [] }>()
const busy = ref(false)
/** Why `run` failed; worded when shown, so that the sentence is in the language in use. */
const failure = shallowRef<{ reason: unknown } | null>(null)
const error = computed(() => (failure.value ? errorText(failure.value.reason) : ''))
let succeeded = false
watch(open, (now) => {
  failure.value = null
  if (now) succeeded = false
})
function onClosed(): void {
  if (succeeded) emit('done')
  succeeded = false
  emit('closed')
}

async function confirm(): Promise<void> {
  if (busy.value || props.blocked) return
  busy.value = true
  failure.value = null
  try {
    await props.run()
    succeeded = true
    open.value = false
  } catch (reason) {
    failure.value = { reason }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AppDialog v-model:open="open" :title="title" @closed="onClosed">
    <slot />
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <ActionRow decision>
      <button type="button" class="btn" @click="open = false">{{ keep ?? t('common.action.cancel') }}</button>
      <button type="button" class="btn" :class="danger ? 'danger solid' : 'primary'" :disabled="busy || blocked" @click="confirm">
        {{ action }}
      </button>
    </ActionRow>
  </AppDialog>
</template>
