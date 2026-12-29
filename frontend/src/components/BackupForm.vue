<script setup lang="ts">
/** What an administrator sets of the backups (contract section 11): a card of `BackupPage`. Where a destination leads is not
    among it: a destination is made on the host, and here it has only a name. */
import { computed, nextTick, reactive, ref, shallowRef, watch } from 'vue'
import { ApiError, errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { BackupEvery, BackupOut, BackupSettings } from '../api/types.ts'
import { t, type MessageKey } from '../i18n/index.ts'
import { questions, surplus, targetName, zoneNote, type Question } from '../lib/backup.ts'
import { useNow } from '../lib/clock.ts'
import { duration, weekday } from '../lib/format.ts'
import ConfirmDialog from './ConfirmDialog.vue'

/** `reload`: reads `data` again. */
const props = defineProps<{ data: BackupOut; reload: () => Promise<void> }>()

const EVERY: Record<BackupEvery, MessageKey> = { hours: 'backup.settings.everyHours', day: 'backup.settings.everyDay', week: 'backup.settings.everyWeek', month: 'backup.settings.everyMonth' }
const HOURS = [1, 2, 3, 4, 6, 8, 12]
const HOUR = 3_600_000

const now = useNow()
/** An emptied number is a text. */
const form = reactive<Omit<BackupSettings, 'keep'> & { keep: number | '' }>({ ...props.data.settings })
/** What the form began with. What differs from it was changed here. */
let base: BackupSettings = { ...props.data.settings }
const changes = () => Object.fromEntries(Object.entries(form).filter(([field, value]) => base[field as keyof BackupSettings] !== value)) as Partial<BackupSettings>
/** What is being changed stays; what somebody else saved meanwhile shows after saving. */
watch(
  () => props.data.settings,
  (settings) => void (Object.keys(changes()).length || Object.assign(form, (base = { ...settings }))),
)

/** The one in use also when the host does not offer it any more: else the field would be empty. */
const targets = computed(() => [...new Set([...props.data.targets.filter((item) => item.usable).map((item) => item.name), form.target])])
const zone = computed(() => (props.data.host ? zoneNote(now.value, props.data.host.offset) : ''))

const busy = ref(false)
const saved = ref(false)
const refused = shallowRef<unknown>(null)
const error = computed(() => (refused.value ? errorText(refused.value) : ''))
const invalid = (field: keyof BackupSettings) => (refused.value instanceof ApiError && refused.value.detail.field === field ? 'true' : undefined)
const refuse = (field: keyof BackupSettings) => void (refused.value = new ApiError(422, 'INVALID_INPUT', '', { field }))
const note = computed(() => (!props.data.taken && props.data.host?.alive ? t('backup.settings.taking') : saved.value ? t('common.saved') : ''))

async function put(): Promise<void> {
  const patch = changes()
  if (Object.keys(patch).length) await api.updateBackup(patch)
  base = { ...base, ...patch }
  await props.reload()
  saved.value = true
}

/** What is still to be asked. The first of them stays while its dialog closes. */
const asking = ref<Question[]>([])
const open = ref(false)
let agreed = false
const words = computed(() => {
  switch (asking.value[0]) {
    case 'fewer':
      return { title: t('backup.fewer.title', { n: Number(form.keep) }), about: t('backup.fewer.about', { n: surplus(props.data.targets.find((item) => item.name === form.target), Number(form.keep)) }), action: t('backup.fewer.action'), warned: false }
    case 'nearer':
      return { title: t('backup.nearer.title'), about: t('backup.nearer.about', { name: targetName(form.target) }), action: t('backup.nearer.action'), warned: true }
    default:
      return { title: t('backup.turnOff.title'), about: t('backup.turnOff.about'), action: t('backup.turnOff.action'), warned: true }
  }
})
const FIELD = { turnOff: 'enabled', fewer: 'keep', nearer: 'target' } as const
function onClosed(): void {
  const [question, ...left] = asking.value
  if (!agreed && question) Object.assign(form, { [FIELD[question]]: base[FIELD[question]] })
  asking.value = agreed ? left : []
  agreed = false
  if (asking.value.length) void nextTick(() => (open.value = true))
}

async function save(): Promise<void> {
  if (busy.value) return
  saved.value = false
  refused.value = null
  const { min, max } = props.data.limits
  const { keep } = form
  if (keep === '' || !Number.isInteger(keep) || keep < min || keep > max) return refuse('keep')
  if (!form.time) return refuse('time')
  asking.value = questions(base, { ...form, keep }, props.data.targets)
  if (asking.value.length) return void (open.value = true)
  busy.value = true
  try {
    await put()
  } catch (reason) {
    refused.value = reason
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <form class="card" aria-labelledby="b-settings" novalidate @submit.prevent="save" @input="saved = false">
    <h3 id="b-settings">{{ t('backup.settings.heading') }}</h3>
    <label class="check"><input v-model="form.enabled" type="checkbox" />{{ t('backup.scheduled') }}</label>
    <div class="fields">
      <label class="field"
        >{{ t('backup.settings.every') }}<select v-model="form.every" class="input">
          <option v-for="(label, every) in EVERY" :key="every" :value="every">{{ t(label) }}</option>
        </select></label
      >
      <label v-if="form.every === 'hours'" class="field"
        >{{ t('backup.settings.hours') }}<select v-model="form.hours" class="input">
          <option v-for="n in HOURS" :key="n" :value="n">{{ duration(n * HOUR) }}</option>
        </select></label
      >
      <label v-if="form.every === 'week'" class="field"
        >{{ t('backup.settings.weekday') }}<select v-model="form.weekday" class="input">
          <option v-for="n in 7" :key="n" :value="n">{{ weekday(n) }}</option>
        </select></label
      >
      <label v-if="form.every === 'month'" class="field"
        >{{ t('backup.settings.monthday') }}<select v-model="form.monthday" class="input">
          <option v-for="day in 31" :key="day" :value="day">{{ t('backup.settings.monthdayValue', { day }) }}</option>
        </select></label
      >
      <label class="field"
        >{{ t(form.every === 'hours' ? 'backup.settings.from' : 'backup.settings.at') }}<input v-model="form.time" class="input" type="time" :aria-invalid="invalid('time')" aria-describedby="b-error"
      /></label>
      <label class="field"
        >{{ t('backup.settings.keep')
        }}<input v-model.number="form.keep" class="input" type="number" inputmode="numeric" :min="data.limits.min" :max="data.limits.max" :aria-invalid="invalid('keep')" aria-describedby="b-keep b-error"
      /></label>
      <label class="field"
        >{{ t('backup.settings.target') }}<select v-model="form.target" class="input" :aria-invalid="invalid('target')" aria-describedby="b-error">
          <option v-for="name in targets" :key="name" :value="name">{{ targetName(name) }}</option>
        </select></label
      >
    </div>
    <div class="small muted">
      <p v-if="form.every === 'month' && form.monthday > 28">{{ t('backup.settings.monthdayShort') }}</p>
      <p v-if="zone">{{ zone }}</p>
      <p id="b-keep">{{ t('backup.settings.keepAbout', data.limits) }}</p>
    </div>
    <p id="b-error" class="error small" role="alert">{{ error }}</p>
    <div class="act">
      <button type="submit" class="btn primary" :disabled="busy">{{ t('common.action.save') }}</button>
      <p role="status" class="small muted">{{ note }}</p>
    </div>

    <ConfirmDialog v-model:open="open" :title="words.title" :action="words.action" :danger="asking[0] !== 'nearer'" :run="async () => void (asking.length > 1 || (await put()))" @done="agreed = true" @closed="onClosed">
      <p>{{ words.about }}</p>
      <p v-if="words.warned">{{ t('backup.warned') }}</p>
    </ConfirmDialog>
  </form>
</template>

<style scoped>
.fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(14rem, 100%), 1fr));
  gap: 0.625rem;
}
/* An odd one takes the whole line. */
.field:last-child:nth-child(odd) {
  grid-column: 1 / -1;
}
.error:empty {
  display: none;
}
.act {
  display: flex;
  flex-direction: column;
  gap: 0;
}
/* It stays in the page while empty, to be read out when its text comes. */
.act > p:not(:empty) {
  margin-top: 0.375rem;
}
</style>
