<script setup lang="ts">
/** Filters live in the address, so back, reload and a shared link keep them. */
import { computed, onMounted, reactive, watch } from 'vue'
import { I18nT } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { api, fileUrl } from '../api/index.ts'
import type { MessageOut } from '../api/types.ts'
import AppAvatar from '../components/AppAvatar.vue'
import AppIcon from '../components/AppIcon.vue'
import FaceText from '../components/FaceText.vue'
import FailedNote from '../components/FailedNote.vue'
import IconButton from '../components/IconButton.vue'
import PaneHeader from '../components/PaneHeader.vue'
import PublicBadge from '../components/PublicBadge.vue'
import { eventText } from '../i18n/events.ts'
import { t, type MessageKey } from '../i18n/index.ts'
import { announce } from '../lib/a11y.ts'
import { useNow } from '../lib/clock.ts'
import { behind as standsBehind, dateTime, fileNote, fileSize, fileState, formText, senderName } from '../lib/format.ts'
import { partOf, type Face } from '../lib/faces.ts'
import { onLost } from '../lib/lost.ts'
import { plain } from '../lib/markdown.ts'
import { drawn as marked } from '../lib/mentions.ts'
import { usePaged } from '../lib/paged.ts'
import { dayRange, excerpt } from '../lib/search.ts'
import { useChats } from '../stores/chats.ts'
import { useDirectory } from '../stores/directory.ts'
import { useSession } from '../stores/session.ts'

const KINDS = {
  message: 'search.kind.message',
  progress: 'search.kind.progress',
  question: 'search.kind.question',
  answer: 'search.kind.answer',
  file: 'search.kind.file',
  announcement: 'announcement.short',
  system: 'search.kind.system',
} as const satisfies Record<string, MessageKey>
const FIELDS = ['q', 'group', 'agent', 'kind', 'from', 'to'] as const

const route = useRoute()
const router = useRouter()
const chats = useChats()
const directory = useDirectory()
const session = useSession()
const now = useNow()
const form = reactive({ q: '', group: '', agent: '', kind: '', from: '', to: '' })
const asked = computed(() => Object.fromEntries(FIELDS.map((key) => [key, String(route.query[key] ?? '')])) as typeof form)
const empty = computed(() => !Object.values(asked.value).some(Boolean))
const reversed = computed(() => !!form.from && !!form.to && form.from > form.to)

const results = usePaged<MessageOut>((before) => {
  const { from, to, ...rest } = asked.value
  return api.search({ ...rest, ...dayRange(from, to), before })
}, (message) => message.group?.id)
const { items, next, loading, loaded, error } = results

watch(
  asked,
  async (now, before) => {
    if (before && FIELDS.every((key) => now[key] === before[key])) return
    Object.assign(form, now)
    if (empty.value) return results.clear()
    await results.reload()
    if (!loaded.value || error.value) return
    const n = items.value.length
    announce(!n ? t('search.found.none') : next.value ? t('search.found.more', { n }) : t('search.found.some', { n }))
  },
  { immediate: true },
)
onMounted(() => void directory.loadAgents().catch(() => {}))
/** The select has no line for it any more, and the hub no answer. */
onLost((gid) => {
  if (asked.value.group === gid) void router.replace({ name: 'search', query: { ...route.query, group: undefined } })
})

function submit(): void {
  if (reversed.value || route.name !== 'search') return
  const query = Object.fromEntries(FIELDS.filter((key) => form[key].trim()).map((key) => [key, form[key].trim()]))
  void router.replace({ name: 'search', query })
}

