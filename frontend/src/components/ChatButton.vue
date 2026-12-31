<script setup lang="ts">
/** Into the private chat with an agent; nothing for whom may not write there. `wide`: the main action of a page, with the name. */
import { computed } from 'vue'
import type { AgentOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { canChat } from '../lib/format.ts'
import { useSession } from '../stores/session.ts'
import AppIcon from './AppIcon.vue'

const props = defineProps<{ agent: AgentOut; wide?: boolean }>()
const session = useSession()
const name = computed(() => t('common.action.chatWith', { name: props.agent.name }))
</script>

<template>
  <RouterLink v-if="canChat(agent, session.me?.id)" :to="`/a/${agent.id}`" class="btn" :class="{ primary: wide }" :aria-label="wide ? undefined : name"
    ><AppIcon name="chats" :size="20" /><span class="wrap">{{ wide ? name : t('common.action.chat') }}</span></RouterLink
  >
</template>
