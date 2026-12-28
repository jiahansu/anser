<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { Brand, ConnectBrand, ConnectOut, StandingOut } from '../api/types.ts'
import ActionRow from '../components/ActionRow.ts'
import AppAvatar from '../components/AppAvatar.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import FoldBox from '../components/FoldBox.vue'
import KeyDialog, { keyFile, type ShownKey } from '../components/KeyDialog.vue'
import NameDialog from '../components/NameDialog.vue'
import OnlineStatus from '../components/OnlineStatus.vue'
import PaneHeader from '../components/PaneHeader.vue'
import PublicBadge from '../components/PublicBadge.vue'
import PublicBox from '../components/PublicBox.vue'
import StandingSetup from '../components/StandingSetup.vue'
import { brandName } from '../i18n/connect.ts'
import { byName, list as named, t } from '../i18n/index.ts'
import { announce } from '../lib/a11y.ts'
import { BRANDS } from '../lib/brand.ts'
import { dateTime } from '../lib/format.ts'
import { useDirectory } from '../stores/directory.ts'
import { useSession } from '../stores/session.ts'

const session = useSession()
const directory = useDirectory()
const agents = computed(() => [...(directory.standing ?? [])].sort((a, b) => Number(a.disabled) - Number(b.disabled) || byName(a.name, b.name)))
const error = ref('')
async function load(): Promise<void> {
  error.value = ''
  await directory.loadStanding().catch((reason) => (error.value = errorText(reason)))
}
onMounted(load)

const key = ref<ShownKey | null>(null)
type Ask = 'rename' | 'rotate' | 'disable' | 'sources'
const asking = ref<{ what: Ask; agent: StandingOut } | null>(null)
/** Keeps the words while the dialog closes. */
const subject = ref<StandingOut | null>(null)
function ask(what: Ask, agent: StandingOut): void {
  subject.value = agent
  asking.value = { what, agent }
}
const dialog = (what: Ask) =>
  computed({ get: () => asking.value?.what === what, set: (open: boolean) => void (open || (asking.value?.what === what && (asking.value = null))) })
const [renaming, rotating, disabling, limiting] = [dialog('rename'), dialog('rotate'), dialog('disable'), dialog('sources')]

/** One address or network per line; none: the key works from anywhere. */
const sources = ref('')
function askSources(agent: StandingOut): void {
  sources.value = (agent.allowed_sources ?? []).join('\n')
  ask('sources', agent)
}
async function saveSources(): Promise<void> {
  const list = sources.value.split(/[\s,]+/).filter(Boolean)
  await api.updateStanding(subject.value!.id, { allowed_sources: list })
  const { name } = subject.value!
  announce(list.length ? t('standing.sources.limited', { name, n: list.length }) : t('standing.sources.open', { name }))
  await load()
}

async function rename(name: string): Promise<void> {
  await api.updateStanding(subject.value!.id, { name })
  announce(t('standing.rename.done', { name }))
  await load()
}
async function rotate(): Promise<void> {
  const { agent_key } = await api.rotateKey(subject.value!.id)
  key.value = { name: subject.value!.name, key: agent_key, path: keyFile(subject.value!.brand) }
}
async function disable(): Promise<void> {
  await api.updateStanding(subject.value!.id, { disabled: true })
  announce(t('standing.disable.done', { name: subject.value!.name }))
  await load()
}

const failed = reactive(new Map<string, string>())
async function enable(agent: StandingOut): Promise<void> {
  failed.delete(agent.id)
  try {
    await api.updateStanding(agent.id, { disabled: false })
    announce(t('standing.enable.done', { name: agent.name }))
  } catch (reason) {
    failed.set(agent.id, errorText(reason))
  }
  await load()
  await nextTick()
  // The pressed button is gone with the old state.
  if (document.activeElement === document.body) document.getElementById(`standing-${agent.id}`)?.focus()
}

