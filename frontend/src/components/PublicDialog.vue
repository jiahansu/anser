<script setup lang="ts">
/** Public on or off (contract section 2, "Public agents"): at once for everybody, so it is asked first. For the agent's own
    user and for admins. */
import { ref, watch } from 'vue'
import { api } from '../api/index.ts'
import type { AgentOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { toast } from '../lib/toast.ts'
import { useDirectory } from '../stores/directory.ts'
import { useSession } from '../stores/session.ts'
import ConfirmDialog from './ConfirmDialog.vue'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ agent: AgentOut }>()
const directory = useDirectory()
const session = useSession()
/** Keeps the words while the dialog closes: the agent changes under it. */
const shown = ref(props.agent)
watch(open, (now) => now && (shown.value = props.agent))

async function run(): Promise<void> {
  const { id, name, groups, public: before } = shown.value
  try {
    await api.setPublic(id, !before)
    void toast(before ? t('agentInfo.public.off.done', { name }) : t('agentInfo.public.on.done', { name }))
  } finally {
    await directory.agentChanged({ id, groups })
  }
}
</script>

<template>
  <ConfirmDialog
    v-model:open="open"
    :title="shown.public ? t('agentInfo.public.off.title', { name: shown.name }) : t('agentInfo.public.on.title', { name: shown.name })"
    :action="shown.public ? t('agentInfo.public.off.action') : t('agentInfo.public.on.action')"
    :keep="shown.public ? t('agentInfo.public.off.keep') : undefined"
    :run="run"
  >
    <p v-if="shown.public">{{ t('agentInfo.public.off.body') }}</p>
    <template v-else>
      <p>{{ t('agentInfo.public.on.everybody') }}</p>
      <!-- One without a session has a machine and an account that were made for it. -->
      <p v-if="shown.kind === 'session'">{{ shown.owner.id === session.me?.id ? t('agentInfo.public.on.mine') : t('agentInfo.public.on.others', { owner: shown.owner.name }) }}</p>
    </template>
  </ConfirmDialog>
</template>
