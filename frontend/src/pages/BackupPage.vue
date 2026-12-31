<script setup lang="ts">
/** Regular backups (contract section 11), for administrators: how they stand, what is set, what is there. The page sees what
    the host wrote into the database and starts nothing itself. */
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { I18nT } from 'vue-i18n'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { BackupOut, BackupRun, BackupTarget } from '../api/types.ts'
import BackupForm from '../components/BackupForm.vue'
import CopyButton from '../components/CopyButton.vue'
import FaceText from '../components/FaceText.vue'
import FailedNote from '../components/FailedNote.vue'
import FoldBox from '../components/FoldBox.vue'
import PaneHeader from '../components/PaneHeader.vue'
import { t, type MessageKey } from '../i18n/index.ts'
import { announce } from '../lib/a11y.ts'
import { apart, knownProblem, problemText, targetName } from '../lib/backup.ts'
import { useNow } from '../lib/clock.ts'
import { faced, type Face } from '../lib/faces.ts'
import { dateTime, duration, fileSize } from '../lib/format.ts'
import { useSession } from '../stores/session.ts'

const STATUS = 'deploy/remote.sh status'
const RESTORE = 'deploy/remote.sh restore'
const TARGET = 'deploy/remote.sh backup target'
const STATE: Record<BackupRun['state'], MessageKey> = { running: 'backup.runs.running', done: 'backup.runs.done', failed: 'backup.runs.failed', interrupted: 'backup.runs.interrupted' }
/** Runs that are seen without unfolding. */
const RECENT = 5
const [SOON, LATER] = [5000, 60_000]

const session = useSession()
const now = useNow()
const data = shallowRef<BackupOut | null>(null)
const failure = shallowRef<unknown>(null)

let timer: ReturnType<typeof setTimeout> | undefined
let gone = false
/** While something is under way the host writes again soon. A page out of sight asks nothing. */
function next(): void {
  clearTimeout(timer)
  if (gone || document.hidden || !session.me?.is_admin) return
  timer = setTimeout(() => void load(), data.value && (!data.value.taken || data.value.asked_at || running.value) ? SOON : LATER)
}
async function load(): Promise<void> {
  try {
    const before = running.value
    data.value = await api.backup()
    failure.value = null
    const ended = before && data.value.runs.find((run) => run.id === before.id && run.state !== 'running')
    if (ended) announce(t('common.labelled', { label: kind(ended), value: t(STATE[ended.state]) }))
  } catch (reason) {
    failure.value = reason
  }
  next()
}
const wake = () => void (document.hidden ? clearTimeout(timer) : session.me?.is_admin && load())
document.addEventListener('visibilitychange', wake)
onScopeDispose(() => {
  gone = true
  clearTimeout(timer)
  document.removeEventListener('visibilitychange', wake)
})

const running = computed(() => data.value?.runs.find((run) => run.state === 'running'))
const used = computed(() => data.value?.targets.find((item) => item.name === data.value!.settings.target))
const progress = computed(() => {
  if (running.value) return t(running.value.kind === 'test' ? 'backup.state.testing' : 'backup.state.running')
  return data.value?.asked_at ? t('backup.state.asked') : ''
})
const tested = computed(() => {
  const last = data.value?.last_test
  if (!last) return t('backup.state.none')
  const at = dateTime(last.at)
  return last.result === 'passed' ? t('backup.state.testGood', { at }) : last.result === 'failed' ? t('backup.state.testBad', { at }) : t('backup.state.testNotRun', { at })
})
/** What somebody should know or do, on top of the plain facts. */
const notes = computed(() => {
  const { settings, runs, waiting_at, last_test, targets } = data.value!
  const last = runs.find((run) => run.kind !== 'test' && run.state !== 'running')
  const found: string[] = []
  if (!settings.enabled) found.push(t('backup.state.off'))
  if (last && last.state !== 'done') {
    const [first, second] = [t('backup.state.failed', { at: dateTime(last.started_at) }), last.problem === 'other' ? undefined : knownProblem(last)]
    // Without a reason of its own the general sentence would say the same twice.
    found.push(last.problem && second ? t('common.sentences', { first, second }) : first)
  }
  if (waiting_at) found.push(t('backup.state.waiting', { at: dateTime(waiting_at) }))
  if (used.value?.missing) found.push(t('backup.state.gone', { n: used.value.missing }))
  if (last_test && last_test.result !== 'passed') found.push(t('backup.state.testHold'))
  if (used.value?.same_disk) {
    const other = apart(targets)
    found.push(other ? t('backup.state.sameDiskOther', { name: other.name }) : t('backup.state.sameDisk'))
  }
  return found
})
const silent = computed(() => !data.value!.host?.alive)

const pressed = ref(false)
const refused = shallowRef<unknown>(null)
async function start(): Promise<void> {
  if (pressed.value) return
  pressed.value = true
  refused.value = null
  try {
    await api.backUpNow()
  } catch (reason) {
    refused.value = reason
  }
  await load()
  pressed.value = false
}
// "One is running" is over with it.
watch(progress, () => (refused.value = null))

