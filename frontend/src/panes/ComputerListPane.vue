<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { errorText } from '../api/client.ts'
import type { LauncherOut } from '../api/types.ts'
import AgentTabs from '../components/AgentTabs.vue'
import ComputerTile from '../components/ComputerTile.vue'
import FailedNote from '../components/FailedNote.vue'
import IconButton from '../components/IconButton.vue'
import { byName, t } from '../i18n/index.ts'
import { useNow } from '../lib/clock.ts'
import { listTime } from '../lib/format.ts'
import { useLaunchers } from '../stores/launchers.ts'

const route = useRoute()
const launchers = useLaunchers()
const now = useNow()
const error = ref('')
async function load(): Promise<void> {
  error.value = ''
  await launchers.load().catch((reason) => (error.value = errorText(reason)))
}
onMounted(load)
const all = computed(() => [...(launchers.all ?? [])].sort((a, b) => Number(b.online) - Number(a.online) || byName(a.name, b.name)))
const open = (one: LauncherOut) => one.agents.filter(({ state }) => state === 'open').length
</script>

<template>
  <section class="pane list" :aria-label="t('computer.aria')">
    <header class="head">
      <div class="title">
        <h1 tabindex="-1">{{ t('common.page.agents') }}</h1>
        <IconButton to="/computers/new" icon="plus" :size="26" :label="t('computer.add')" />
      </div>
      <AgentTabs />
    </header>
    <div class="pane-body entries">
      <FailedNote v-if="error && !launchers.all" class="pad" :text="error" @retry="load" />
      <p v-else-if="!launchers.all" class="pad muted" role="status">{{ t('common.loading') }}</p>
      <div v-else-if="!all.length" class="stack pad">
        <p class="muted">{{ t('computer.empty') }}</p>
        <RouterLink to="/computers/new" class="btn primary">{{ t('computer.add') }}</RouterLink>
      </div>
      <ul v-else>
        <li v-for="one in all" :key="one.id">
          <RouterLink v-slot="{ href, navigate }" :to="`/computers/${one.id}`" custom>
            <a :href="href" class="entry" :aria-current="route.params.lid === one.id ? 'page' : undefined" @click="navigate">
              <ComputerTile />
              <span class="lines">
                <strong class="clip">{{ one.name }}</strong>
                <span class="tiny sub presence"><span class="dot" :class="{ on: one.online }" aria-hidden="true" />{{
                  one.online ? t('computer.line', { state: t('computer.online'), agents: t('computer.open', { n: open(one) }) }) : t('computer.away', { time: listTime(one.last_seen_at, now) })
                }}</span>
              </span>
            </a>
          </RouterLink>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.head {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
  padding: 1rem 1rem 0.625rem;
}
.title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem;
}
h1 {
  flex: 1 0 auto;
  font-size: 1.375rem;
  line-height: 1.3;
}
.entries {
  padding: 0 0.5rem 0.75rem;
}
.lines {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  line-height: 1.45;
}
.presence {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
}
.dot {
  flex: none;
  width: 0.625rem;
  height: 0.625rem;
  box-sizing: border-box;
  border: 2px solid var(--off);
  border-radius: 50%;
}
.dot.on {
  border-color: var(--ok);
  background: var(--ok);
}
.pad {
  padding: 0.75rem 0.5rem;
}
</style>
