<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { I18nT } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { Brand, ConnectOut } from '../api/types.ts'
import ActionRow from '../components/ActionRow.ts'
import CliPicker from '../components/CliPicker.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import CopyButton from '../components/CopyButton.vue'
import FailedNote from '../components/FailedNote.vue'
import FoldBox from '../components/FoldBox.vue'
import IconButton from '../components/IconButton.vue'
import IconText from '../components/IconText.vue'
import PaneHeader from '../components/PaneHeader.vue'
import PublicBox from '../components/PublicBox.vue'
import SetupStep from '../components/SetupStep.vue'
import { brandName, RELOAD_SAYS, reloading, setupPrompt } from '../i18n/connect.ts'
import { t } from '../i18n/index.ts'
import { announce } from '../lib/a11y.ts'
import { useConnectCode } from '../lib/connectCode.ts'
import { clock } from '../lib/format.ts'
import { useChats } from '../stores/chats.ts'
import { useSession } from '../stores/session.ts'

const route = useRoute()
const chats = useChats()
const session = useSession()
const setup = ref<ConnectOut | null>(null)
const error = ref('')
const brand = ref<Brand | ''>('')
const group = ref('')
/** The new agent is to be public. It travels in the connect code, so no text says it: the agent is told nothing. */
const isPublic = ref(false)
/** The folds: the text for the agent, and everything a person does by hand. */
const textOpen = ref(false)
const handOpen = ref(false)
const byHand = ref<HTMLElement>()
const codeRow = ref<HTMLElement>()
const { code, until, failure, read, replace } = useConnectCode(() => isPublic.value)
const firstRead = read()

async function load(): Promise<void> {
  error.value = ''
  // Tried again after an outage, which took the code with it.
  if (failing.value) void read()
  try {
    setup.value = await api.connect()
    const asked = setup.value.items.find((item) => item.brand === route.query.brand)
    brand.value ||= (asked ?? setup.value.items[0])?.brand ?? ''
    // A link that names a CLI leads to the steps of that CLI, past the text that is for every CLI.
    if (asked) void openSteps()
    // With the code in it the text above its row may take a line more.
    if (route.query.show === 'code') void firstRead.then(showCode)
  } catch (reason) {
    error.value = errorText(reason)
  }
}
onMounted(load)
/** The steps by hand, out of their fold. */
async function openSteps(): Promise<void> {
  handOpen.value = true
  await nextTick()
  byHand.value?.scrollIntoView()
}
/* A link to the steps of a CLI, followed on this very page, with the focus where they begin. */
watch(
  () => route.query.brand,
  async () => {
    const item = setup.value?.items.find((entry) => entry.brand === route.query.brand)
    if (!item) return
    brand.value = item.brand
    await openSteps()
    byHand.value?.querySelector<HTMLInputElement>('input[name=brand]:checked')?.focus({ preventScroll: true })
  },
)

/** The row of the connect code, for the link of the to-do page. */
async function showCode(): Promise<void> {
  handOpen.value = true
  await nextTick()
  codeRow.value?.focus({ preventScroll: true })
  codeRow.value?.scrollIntoView()
}
watch(
  () => route.query.show,
  (show) => show === 'code' && setup.value && void showCode(),
)

const chosen = computed(() => setup.value?.items.find((item) => item.brand === brand.value))
const groups = computed(() => chats.chats?.groups ?? [])
/** Linked from a group without agents: that group is meant, once, however late the list comes. */
let from = String(route.query.group ?? '')
watch(
  groups,
  (all) => {
    // Lost or deleted: no agent could join it.
    if (chats.chats && !all.some(({ id }) => id === group.value)) group.value = ''
    if (!all.some(({ id }) => id === from)) return
    group.value ||= from
    from = ''
  },
  { immediate: true },
)
/** It names the chosen group and carries the connect code. Without one of them it is shown, not copied: an agent that gets
    a stand-in has to ask, which costs a round. */
const universal = computed(() => (setup.value ? setupPrompt(setup.value, group.value, code.value) : ''))
const reload = computed(() => (setup.value ? reloading(setup.value) : null))
const groupHint = computed(() =>
  chats.chats && !groups.value.length ? t('connect.setup.noGroup', { chats: t('common.page.chats') }) : t('connect.setup.needGroup'),
)