const form = reactive<{ name: string; brand: Brand | ''; public: boolean }>({ name: '', brand: '', public: false })
const adding = ref(false)
const addError = ref('')
async function add(): Promise<void> {
  const { brand } = form
  const name = form.name.trim()
  addError.value = !name ? t('standing.add.invalid') : !brand ? t('standing.add.noKind') : ''
  if (!name || !brand || adding.value) return
  adding.value = true
  try {
    const created = await api.addStanding(name, brand, form.public)
    key.value = { name: created.name, key: created.agent_key, path: keyFile(brand) }
    Object.assign(form, { name: '', public: false })
    await load()
  } catch (reason) {
    addError.value = errorText(reason)
  } finally {
    adding.value = false
  }
}

/** The steps that are written down, for those who open them. */
const setup = ref<ConnectOut | null>(null)
const setupError = ref('')
const ways = computed<ConnectBrand[]>(() => setup.value?.items.filter((item) => item.standing_steps.length) ?? [])
async function loadSetup(): Promise<void> {
  setupError.value = ''
  setup.value = await api.connect().catch((reason) => ((setupError.value = errorText(reason)), null))
}
const stepsOpen = ref(false)
watch(stepsOpen, (open) => open && !setup.value && void loadSetup())

/** Where its key was last used, and from where it may be used: a key that turns up somewhere else shows here first. */
function sourceLine(agent: StandingOut): string {
  const last = !agent.last_source
    ? t('standing.source.never')
    : agent.last_source_at
      ? t('standing.source.last', { source: agent.last_source, time: dateTime(agent.last_source_at) })
      : t('standing.source.lastNoTime', { source: agent.last_source })
  const allowed = agent.allowed_sources?.length ? t('standing.source.limited', { sources: named(agent.allowed_sources) }) : t('standing.source.open')
  return t('common.sentences', { first: last, second: allowed })
}
/** What the dialog says under its field: the rule, and where the key was last used from. */
const sourcesNote = computed(() => {
  const note = t('standing.sources.note')
  return subject.value?.last_source ? t('common.sentences', { first: note, second: t('standing.sources.lastFrom', { source: subject.value.last_source }) }) : note
})
</script>

