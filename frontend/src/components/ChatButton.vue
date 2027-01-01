<script setup lang="ts">
/** Into the private chat with an agent, or nothing for whom may not write there; or with a person. `wide`: the main action of a
    page, with the name. */
import { computed } from 'vue'
import type { AgentOut, UserRef } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { canChat } from '../lib/format.ts'
import { useSession } from '../stores/session.ts'
import AppIcon from './AppIcon.vue'

const props = defineProps<{ agent?: AgentOut; person?: UserRef; wide?: boolean }>()
const session = useSession()
const to = computed(() => {
  if (props.person) return `/p/${props.person.id}`
  return props.agent && canChat(props.agent, session.me?.id) ? `/a/${props.agent.id}` : null
})
const name = computed(() => t('common.action.chatWith', { name: (props.person ?? props.agent)?.name ?? '' }))
</script>

<template>
  <RouterLink v-if="to" :to="to" class="btn" :class="{ primary: wide }" :aria-label="wide ? undefined : name"
    ><AppIcon name="chats" :size="20" /><span class="wrap">{{ wide ? name : t('common.action.chat') }}</span></RouterLink
  >
</template>