/* --- the connect code: in the text, and once by itself --- */

/** No code, and the last try to get one failed. */
const failing = computed(() => !code.value && failure.value !== null)
/** Why there is no code to copy. Empty when there is one. */
const codeHint = computed(() => {
  if (code.value) return ''
  return failing.value ? t('common.sentences', { first: t('connect.setup.noCode'), second: errorText(failure.value) }) : t('connect.setup.needCode')
})
/** Why the text cannot be copied yet. Empty when it can. */
const hint = computed(() => (group.value ? codeHint.value : groupHint.value))
watch(failing, (now) => now && announce(codeHint.value))
async function retry(event: Event): Promise<void> {
  const heading = (event.currentTarget as HTMLElement).closest('section')?.querySelector('h3')
  await read()
  if (failing.value) return announce(codeHint.value)
  await nextTick()
  // The pressed button is gone with the failure.
  if (document.activeElement === document.body) heading?.focus()
}

const asking = ref(false)
const replaceButton = ref<HTMLElement>()
/** The code was replaced here: said until the next thing the user does with it. */
const replaced = ref(false)
/** Requests that a connect code had opened waited then: the hub rejected them with it. */
const rejected = ref(false)
const outcome = computed(() => (rejected.value ? t('common.sentences', { first: t('connect.code.replaced'), second: t('connect.code.rejected') }) : t('connect.code.replaced')))
async function newCode(): Promise<void> {
  replaced.value = false
  const waited = chats.todo?.joins.some((join) => join.kind === 'recognise' || !join.approved_before) ?? false
  if (!(await replace())) return
  rejected.value = waited
  replaced.value = true
}
/** The dialog is off the screen. */
function settle(): void {
  if (replaced.value) announce(outcome.value)
  replaceButton.value?.focus()
}
</script>

