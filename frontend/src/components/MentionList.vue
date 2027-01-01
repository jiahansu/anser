<script setup lang="ts">
/** Who can be called by name, by what is typed behind the `@`: agents and people, in a private chat groups too. Stands over the
    message box, which keeps the focus and the keys (MessageComposer.vue). */
import { computed, nextTick, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import type { Mention, Nameable, NameableAgent, NameableGroup, UserRef } from '../api/types.ts'
import { byName, t } from '../i18n/index.ts'
import { announce } from '../lib/a11y.ts'
import { whose } from '../lib/format.ts'
import { usePeople } from '../lib/people.ts'
import { sought } from '../lib/sought.ts'
import { useDirectory } from '../stores/directory.ts'
import { useSession } from '../stores/session.ts'
import AppAvatar from './AppAvatar.vue'

/** `partner`: the other one of a private chat, whom the hub takes as little as the reader. `making`: an input method is at work, and
    what it has so far is no name yet. */
const props = defineProps<{ id: string; who: Nameable; partner?: string; query: string; making: boolean }>()
const emit = defineEmits<{ pick: [Mention] }>()
const directory = useDirectory()
const session = useSession()

/** Nobody reads on to the end of more. */
const MOST = 50
/** A blank at the end counts: behind a whole name it says that the name is over. */
const needle = computed(() => sought(props.query) + (/\s$/.test(props.query) ? ' ' : ''))
const { people: everybody } = usePeople(() => (props.who.everybody ? needle.value.trim() : ''))
watch(() => props.who.everybody, (all) => all && !directory.people && void directory.loadPeople().catch(() => {}), { immediate: true })

interface Row extends Mention {
  group?: NameableGroup
  agent?: NameableAgent
  user?: UserRef
}
const found = computed<Row[]>(() => {
  const groups = [...props.who.groups].sort((a, b) => byName(a.name, b.name))
  const agents = [...props.who.agents].sort((a, b) => Number(!!b.is_lead) - Number(!!a.is_lead) || byName(a.name, b.name))
  const people = [...(props.who.everybody ? everybody.value : props.who.people)].sort((a, b) => byName(a.name, b.name))
  const rows: (Row & { texts: string[] })[] = [
    ...groups.map((group) => ({ type: 'group' as const, id: group.id, name: group.name, group, texts: [group.name] })),
    ...agents.map((agent) => ({ type: 'agent' as const, id: agent.id, name: agent.name, agent, texts: [agent.name, agent.own_name ?? ''] })),
    ...people.filter(({ id }) => id !== session.me?.id && id !== props.partner).map((user) => ({ type: 'user' as const, id: user.id, name: user.name, user, texts: [user.name, user.email] })),
  ]
  const at = (texts: string[]) => Math.min(...texts.map((text) => sought(text).indexOf(needle.value)).map((k) => (k < 0 ? Infinity : Math.min(k, 1))))
  return rows
    .map((row) => ({ row, rank: at(row.texts) }))
    .filter(({ rank }) => rank < Infinity)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, MOST)
    .map(({ row }) => row)
})
const rows = shallowRef<Row[]>([])
// Both: a word may end as it stood there in the making, and `found` stays the same then.
watch([found, () => props.making] as const, ([now, making]) => (now.length || !making) && (rows.value = now), { immediate: true })

const active = ref(0)
/** By a key. The first row is marked by itself, and nobody chose it. */
let chosen = false
/** People come from the hub while the list is open: whoever was chosen stays so. */
watch([needle, rows] as const, ([now, all], [before, old]) => {
  if (now !== before) chosen = false
  const was = chosen ? old[active.value] : undefined
  active.value = Math.max(0, all.findIndex(({ type, id }) => type === was?.type && id === was.id))
  chosen &&= all[active.value]?.id === was?.id
  inView()
})
const rowId = (k: number) => `${props.id}-${k}`
const list = useTemplateRef<HTMLElement>('list')
const inView = () => void nextTick(() => list.value?.children[active.value]?.scrollIntoView({ block: 'nearest' }))
function move(step: number): void {
  const { length } = rows.value
  if (!length) return
  active.value = (active.value + step + length) % length
  chosen = true
  inView()
}
function pick(row = rows.value[active.value]): void {
  if (row) emit('pick', { type: row.type, id: row.id, name: row.name })
}
watch(() => rows.value.length, (n) => n && void announce(t('composer.mention.found', { n })), { immediate: true })

/** Only over the conversation: never over the box, and not out of the window on a phone whose keyboard is up. */
const room = ref('')
onMounted(() => {
  const box = list.value?.parentElement
  const top = Math.max(box?.closest('.pane')?.getBoundingClientRect().top ?? 0, window.visualViewport?.offsetTop ?? 0)
  if (box) room.value = `${Math.max(88, box.getBoundingClientRect().top - top - 8)}px`
})
defineExpose({ size: computed(() => rows.value.length), activeId: computed(() => (rows.value.length ? rowId(active.value) : undefined)), move, pick })
</script>

<template>
  <ul v-show="rows.length" :id="id" ref="list" class="names" role="listbox" :aria-label="t('composer.mention.aria')" :style="{ '--room': room }">
    <!-- The box keeps the focus, and a phone its keyboard. -->
    <li v-for="(row, k) in rows" :id="rowId(k)" :key="row.type + row.id" role="option" :aria-selected="k === active" @mousedown.prevent @click="pick(row)">
      <AppAvatar v-if="row.group" :group="row.group" :size="32" />
      <AppAvatar v-else-if="row.agent" :brand="row.agent.brand" :worn="row.agent.look" :size="32" />
      <AppAvatar v-else :user="row.user!" :size="32" />
      <span class="who"
        ><strong class="clip">{{ row.name }}</strong><span class="small sub clip">{{ row.group ? t('common.label.group') : row.agent ? whose(row.agent.owner, session.me?.id) : row.user!.email }}</span></span
      >
    </li>
  </ul>
</template>

<style scoped>
.names {
  position: absolute;
  z-index: 3;
  inset: auto 0 calc(100% + 0.375rem);
  max-height: min(17rem, var(--room, 17rem));
  margin: 0;
  padding: 0.25rem;
  box-sizing: border-box;
  overflow-y: auto;
  overscroll-behavior: contain;
  list-style: none;
  border: 1px solid var(--edge);
  border-radius: 14px;
  background: var(--white);
  box-shadow: 0 0.5rem 1.5rem rgb(19 41 75 / 0.25);
}
li {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  min-height: 2.75rem;
  padding: 0.25rem 0.625rem;
  box-sizing: border-box;
  border-radius: 10px;
  cursor: pointer;
}
li:hover {
  background: var(--tint);
}
li[aria-selected='true'] {
  background: var(--tile);
}
.who {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.35;
}
@media (forced-colors: active) {
  li[aria-selected='true'] {
    outline: 2px solid Highlight;
    outline-offset: -2px;
  }
}
</style>