<template>
  <PaneHeader :title="t('common.page.standing')" :subtitle="t('standing.subtitle')" :back="{ to: '/me', label: t('common.back.account') }" />
  <div class="pane-body paper pad" tabindex="0" role="region" :aria-label="t('standing.content')">
    <div v-if="!session.me?.is_admin" class="column">
      <p class="card">{{ t('standing.forbidden') }}</p>
    </div>
    <div v-else class="column broad">
      <section class="card" aria-labelledby="s-list">
        <h3 id="s-list">{{ t('common.page.standing') }}</h3>
        <template v-if="error">
          <p class="error" role="alert">{{ error }}</p>
          <button type="button" class="btn" @click="load">{{ t('common.action.retry') }}</button>
        </template>
        <p v-else-if="!directory.standing" class="muted" role="status">{{ t('common.loading') }}</p>
        <p v-else-if="!agents.length" class="muted">{{ t('standing.empty') }}</p>
        <ul v-if="agents.length" class="rows four">
          <li v-for="agent in agents" :id="`standing-${agent.id}`" :key="agent.id" class="has-acts" tabindex="-1">
            <div class="row">
              <AppAvatar :brand="agent.brand" />
              <div class="grow wrap">
                <span class="row wrap-row name"><strong>{{ agent.name }}</strong><PublicBadge v-if="agent.public" /></span>
                <div class="small muted">{{ agent.groups.length ? named(agent.groups.map((group) => group.name)) : t('common.state.inNoGroup') }}</div>
                <span v-if="agent.disabled" class="tag">{{ t('common.state.disabled') }}</span>
                <OnlineStatus v-else :agent="agent" class="muted" />
                <div class="tiny muted source">{{ sourceLine(agent) }}</div>
              </div>
            </div>
            <ActionRow pairs>
              <button type="button" class="btn" :aria-label="t('standing.rename.aria', { name: agent.name })" @click="ask('rename', agent)">{{ t('common.action.rename') }}</button>
              <button v-if="agent.disabled" type="button" class="btn" :aria-label="t('standing.enable.aria', { name: agent.name })" @click="enable(agent)">{{ t('common.action.enable') }}</button>
              <template v-else>
                <button type="button" class="btn" :aria-label="t('standing.sources.aria', { name: agent.name })" @click="askSources(agent)">{{ t('standing.sources.action') }}</button>
                <button type="button" class="btn" :aria-label="t('standing.rotate.aria', { name: agent.name })" @click="ask('rotate', agent)">{{ t('standing.rotate.action') }}</button>
                <button type="button" class="btn danger" :aria-label="t('standing.disable.aria', { name: agent.name })" @click="ask('disable', agent)">{{ t('common.action.disable') }}</button>
              </template>
            </ActionRow>
            <p v-if="failed.get(agent.id)" class="error small full" role="alert">{{ failed.get(agent.id) }}</p>
          </li>
        </ul>
      </section>

      <form class="card" aria-labelledby="s-add" novalidate @submit.prevent="add">
        <h3 id="s-add">{{ t('standing.add.heading') }}</h3>
        <p class="small muted">{{ t('standing.add.about') }}</p>
        <div class="fields">
          <label class="field"
            >{{ t('common.label.name')
            }}<input v-model="form.name" class="input" type="text" maxlength="40" autocomplete="off" :aria-invalid="addError ? 'true' : undefined" aria-describedby="s-error"
          /></label>
          <label class="field"
            >{{ t('common.label.kind')
            }}<select v-model="form.brand" class="input" aria-describedby="s-error">
              <option value="">{{ t('standing.add.noneYet') }}</option>
              <option v-for="(look, brand) in BRANDS" :key="brand" :value="brand">{{ look.label }}</option>
            </select></label
          >
        </div>
        <PublicBox v-model="form.public" :about="t('standing.add.boxAbout')" />
        <p id="s-error" class="error small" role="alert">{{ addError }}</p>
        <button type="submit" class="btn primary" :disabled="adding">{{ t('standing.add.action') }}</button>
      </form>

      <div class="card">
        <FoldBox v-model:open="stepsOpen" :label="t('standing.steps.label')">
          <template v-if="setupError">
            <p class="error" role="alert">{{ setupError }}</p>
            <button type="button" class="btn" @click="loadSetup">{{ t('common.action.retry') }}</button>
          </template>
          <p v-else-if="!setup" class="muted" role="status">{{ t('common.loading') }}</p>
          <template v-else>
            <StandingSetup v-for="item in ways" :key="item.brand" :item="item" :server="setup.server" :aria-label="brandName(item)" role="group" />
          </template>
        </FoldBox>
      </div>
    </div>
    <NameDialog
      v-model:open="renaming"
      :title="t('standing.rename.title')"
      :label="t('common.label.name')"
      :action="t('common.action.rename')"
      :hint="t('standing.rename.hint')"
      :missing="t('standing.add.invalid')"
      :initial="subject?.name ?? ''"
      :run="rename"
    />
    <ConfirmDialog v-model:open="rotating" :title="t('standing.rotate.title', { name: subject?.name ?? '' })" :action="t('standing.rotate.action')" :run="rotate">
      <p>{{ t('standing.rotate.body') }}</p>
    </ConfirmDialog>
    <ConfirmDialog v-model:open="limiting" :title="t('standing.sources.title', { name: subject?.name ?? '' })" :action="t('common.action.save')" :run="saveSources">
      <label class="field"
        >{{ t('standing.sources.label')
        }}<textarea v-model="sources" class="input sources" rows="3" autocomplete="off" spellcheck="false" placeholder="203.0.113.7"></textarea></label
      >
      <p class="small muted">{{ sourcesNote }}</p>
    </ConfirmDialog>
    <ConfirmDialog v-model:open="disabling" :title="t('standing.disable.title', { name: subject?.name ?? '' })" :action="t('common.action.disable')" danger :run="disable">
      <p>{{ t('standing.disable.body') }}</p>
    </ConfirmDialog>
    <KeyDialog v-model:shown="key" />
  </div>
</template>

<style scoped>
li {
  padding: 0.75rem 0;
}
li + li {
  border-top: 1px solid var(--line);
}
.name {
  gap: 2px 0.5rem;
}
.fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(14rem, 100%), 1fr));
  gap: 0.625rem;
}
.source {
  margin-top: 0.125rem;
}
.sources {
  min-height: 5.5rem;
  padding: 0.5rem 0.75rem;
  font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
  resize: vertical;
}
.error:empty {
  display: none;
}
</style>