const kind = (run: BackupRun, faces?: Face[]): string => {
  if (run.kind === 'scheduled') return t('backup.scheduled')
  if (run.kind === 'test') return t('backup.runs.test')
  return run.asked_by ? t('backup.runs.manualBy', { name: faced(run.asked_by.name, run.asked_by, faces) }) : t('backup.runs.manual')
}
/** What a run was, and what it did when it went well. */
const about = (run: BackupRun, faces: Face[]): string =>
  [
    kind(run, faces),
    run.state === 'done' && run.ended_at && duration(Date.parse(run.ended_at) - Date.parse(run.started_at)),
    !!run.mended && t('backup.runs.mended', { n: run.mended }),
  ]
    .filter(Boolean)
    .join(t('common.comma'))
const parts = computed(() => [data.value!.runs.slice(0, RECENT), data.value!.runs.slice(RECENT)])

const facts = (item: BackupTarget): string =>
  [
    t('backup.target.count', { n: item.generations.length }),
    item.encrypted_to ? t('backup.target.encrypted', { key: item.encrypted_to }) : t('backup.target.plain'),
    item.same_disk && t('backup.target.sameDisk'),
    item.hard_links === false && t('backup.target.noLinks'),
    !item.usable && t('backup.target.readOnly'),
  ]
    .filter(Boolean)
    .join(t('common.comma'))

watch(
  () => session.me?.is_admin,
  (admin) => void (admin ? load() : clearTimeout(timer)),
  { immediate: true },
)
</script>

