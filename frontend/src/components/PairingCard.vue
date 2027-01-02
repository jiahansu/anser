<script setup lang="ts">
/** A computer asks to be let in: as with an agent, one tap on the code that its terminal shows. */
import { computed } from 'vue'
import type { PairingOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { useNow } from '../lib/clock.ts'
import { duration } from '../lib/format.ts'
import { systemName } from '../lib/launch.ts'
import AppIcon from './AppIcon.vue'
import CodeBox from './CodeBox.vue'
import ComputerTile from './ComputerTile.vue'

const props = defineProps<{ pairing: PairingOut; busy?: boolean; error?: string }>()
defineEmits<{ tap: [code: string]; reject: [] }>()
const now = useNow()
const times = computed(() => ({ since: duration(now.value.getTime() - Date.parse(props.pairing.requested_at)), left: duration(Date.parse(props.pairing.expires_at) - now.value.getTime()) }))
</script>

<template>
  <div class="stack">
    <div class="row">
      <ComputerTile />
      <div class="grow wrap">
        <strong>{{ pairing.computer }}</strong>
        <div class="small muted">{{ t('computer.pair.wants', { system: systemName(pairing.system) }) }}</div>
      </div>
    </div>
    <p>{{ t('computer.pair.about') }}</p>
    <ul class="known small" :aria-label="t('todo.joins.known')">
      <li><AppIcon name="log" :size="18" />{{ t('todo.joins.times', times) }}</li>
      <li v-if="!pairing.same_network" :class="{ warn: pairing.same_network === false }"><AppIcon name="info" :size="18" />{{ pairing.source ? t('todo.joins.network.from', { address: pairing.source }) : t('todo.joins.network.unknown') }}</li>
    </ul>
    <CodeBox :of="pairing.id" :ask="t('computer.pair.ask', { name: pairing.computer })" :codes="pairing.codes" :busy="busy" @tap="(code) => $emit('tap', code)" />
    <button type="button" class="btn" :disabled="busy" :aria-label="t('todo.joins.rejectAria', { name: pairing.computer })" @click="$emit('reject')">{{ t('common.action.reject') }}</button>
    <p v-if="error" class="error small" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.known {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
.known li {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  overflow-wrap: anywhere;
}
.known .icon {
  margin-top: 0.125rem;
  color: var(--muted);
}
.known .warn {
  padding: 0.375rem 0.625rem;
  border-radius: 8px;
  background: var(--gold-tint);
}
.known .warn .icon {
  color: var(--gold-edge);
}
</style>