<template>
  <PaneHeader :title="t('common.page.connect')" :subtitle="t('connect.subtitle')" :back="{ to: '/me', label: t('common.back.account') }" />
  <div class="pane-body paper pad" tabindex="0" role="region" :aria-label="t('connect.content')">
    <div class="column">
      <div v-if="error" class="card">
        <FailedNote :text="error" @retry="load" />
      </div>
      <p v-else-if="!setup" class="card muted" role="status">{{ t('common.loading') }}</p>
      <template v-else>
        <section class="card" aria-labelledby="c0">
          <h3 id="c0" tabindex="-1">{{ t('connect.setup.heading') }}</h3>
          <p>{{ t('connect.setup.about') }}</p>
          <label class="field"
            >{{ t('connect.group.label')
            }}<select v-model="group" class="input">
              <option value="">{{ t('connect.group.none') }}</option>
              <option v-for="item in groups" :key="item.id" :value="item.id">{{ chats.label(item) }}</option>
            </select></label
          >
          <PublicBox v-model="isPublic" :about="t('connect.box.about')" />
          <!-- Right under the choices: whoever has chosen the group finds the button in the window. -->
          <div class="act">
            <CopyButton class="primary" :text="universal" :what="t('connect.setup.copy')" :disabled="!!hint" :aria-describedby="hint ? 'c0-hint' : undefined" @click="replaced = false" />
            <div v-if="hint" class="beside told">
              <p id="c0-hint" class="grow small muted">{{ hint }}</p>
              <IconButton v-if="group && failing" icon="refresh" :label="t('common.action.retry')" @click="retry" />
            </div>
          </div>
          <FoldBox v-model:open="textOpen" :label="t('connect.setup.show')">
            <pre class="code">{{ universal }}</pre>
          </FoldBox>
          <p class="small">{{ t('connect.setup.next') }}</p>
          <ol class="small notes">
            <li>{{ t('connect.setup.note.allow') }}</li>
            <I18nT v-if="reload" keypath="connect.setup.note.reload" tag="li" scope="global">
              <template #name>{{ reload.name }}</template>
              <template #command
                ><code>{{ reload.command }}</code></template
              >
              <template #line
                ><code>{{ RELOAD_SAYS }}</code></template
              >
            </I18nT>
            <li>{{ t('connect.setup.note.others') }}</li>
            <li>{{ t('connect.setup.note.code', { server: setup.server }) }}</li>
          </ol>
          <RouterLink to="/todo" class="btn">{{ t('connect.approve.todo') }}</RouterLink>
          <RouterLink to="/help#trouble" class="link-btn">{{ t('help.trouble.heading') }}</RouterLink>
        </section>
        <div class="card">
          <FoldBox v-model:open="handOpen" :label="t('connect.byHand.label')" :about="t('connect.byHand.about')">
            <section ref="byHand" class="rows part by-hand" aria-labelledby="c1">
              <h3 id="c1">{{ t('connect.add.heading') }}</h3>
              <div class="has-acts">
                <div class="wrap">
                  <div class="tiny muted">{{ t('connect.add.url') }}</div>
                  <strong>{{ setup.mcp_url }}</strong>
                </div>
                <CopyButton small :text="setup.mcp_url" :what="t('connect.add.url')" />
              </div>
              <CliPicker v-model="brand" :items="setup.items" :legend="t('connect.add.which')" />
              <div v-if="chosen" class="rows" :aria-label="brandName(chosen)" role="group">
                <SetupStep v-for="step in chosen.steps" :key="step.kind" :step="step" />
                <!-- A CLI whose own schedule or chat app starts it afresh: joined like this it forgets its key. -->
                <template v-if="chosen.standing_steps.length">
                  <p class="small">{{ t('connect.hermes.own') }}</p>
                  <RouterLink v-if="session.me?.is_admin" to="/me/standing" class="btn">{{ t('common.page.standing') }}</RouterLink>
                </template>
              </div>
            </section>
            <section class="stack part" aria-labelledby="c2">
              <h3 id="c2">{{ t('connect.paste.heading') }}</h3>
            </section>
            <section class="stack part" aria-labelledby="c3">
              <h3 id="c3">{{ t('connect.approve.heading') }}</h3>
              <p>{{ t('connect.approve.codes') }}</p>
              <p>{{ t('connect.approve.wrong') }}</p>
              <p>{{ t('connect.approve.facts') }}</p>
              <IconText keypath="connect.approve.fixed" />
              <p>{{ t('connect.approve.idle') }}</p>
              <p>{{ t('connect.approve.keyFile') }}</p>
              <p>{{ t('connect.approve.speak') }}</p>
            </section>
            <!-- For an agent that lost its key, for a request in one's own words, and when somebody else saw the text. -->
            <section id="connect-code" ref="codeRow" class="stack part code-row" tabindex="-1" aria-labelledby="c4">
              <h3 id="c4" tabindex="-1">{{ isPublic ? t('connect.code.publicLabel') : t('connect.code.label') }}</h3>
              <div class="beside told">
                <div class="grow wrap">
                  <strong>{{ code || t('connect.code.placeholder') }}</strong>
                  <p id="c4-until" class="small muted">{{ codeHint || t('connect.code.until', { time: clock(until) }) }}</p>
                </div>
                <IconButton v-if="failing" icon="refresh" :label="t('common.action.retry')" @click="retry" />
              </div>
              <ActionRow>
                <CopyButton :text="code" :what="t('connect.code.copy')" :disabled="!code" aria-describedby="c4-until" @click="replaced = false" />
                <button ref="replaceButton" type="button" class="btn" :aria-label="t('connect.code.replaceCode')" @click="asking = true">{{ t('connect.code.replace') }}</button>
              </ActionRow>
              <p v-if="replaced" class="small">{{ outcome }}</p>
              <ConfirmDialog v-model:open="asking" :title="t('connect.code.replaceTitle')" :action="t('connect.code.replaceCode')" :run="newCode" @done="settle">
                <p>{{ t('connect.code.replaceHint') }}</p>
              </ConfirmDialog>
            </section>
          </FoldBox>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.notes {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  padding-left: 1.5rem;
  list-style: decimal;
}
.notes code {
  overflow-wrap: anywhere;
}
.by-hand,
.by-hand > .rows {
  row-gap: 0.875rem;
}
/* The parts inside the fold: a thin rule between two. */
.part + .part {
  padding-top: 1.125rem;
  border-top: 1px solid var(--line);
}
/* Scrolled to by a link that names a CLI: not flush under the header. */
.by-hand {
  scroll-margin-top: 1rem;
}
.code-row {
  scroll-margin-top: 1rem;
}
</style>
