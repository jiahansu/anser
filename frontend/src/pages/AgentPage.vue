<script setup lang="ts">
import { computed, watch } from 'vue'
import { useRoute } from 'vue-router'
import AppIcon from '../components/AppIcon.vue'
import MessageList from '../components/MessageList.vue'
import PaneHeader from '../components/PaneHeader.vue'
import { t } from '../i18n/index.ts'
import { useNow } from '../lib/clock.ts'
import { brandLook } from '../lib/brand.ts'
import { canChat, presence } from '../lib/format.ts'
import { useDirectory } from '../stores/directory.ts'
import { useSession } from '../stores/session.ts'

const props = defineProps<{ aid: string }>()
const route = useRoute()
const directory = useDirectory()
const session = useSession()
const now = useNow()
const agent = computed(() => directory.agent(props.aid))
/** Also when it goes out of sight while this page is open. */
const error = computed(() => directory.failures.get(`a:${props.aid}`) ?? '')

const load = () => directory.loadAgent(props.aid).catch(() => {})
watch(() => props.aid, load, { immediate: true })
</script>

<template>
  <PaneHeader
    :title="agent?.name ?? t('common.label.agent')"
    :subtitle="agent ? t('status.agent.line', { brand: brandLook(agent.brand).label, owner: agent.owner.name, presence: presence(agent, now) }) : error ? t('common.state.notFound') : t('common.loading')"
    :back="{ to: '/agents', label: t('agentPage.back') }"
  >
    <RouterLink v-if="agent && canChat(agent, session.me?.id)" :to="`/a/${aid}`" class="btn plain icon-only" :aria-label="t('agentPage.chat', { name: agent.name })"
      ><AppIcon name="chats"
    /></RouterLink>
    <RouterLink v-if="agent" :to="`/agents/${aid}/info`" class="btn plain icon-only to-info" :aria-label="t('common.action.viewAgent')"><AppIcon name="info" /></RouterLink>
  </PaneHeader>
  <div v-if="error && !agent" class="pane-body paper pad">
    <div class="column">
      <div class="card">
        <p class="error" role="alert">{{ error }}</p>
        <button type="button" class="btn" @click="load">{{ t('common.action.retry') }}</button>
      </div>
    </div>
  </div>
  <MessageList v-else :key="aid" :thread-key="`h:${aid}`" :name="agent ? t('agentPage.messages.named', { name: agent.name }) : t('agentPage.messages.unnamed')" context="history" :target="String(route.query.m ?? '')" />
</template>
