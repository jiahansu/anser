<script setup lang="ts">
/** A new agent: by the user's own hand, or opened on a computer that is connected. Without one there is no choice to make. */
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { t } from '../i18n/index.ts'
import { useLaunchers } from '../stores/launchers.ts'
import IconButton from './IconButton.vue'
import LaunchDialog from './LaunchDialog.vue'
import MoreMenu from './MoreMenu.vue'

/** For this group; else the group is asked for. */
const props = defineProps<{ gid?: string }>()
const launchers = useLaunchers()
const router = useRouter()
const launching = ref(false)
onMounted(() => void (launchers.all ?? launchers.load().catch(() => {})))
const byHand = () => ({ path: '/me/connect', query: props.gid ? { group: props.gid } : {} })
const ways = () => [
  { label: t('computer.launch.open'), name: t('computer.launch.open'), run: () => (launching.value = true) },
  { label: t('computer.launch.byHand'), name: t('computer.launch.byHand'), run: () => router.push(byHand()) },
]
</script>

<template>
  <MoreMenu v-if="launchers.open.length" icon="newAgent" :size="26" :label="t('agentList.connect')" :items="ways()" />
  <IconButton v-else :to="byHand()" icon="newAgent" :size="26" :label="t('agentList.connect')" />
  <LaunchDialog v-model:open="launching" :gid="gid" />
</template>
