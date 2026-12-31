<script setup lang="ts">
import { computed, watch } from 'vue'
import { useRoute } from 'vue-router'
import ChatButton from '../components/ChatButton.vue'
import FaceText from '../components/FaceText.vue'
import FailedNote from '../components/FailedNote.vue'
import IconButton from '../components/IconButton.vue'
import MessageList from '../components/MessageList.vue'
import PaneHeader from '../components/PaneHeader.vue'
import { t } from '../i18n/index.ts'
import { useNow } from '../lib/clock.ts'
import { brandLook } from '../lib/brand.ts'
import { faced } from '../lib/faces.ts'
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
    :back="{ to: '/agents', label: t('agentPage.back') }"
  >
    <template #subtitle
      ><FaceText v-if="agent" :say="(faces) => t('status.agent.line', { brand: brandLook(agent!.brand).label, owner: faced(agent!.owner.name, agent!.owner, faces), presence: presence(agent!, now) })" /><template v-else>{{
        error ? t('common.state.notFound') : t('common.loading')
      }}</template></template
    >
    <IconButton v-if="agent" :to="`/agents/${aid}/info`" class="plain to-info" icon="info" :label="t('common.action.viewAgent')" />
  </PaneHeader>
  <div v-if="error && !agent" class="pane-body paper pad">
    <div class="column">
      <div class="card">
        <FailedNote :text="error" @retry="load" />
      </div>
    </div>
  </div>
  <MessageList v-else :key="aid" :thread-key="`h:${aid}`" :name="agent ? t('agentPage.messages.named', { name: agent.name }) : t('agentPage.messages.unnamed')" context="history" :target="String(route.query.m ?? '')" />
  <!-- Where one would write in a chat. -->
  <div v-if="agent && canChat(agent, session.me?.id)" class="foot"><div class="column broad"><ChatButton wide :agent="agent" /></div></div>
</template>

<style scoped>
.foot {
  background: var(--white);
}
.foot > .column {
  width: 100%;
}
</style>
