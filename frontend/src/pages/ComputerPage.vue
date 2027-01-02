<script setup lang="ts">
/** One computer of the caller: its agents, what may be done there, and the way to remove it. */
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { LaunchedAgent } from '../api/types.ts'
import ComingRow from '../components/ComingRow.vue'
import ComputerTile from '../components/ComputerTile.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import CopyButton from '../components/CopyButton.vue'
import FailedNote from '../components/FailedNote.vue'
import FoldBox from '../components/FoldBox.vue'
import IconButton from '../components/IconButton.vue'
import LaunchedRow from '../components/LaunchedRow.vue'
import MoreMenu from '../components/MoreMenu.vue'
import NameInPlace from '../components/NameInPlace.vue'
import PaneHeader from '../components/PaneHeader.vue'
import { brandLook } from '../lib/brand.ts'
import { byName, list, t } from '../i18n/index.ts'
import { announce } from '../lib/a11y.ts'
import { useNow } from '../lib/clock.ts'
import { listTime } from '../lib/format.ts'
import { isBusy, systemName } from '../lib/launch.ts'
import { toast } from '../lib/toast.ts'
import { useLaunchers } from '../stores/launchers.ts'

const props = defineProps<{ lid: string }>()
const launchers = useLaunchers()
const router = useRouter()
const now = useNow()
const error = ref('')
async function load(): Promise<void> {
  error.value = ''
  await launchers.load().catch((reason) => (error.value = errorText(reason)))
}
onMounted(load)
watch(() => props.lid, load)
const computer = computed(() => launchers.byId(props.lid))
const subtitle = computed(() => computer.value && (computer.value.online ? t('computer.online') : t('computer.away', { time: listTime(computer.value.last_seen_at, now.value) })))

/** Open ones first, and where they stand does not change with every word of the computer. */
const agents = computed(() => [...(computer.value?.agents ?? [])].sort((a, b) => Number(b.state === 'open') - Number(a.state === 'open') || byName(a.agent.name, b.agent.name)))
const unknown = computed(() => list((computer.value?.unknown ?? []).map(({ name }) => name)))
/** Nothing that is open or on its way needs a start. */
const startable = (entry: LaunchedAgent) => !!computer.value?.online && !entry.barred && entry.state !== 'open' && !isBusy(entry.run)
/** Only what was opened from here is closed from here. */
const closable = (entry: LaunchedAgent) => (computer.value?.online && entry.state === 'open' && entry.run?.state === 'open' ? entry.run.id : '')
const menu = (entry: LaunchedAgent) => [{ label: t('computer.page.stop'), name: t('computer.page.stopAria', { name: entry.agent.name }), danger: true, run: () => act(entry.agent.id, () => api.stopRun(closable(entry))) }]

const busy = reactive(new Set<string>())
const failed = reactive(new Map<string, string>())
async function act(id: string, run: () => Promise<unknown>): Promise<void> {
  if (busy.has(id)) return
  busy.add(id)
  failed.delete(id)
  await run().catch((reason) => failed.set(id, errorText(reason)))
  await launchers.load().catch(() => {})
  busy.delete(id)
}
async function rename(name: string): Promise<void> {
  await api.renameLauncher(props.lid, name)
  await load()
}

const removing = ref(false)
const closing = ref(false)
const opened = computed(() => agents.value.filter(closable).length)
async function remove(): Promise<void> {
  await api.revokeLauncher(props.lid, closing.value && opened.value > 0)
}
async function removed(): Promise<void> {
  const name = computer.value?.name ?? ''
  void toast(t('computer.remove.done', { name }))
  announce(t('computer.remove.done', { name }))
  await router.replace('/computers')
  await launchers.load().catch(() => {})
}
const RESUME = { seen: 'computer.rules.resumeWhat.seen', folders: 'computer.rules.resumeWhat.folders', no: 'computer.rules.resumeWhat.no' } as const
const NEW = { no: 'computer.rules.newWhat.no', 'same-folder': 'computer.rules.newWhat.same-folder', folders: 'computer.rules.newWhat.folders' } as const
</script>