<template>
  <PaneHeader :title="t('common.page.backup')" :back="{ to: '/me', label: t('common.back.account') }" />
  <div class="pane-body paper pad" tabindex="0" role="region" :aria-label="t('backup.content')">
    <div v-if="!session.me?.is_admin" class="column">
      <p class="card">{{ t('backup.forbidden') }}</p>
    </div>
    <div v-else-if="!data" class="column">
      <section class="card">
        <FailedNote v-if="failure" :text="errorText(failure)" @retry="load" />
        <p v-else class="muted" role="status">{{ t('common.loading') }}</p>
      </section>
    </div>
    <div v-else class="column">
      <section class="card" aria-labelledby="b-state">
        <h3 id="b-state">{{ t('backup.state.heading') }}</h3>
        <dl>
          <div>
            <dt>{{ t('backup.state.good') }}</dt>
            <dd>{{ data.last_good_at ? dateTime(data.last_good_at) : t('backup.state.none') }}</dd>
          </div>
          <div v-if="data.next_at && data.settings.enabled && !silent">
            <dt>{{ t('backup.state.next') }}</dt>
            <dd>{{ dateTime(data.next_at) }}</dd>
          </div>
          <div>
            <dt>{{ t('backup.state.test') }}</dt>
            <dd>{{ tested }}</dd>
          </div>
        </dl>
        <div v-if="silent || notes.length" class="note stack wrap">
          <I18nT v-if="!data.host" keypath="backup.state.hostNever" tag="p" scope="global"
            ><template #command
              ><code>{{ STATUS }}</code></template
            ></I18nT
          >
          <I18nT v-else-if="silent" keypath="backup.state.hostAway" tag="p" scope="global"
            ><template #duration>{{ duration(now.getTime() - Date.parse(data.host.seen_at)) }}</template
            ><template #command
              ><code>{{ STATUS }}</code></template
            ></I18nT
          >
          <p v-for="note in notes" :key="note">{{ note }}</p>
        </div>
        <div class="act">
          <button type="button" class="btn primary" @click="start">{{ t('backup.now') }}</button>
          <p role="status" class="small muted">{{ progress }}</p>
          <p role="alert" class="small error">{{ refused ? errorText(refused) : '' }}</p>
        </div>
      </section>

      <BackupForm :data="data" :reload="load" />

      <section class="card" aria-labelledby="b-kept">
        <div class="line">
          <h3 id="b-kept">{{ t('backup.kept.heading') }}</h3>
          <span v-if="data.targets.length > 1" class="small muted wrap">{{ targetName(data.settings.target) }}</span>
        </div>
        <p v-if="!used?.generations.length" class="muted">{{ t('backup.kept.empty') }}</p>
        <ul v-else>
          <li v-for="item in used.generations" :key="item.name">
            <div class="line">
              <strong>{{ dateTime(item.made_at) }}</strong
              ><span>{{ fileSize(item.bytes) }}</span>
            </div>
            <div class="tags small muted">
              <span v-if="item.added !== null">{{ t('backup.kept.added', { size: fileSize(item.added) }) }}</span>
              <span v-if="item.kind === 'manual'" class="tag">{{ t('backup.kept.manual') }}</span>
              <span v-if="item.trial === 'passed'" class="tag">{{ t('backup.kept.tested') }}</span>
              <span v-if="item.trial === 'failed'" class="tag bad">{{ t('backup.kept.untested') }}</span>
            </div>
            <p v-if="item.damaged" class="small error">{{ t('backup.kept.damaged') }}</p>
          </li>
        </ul>
        <FoldBox v-if="used?.generations.length" :label="t('backup.kept.restore')">
          <div class="beside told">
            <p class="grow">{{ t('backup.onHost') }}</p>
            <CopyButton small :text="RESTORE" :what="t('backup.kept.restoreCopy')" />
          </div>
          <pre class="code">{{ RESTORE }}</pre>
          <p v-if="!used.encrypted_to" class="small muted">{{ t('backup.kept.without') }}</p>
        </FoldBox>
      </section>

      <section class="card" aria-labelledby="b-runs">
        <h3 id="b-runs">{{ t('backup.runs.heading') }}</h3>
        <p v-if="!data.runs.length" class="muted">{{ t('backup.runs.empty') }}</p>
        <template v-for="(runs, part) in parts" :key="part">
          <component :is="part ? FoldBox : 'div'" v-if="runs.length" v-bind="part ? { label: t('backup.runs.earlier') } : {}">
            <ul>
              <li v-for="run in runs" :key="run.id">
                <div class="line">
                  <strong>{{ dateTime(run.started_at) }}</strong
                  ><span :class="{ error: run.state === 'failed' || run.state === 'interrupted' }">{{ t(STATE[run.state]) }}</span>
                </div>
                <p class="small muted"><FaceText :say="(faces) => about(run, faces)" /></p>
                <p v-if="run.problem" class="small">{{ problemText(run) }}</p>
                <FoldBox v-if="run.detail && (run.problem || run.kind !== 'test')" :open="!!run.problem && !knownProblem(run)" :label="t('backup.runs.technical')">
                  <pre class="code">{{ run.detail }}</pre>
                </FoldBox>
              </li>
            </ul>
          </component>
        </template>
      </section>

      <section class="card" aria-labelledby="b-targets">
        <h3 id="b-targets">{{ t('backup.target.heading') }}</h3>
        <ul v-if="data.targets.length">
          <li v-for="item in data.targets" :key="item.name">
            <div class="line">
              <span class="tags"
                ><strong>{{ targetName(item.name) }}</strong
                ><span v-if="item === used" class="tag">{{ t('backup.target.inUse') }}</span></span
              ><span v-if="item.free !== null">{{ t('backup.target.free', { size: fileSize(item.free) }) }}</span>
            </div>
            <p v-if="item.place" class="small wrap">{{ item.place }}</p>
            <p v-if="item.mounted_from" class="small wrap">{{ t('backup.target.mounted', { from: item.mounted_from }) }}</p>
            <p class="small muted wrap">{{ facts(item) }}</p>
            <FoldBox v-if="item.key" :label="t('backup.target.publicKey')">
              <div class="beside told">
                <p class="grow small muted">{{ t(item.key.limited ? 'backup.target.keyLimited' : 'backup.target.keyOpen') }}</p>
                <CopyButton small :text="item.key.public" :what="t('backup.target.publicKey')" />
              </div>
              <pre class="code">{{ item.key.public }}</pre>
            </FoldBox>
          </li>
        </ul>
        <FoldBox :label="t('backup.target.change')">
          <div class="beside told">
            <p class="grow">{{ t('common.sentences', { first: t('backup.target.why'), second: t('backup.onHost') }) }}</p>
            <CopyButton small :text="TARGET" :what="t('backup.target.changeCopy')" />
          </div>
          <pre class="code">{{ TARGET }}</pre>
        </FoldBox>
      </section>
    </div>
  </div>
</template>

<style scoped>
/* The values begin at one edge. */
dl {
  display: grid;
  grid-template-columns: fit-content(50%) minmax(0, 1fr);
  gap: 0.25rem 1rem;
}
dl > div {
  display: contents;
}
dt {
  color: var(--muted);
}
/* A line ends after the time, not inside the result. */
dd {
  word-break: keep-all;
  overflow-wrap: anywhere;
}
li {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  padding: 0.625rem 0;
}
li:first-child {
  padding-top: 0;
}
li:last-child {
  padding-bottom: 0;
}
li + li {
  border-top: 1px solid var(--line);
}
.line,
.tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.125rem 0.5rem;
}
.line {
  justify-content: space-between;
}
.bad {
  background: none;
  box-shadow: inset 0 0 0 1px var(--danger);
  color: var(--danger);
}
.note {
  gap: 0.5rem;
}
.act {
  display: flex;
  flex-direction: column;
  gap: 0;
}
/* They stay in the page while empty, to be read out when their text comes. */
.act > p:not(:empty) {
  margin-top: 0.375rem;
}
code {
  font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
  font-size: 0.875rem;
}
</style>
