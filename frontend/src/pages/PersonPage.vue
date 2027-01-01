<script setup lang="ts">
/** The private chat with another person. No agent is in it. */
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { api } from '../api/index.ts'
import type { MessageOut } from '../api/types.ts'
import AppAvatar from '../components/AppAvatar.vue'
import AppIcon from '../components/AppIcon.vue'
import FailedNote from '../components/FailedNote.vue'
import MessageComposer from '../components/MessageComposer.vue'
import MessageList from '../components/MessageList.vue'
import PaneHeader from '../components/PaneHeader.vue'
import { t } from '../i18n/index.ts'
import { useChats } from '../stores/chats.ts'
import { useDirectory } from '../stores/directory.ts'

const props = defineProps<{ uid: string }>()
const route = useRoute()
const chats = useChats()
const directory = useDirectory()
const composer = ref<InstanceType<typeof MessageComposer>>()
const error = computed(() => directory.failures.get(`p:${props.uid}`) ?? '')
const detail = computed(() => directory.persons.get(props.uid))
/** The list of chats knows them before they are read here. */
const known = computed(() => detail.value ?? chats.chats?.people.find(({ person }) => person.id === props.uid))
const person = computed(() => known.value?.person)

const load = () => directory.loadPerson(props.uid).catch(() => {})
watch(() => props.uid, load, { immediate: true })

/* As in DirectPage.vue: only what was really in view is read. */
let marked = ''
async function seen(message: MessageOut): Promise<void> {
  if (marked === message.id) return
  marked = message.id
  chats.clearUnread(`p:${props.uid}`)
  await api.markPersonRead(props.uid, message.id).catch(() => (marked = ''))
}
watch(() => props.uid, () => (marked = ''))
</script>

<template>
  <PaneHeader :title="person?.name ?? t('common.label.user')" :back="{ to: '/chats', label: t('common.back.chats') }">
    <template v-if="person" #mark><AppAvatar :user="person" :size="36" /></template>
    <template #subtitle><template v-if="person"><span class="address">{{ person.email }}</span><AppIcon name="lock" :size="15" class="lock" />{{ t('person.seen') }}</template><template v-else>{{ error ? t('common.state.notFound') : t('common.loading') }}</template></template>
  </PaneHeader>
  <template v-if="person">
    <MessageList :key="uid" :thread-key="`p:${uid}`" :name="person.name" context="direct" :target="String(route.query.m ?? '')" :writable="!known!.disabled" :read-up-to="detail?.read_up_to" @seen="seen" @reply="composer?.answer($event)" />
    <p v-if="known!.disabled" class="closed small muted">{{ t('person.disabled', { name: person.name }) }}</p>
    <MessageComposer v-else ref="composer" :key="uid" :thread-key="`p:${uid}`" :person="person" />
  </template>
  <div v-else class="pane-body paper pad">
    <div v-if="error" class="column">
      <div class="card">
        <FailedNote :text="error" @retry="load" />
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Anybody can take any name: this is who it is. */
.address {
  display: block;
  color: var(--ink);
}
.lock {
  margin-right: 0.25rem;
  vertical-align: -0.125em;
}
.closed {
  padding: 0.75rem 1rem;
  border-top: 1px solid var(--line);
}
</style>
