<script lang="ts">
import type { Brand } from '../api/types.ts'

export interface ShownKey {
  name: string
  key: string
  /** The file it goes into, where the page knows it. */
  path?: string
}
/** Where the setup steps have it put. */
export const keyFile = (brand: Brand): string | undefined => (brand === 'hermes' ? '~/.hermes/.env' : undefined)
</script>

<script setup lang="ts">
/** A new key, shown this once. It lives in the caller's ref only and is gone when the dialog closes. */
import { computed } from 'vue'
import { I18nT } from 'vue-i18n'
import { t } from '../i18n/index.ts'
import AppDialog from './AppDialog.vue'
import CopyButton from './CopyButton.vue'

const shown = defineModel<ShownKey | null>('shown', { required: true })
const open = computed({ get: () => !!shown.value, set: (value: boolean) => void (value || (shown.value = null)) })
/** As it goes into the agent's settings file. */
const line = computed(() => `YANSHU_AGENT_KEY=${shown.value?.key ?? ''}`)
</script>

<template>
  <!-- A stray click or Escape would lose the key for good. -->
  <AppDialog v-model:open="open" :title="t('keyDialog.title', { name: shown?.name ?? '' })" sticky>
    <I18nT keypath="keyDialog.once.text" tag="p" class="note" scope="global">
      <template #strong
        ><strong>{{ t('keyDialog.once.strong') }}</strong></template
      >
    </I18nT>
    <I18nT v-if="shown?.path" keypath="keyDialog.store" tag="p" class="wrap" scope="global">
      <template #path
        ><code>{{ shown.path }}</code></template
      >
    </I18nT>
    <p v-else>{{ t('keyDialog.storeAsBefore') }}</p>
    <p>{{ t('keyDialog.secret') }}</p>
    <pre class="code">{{ line }}</pre>
    <CopyButton :text="line" :what="t('keyDialog.copy')" />
    <button type="button" class="btn primary" @click="open = false">{{ t('keyDialog.saved') }}</button>
  </AppDialog>
</template>