function place(message: MessageOut): { to: string; label: string } {
  if (message.group) return { to: `/g/${message.group.id}?m=${message.id}`, label: t('search.place.group', { group: chats.label(message.group) }) }
  // Between two people: the other one.
  if (message.sender.type === 'user' && message.to && 'email' in message.to) return { to: `/p/${message.mine ? message.to.id : message.sender.id}?m=${message.id}`, label: t('search.place.direct') }
  const agent = message.sender.type === 'agent' ? message.sender.id : message.to?.id
  return { to: `/a/${agent}?m=${message.id}`, label: t('search.place.direct') }
}
/** The hub is named by the page, and what it said is worded by the page; so are its own choices in the answers to a form. */
const from = (message: MessageOut) => (message.kind === 'system' ? t('common.label.system') : senderName(message))
function body(message: MessageOut, words = (text: string) => text): string {
  if (message.kind === 'system') return eventText(message)
  if (message.kind === 'announcement' && !message.text) return t('status.line.announcementRemoved')
  const { question } = message
  if (message.kind === 'answer' && question?.answers) return formText(question, question.answers)
  // Found by the answer its agent reported from the terminal too: no message of its own has that one.
  const reported = message.kind === 'question' && question?.answered_via === 'cli' ? (question.answers ? formText(question, question.answers) : question.answer) : null
  const text = words(message.text)
  return reported ? [text, t('question.cliAnswer', { name: question!.agent.name }), reported].join('\n') : text
}
/** Without the marks; as typed where only that has what was searched for: a mark, the address behind a label. */
function found(message: MessageOut, typed: string) {
  const { q } = asked.value
  const said = excerpt(body(message, (text) => plain(marked(text, message.mentions))), q)
  const other = q && !said.hit ? excerpt(typed, q) : said
  return other.hit ? other : said
}
/** The parts as `FaceText` takes them: what the hub said, with the faces of whom it names. */
function drawn(message: MessageOut, { before, hit, after, cut }: ReturnType<typeof excerpt>, full: string) {
  const [from, to] = [before.length, before.length + hit.length]
  const hub = message.kind === 'system'
  const part = (text: string, a: number, b: number) => (faces: Face[]) => (hub && !cut ? partOf(eventText(message, faces), a, b) : text)
  return { before: part(before, 0, from), hit: part(hit, from, to), after: part(after, to, Infinity), full: (faces: Face[]) => (hub ? eventText(message, faces) : full) }
}
const rows = computed(() =>
  items.value.map((message) => {
    const full = body(message)
    const text = found(message, full)
    return {
      message,
      ...place(message),
      behind: standsBehind(message.sender, session.me?.id),
      text,
      say: drawn(message, text, full),
      /** A file is found by its name too. */
      name: message.file ? excerpt(message.file.name, asked.value.q, 120) : null,
    }
  }),
)
/** Opened whole: a long message can be read without leaving the list. */
const whole = reactive(new Set<string>())
</script>