<template>
  <PaneHeader :title="computer?.name ?? t('computer.tab')" :subtitle="subtitle ?? ''" :back="{ to: '/computers', label: t('computer.page.back') }" />
  <div class="pane-body paper scroller" tabindex="0" role="region" :aria-label="t('computer.page.region', { name: computer?.name ?? t('computer.tab') })">
    <div class="column">
      <div v-if="!computer" class="card">
        <FailedNote v-if="error" :text="error" @retry="load" />
        <p v-else role="status">{{ launchers.all ? t('computer.page.gone') : t('common.loading') }}</p>
      </div>
      <template v-else>
        <div class="card">
          <div class="row top">
            <ComputerTile />
            <div class="grow">
              <span class="row wrap-row name"><NameInPlace :shown="computer.name" :action="t('common.action.renameOne', { name: computer.name })" :label="t('computer.page.nameLabel')" :initial="computer.name" :run="rename" /></span>
              <div class="small muted wrap">{{ systemName(computer.system) }}</div>
            </div>
            <IconButton class="danger" icon="trash" :label="t('computer.remove.action')" @click="removing = true" />
          </div>
        </div>

        <section v-if="computer.coming.length" class="card" aria-labelledby="c-coming">
          <h3 id="c-coming">{{ t('computer.page.coming') }}</h3>
          <ComingRow v-for="one in computer.coming" :key="one.run.id" :one="one" />
        </section>

        <section class="card" aria-labelledby="c-agents">
          <h3 id="c-agents" tabindex="-1">{{ t('computer.page.agents') }}</h3>
          <p v-if="!agents.length" class="muted">{{ t('computer.page.none') }}</p>
          <ul v-else class="rows">
            <li v-for="entry in agents" :key="entry.agent.id" :class="{ 'has-acts': startable(entry) }">
              <LaunchedRow :entry="entry"><MoreMenu v-if="closable(entry)" :label="t('common.action.more', { name: entry.agent.name })" :items="menu(entry)" /></LaunchedRow>
              <button v-if="startable(entry)" type="button" class="btn" :disabled="busy.has(entry.agent.id)" :aria-label="t('computer.page.startAria', { name: entry.agent.name })" @click="act(entry.agent.id, () => api.restoreAgents(lid, [entry.agent.id]))">
                {{ t('computer.page.start') }}
              </button>
              <p v-if="failed.get(entry.agent.id)" class="error small full" role="alert">{{ failed.get(entry.agent.id) }}</p>
            </li>
          </ul>
          <div v-if="unknown" class="part">
            <p class="small wrap">{{ t('computer.page.unknown', { names: unknown }) }}</p>
            <div class="beside told">
              <p class="code grow">{{ t('computer.page.unknownSay') }}</p>
              <CopyButton small :text="t('computer.page.unknownSay')" :what="t('computer.page.unknownCopy')" />
            </div>
          </div>
        </section>

        <div class="card">
          <FoldBox :label="t('computer.rules.title')" :about="t('computer.rules.about')">
            <dl>
              <div><dt>{{ t('computer.rules.resume') }}</dt><dd>{{ t(RESUME[computer.settings.resume]) }}</dd></div>
              <div><dt>{{ t('computer.rules.new') }}</dt><dd>{{ t(NEW[computer.settings.new]) }}</dd></div>
              <div v-if="computer.folders.length"><dt>{{ t('computer.rules.folders') }}</dt><dd>{{ list(computer.folders.map(({ label }) => label)) }}</dd></div>
              <div><dt>{{ t('computer.rules.remote') }}</dt><dd>{{ computer.settings.remote_control ? t('computer.rules.on') : t('computer.rules.off') }}</dd></div>
              <div v-for="one in computer.clis" :key="one.cli"><dt>{{ brandLook(one.cli).label }}</dt><dd>{{ one.version }}</dd></div>
              <div><dt>{{ t('computer.rules.version') }}</dt><dd>{{ computer.version }}</dd></div>
            </dl>
          </FoldBox>
        </div>
      </template>
    </div>
    <ConfirmDialog v-if="computer" v-model:open="removing" danger :title="t('computer.remove.title', { name: computer.name })" :action="t('common.action.remove')" :run="remove" @done="removed">
      <p>{{ t('computer.remove.text') }}</p>
      <label v-if="opened" class="check"><input v-model="closing" type="checkbox" />{{ t('computer.remove.close', { n: opened }) }}</label>
    </ConfirmDialog>
  </div>
</template>

<style scoped>
.scroller {
  padding: 1rem;
}
.scroller:focus-visible {
  outline-offset: -3px;
}
.rows {
  gap: 0.875rem 0.5rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
.part {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding-top: 0.875rem;
  border-top: 1px solid var(--line);
}
dl {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin: 0;
}
dt {
  color: var(--muted);
  font-size: 0.8125rem;
}
dd {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
