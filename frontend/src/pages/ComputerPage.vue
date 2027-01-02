<script setup lang="ts">
/** One computer of the caller: its agents, what may be done there, and the way to remove it. */
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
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
import { systemName } from '../lib/launch.ts'
import { closable, startable, useLaunching } from '../lib/launching.ts'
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
const { busy, failed, start, menu } = useLaunching()
async function rename(name: string): Promise<void> {
  await api.renameLauncher(props.lid, name)
  await load()
}

/** Of the one that is taken off: it may be gone from the list before the answer is here. */
const leaving = ref<{ name: string; opened: number } | null>(null)
const removing = ref(false)
function askRemove(): void {
  leaving.value = { name: computer.value!.name, opened: agents.value.filter((entry) => closable(computer.value!, entry)).length }
  removing.value = true
}
const closing = ref(false)
async function remove(): Promise<void> {
  await api.revokeLauncher(props.lid, closing.value && leaving.value!.opened > 0)
}
async function removed(): Promise<void> {
  const name = leaving.value!.name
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
            <div class="grow wrap">
              <span class="row wrap-row name"><NameInPlace :shown="computer.name" :action="t('common.action.renameOne', { name: computer.name })" :label="t('computer.page.nameLabel')" :initial="computer.name" :run="rename" /></span>
              <div class="small muted wrap">{{ systemName(computer.system) }}</div>
            </div>
            <IconButton class="danger" icon="trash" :label="t('computer.remove.action')" @click="askRemove" />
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
            <li v-for="entry in agents" :key="entry.agent.id" :class="{ 'has-acts': startable(computer, entry) }">
              <LaunchedRow :entry="entry"><MoreMenu v-if="closable(computer, entry)" :label="t('common.action.more', { name: entry.agent.name })" :items="menu(computer, entry)" /></LaunchedRow>
              <button v-if="startable(computer, entry)" type="button" class="btn" :disabled="busy.has(entry.agent.id)" :aria-label="t('computer.page.startAria', { name: entry.agent.name })" @click="start(computer, entry, $event)">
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
    <ConfirmDialog v-if="leaving" v-model:open="removing" danger :title="t('computer.remove.title', { name: leaving.name })" :action="t('common.action.remove')" :run="remove" @done="removed">
      <p>{{ t('computer.remove.text') }}</p>
      <label v-if="leaving.opened" class="check"><input v-model="closing" type="checkbox" />{{ t('computer.remove.close', { n: leaving.opened }) }}</label>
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
/* Large text on a small screen: the name below the picture and the dustbin. */
@container pane (width < 15rem) {
  .top {
    flex-wrap: wrap;
    justify-content: space-between;
  }
  .top > .grow {
    order: 1;
    flex-basis: 100%;
  }
  .top > .btn {
    margin-left: auto;
  }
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
