<script setup lang="ts">
/** What an agent with an alias calls itself, small beside the alias: whoever knows it by that name finds it. Nothing for
    one without. */
import type { AgentOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'

defineProps<{ agent: Pick<AgentOut, 'name' | 'own_name'> }>()
</script>

<template>
  <span v-if="agent.own_name && agent.own_name !== agent.name" class="tiny muted">{{ t('status.ownName', { name: agent.own_name }) }}</span>
</template>