<template>
  <PaneHeader :title="t('common.page.search')" :back="{ to: '/chats', label: t('common.back.chats') }" />
  <div class="pane-body paper pad" tabindex="0" role="region" :aria-label="t('search.content')">
    <div class="column broad">
      <form class="card" role="search" :aria-label="t('common.label.messages')" novalidate @submit.prevent="submit">
        <div class="beside">
          <label class="field grow">{{ t('search.field.text') }}<input v-model="form.q" class="input" type="search" enterkeyhint="search" autocomplete="off" /></label>
          <IconButton type="submit" class="primary" icon="search" :label="t('search.submit')" />
        </div>
        <div class="filters">
          <label class="field"
            >{{ t('common.label.group') }}<select v-model="form.group" class="input" @change="submit">
              <option value="">{{ t('common.all') }}</option>
              <option v-for="group in chats.chats?.groups ?? []" :key="group.id" :value="group.id">{{ chats.label(group) }}</option>
            </select></label
          >
          <label class="field"
            >{{ t('common.label.agent') }}<select v-model="form.agent" class="input" @change="submit">
              <option value="">{{ t('common.all') }}</option>
              <option v-for="agent in directory.agents ?? []" :key="agent.id" :value="agent.id">{{ agent.name }}</option>
            </select></label
          >
          <label class="field"
            >{{ t('common.label.kind') }}<select v-model="form.kind" class="input" @change="submit">
              <option value="">{{ t('common.all') }}</option>
              <option v-for="(key, kind) in KINDS" :key="kind" :value="kind">{{ t(key) }}</option>
            </select></label
          >
        </div>
        <div class="filters">
          <label class="field">{{ t('search.field.from') }}<input v-model="form.from" class="input" type="date" :aria-invalid="reversed ? 'true' : undefined" aria-describedby="range-error" @change="submit" /></label>
          <label class="field">{{ t('search.field.to') }}<input v-model="form.to" class="input" type="date" :aria-invalid="reversed ? 'true' : undefined" aria-describedby="range-error" @change="submit" /></label>
        </div>
        <p id="range-error" class="error small" role="alert">{{ reversed ? t('search.invalid.range') : '' }}</p>
      </form>

      <p v-if="empty" class="card muted">{{ t('search.hint') }}</p>
      <div v-if="error" class="card">
        <FailedNote :text="error" @retry="results.reload()" />
      </div>
      <p v-if="!empty && loading && !items.length" class="card muted" role="status">{{ t('search.searching') }}</p>
      <p v-if="!empty && loaded && !loading && !items.length && !next" class="card">{{ t('search.empty') }}</p>
      <ul v-if="!empty && items.length" class="card hits" :aria-label="t('search.results')">
        <li v-for="{ message, to, label, behind, text, say, name } in rows" :key="message.id">
          <RouterLink :to="to" class="entry">
            <AppAvatar v-if="message.sender.type === 'agent'" :brand="message.sender.brand" :worn="directory.worn(message.sender)" :owner="behind ? message.sender.owner : null" :size="36" />
            <AppAvatar v-else-if="message.sender.type === 'user'" :user="message.sender" :size="36" />
            <AppAvatar v-else :group="t('common.label.system')" :size="36" />
            <span class="grow">
              <span class="who small wrap"
                ><strong>{{ from(message) }}</strong
                ><PublicBadge v-if="directory.isPublic(message.sender.id, message.sender.public)" /><span v-if="behind" class="muted">{{ behind }}</span
                ><span class="muted">{{ label }}</span><time class="muted" :datetime="message.created_at">{{ dateTime(message.created_at) }}</time></span
              >
              <span v-if="message.file && name" class="wrap text file-hit"
                ><AppIcon name="file" :size="18" /><I18nT keypath="search.file.text" tag="span" scope="global"
                  ><template #name
                    ><strong>{{ name.before }}<mark v-if="name.hit">{{ name.hit }}</mark>{{ name.after }}</strong></template
                  ><template #details
                    ><span class="muted"><FaceText :say="(faces) => t('search.file.details', { size: fileSize(message.file!.size), note: fileNote(message.file!, now, faces) })" /></span></template
                  ></I18nT
                ></span
              >
              <span v-if="whole.has(message.id)" class="wrap text all"><FaceText :say="say.full" /></span>
              <span v-else-if="message.text || !message.file" class="wrap text"><FaceText :say="say.before" /><mark v-if="text.hit"><FaceText :say="say.hit" /></mark><FaceText :say="say.after" /></span>
            </span>
          </RouterLink>
          <div v-if="text.cut || (message.file && fileState(message.file, now) === 'ready')" class="more">
            <button
              v-if="text.cut"
              type="button"
              class="link-btn small"
              :aria-expanded="whole.has(message.id)"
              :aria-label="t(whole.has(message.id) ? 'search.whole.hideAria' : 'search.whole.showAria', { sender: from(message), time: dateTime(message.created_at) })"
              @click="whole.has(message.id) ? whole.delete(message.id) : whole.add(message.id)"
            >
              {{ whole.has(message.id) ? t('search.whole.hide') : t('search.whole.show') }}
            </button>
            <a
              v-if="message.file && fileState(message.file, now) === 'ready'"
              class="link-btn small"
              :href="fileUrl(message.file.id)"
              :download="message.file.name"
              :aria-label="t('search.download.aria', { name: message.file.name })"
              >{{ t('search.download.label') }}</a
            >
          </div>
        </li>
      </ul>
      <button v-if="!empty && next" type="button" class="btn" :disabled="loading" @click="results.more()">{{ loading ? t('common.loading') : t('search.more') }}</button>
    </div>
  </div>
</template>

<style scoped>
.filters {
  display: flex;
  flex-wrap: wrap;
  gap: 0.625rem;
}
.filters > .field {
  flex: 1 1 10rem;
}
.error:empty {
  display: none;
}
.hits {
  gap: 0;
  padding: 0.5rem;
}
.hits .entry {
  align-items: flex-start;
}
.who {
  display: flex;
  flex-wrap: wrap;
  gap: 0 0.625rem;
}
.text {
  display: block;
}
.text.all {
  white-space: pre-wrap;
}
.more {
  display: flex;
  flex-wrap: wrap;
  gap: 0 1rem;
  margin-left: 3.375rem;
}
.file-hit {
  display: flex;
  align-items: flex-start;
  gap: 0.375rem;
}
.file-hit .icon {
  margin-top: 0.1875rem;
  color: var(--navy);
}
mark {
  padding: 0 1px;
  background: var(--gold-bright);
  color: var(--ink);
}
</style>
