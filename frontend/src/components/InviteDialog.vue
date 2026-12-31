<script setup lang="ts">
/** Its owner asks somebody in: a user of the hub, or an address that nobody here has yet. Which of the two an address is,
    is not said further than "not using Anser yet": the hub answers alike for unknown, waiting and disabled accounts. */
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { GroupDetail, UserRef } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { faced } from '../lib/faces.ts'
import { useSession } from '../stores/session.ts'
import ActionRow from './ActionRow.ts'
import AppAvatar from './AppAvatar.vue'
import AppDialog from './AppDialog.vue'
import CopyButton from './CopyButton.vue'
import FaceText from './FaceText.vue'
import FailedNote from './FailedNote.vue'
import IconButton from './IconButton.vue'

/** The hub looks from this many characters on. */
const LEAST = 2
const PAUSE_MS = 200
const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ group: GroupDetail }>()
const emit = defineEmits<{ invited: [] }>()
const session = useSession()
const typed = ref('')
const needle = computed(() => typed.value.trim().toLowerCase())
/** What the hub found, and for which text: while somebody types, the rows before stay. */
const found = ref<{ asked: string; users: UserRef[] }>({ asked: '', users: [] })
const error = ref('')
/** The search failed: it is offered once more. */
const again = ref(false)
const busy = ref('')
const done = ref('')
const box = ref<HTMLElement>()
const field = ref<HTMLInputElement>()
const link = computed(() => `${location.origin}/g/${props.group.id}`)

const inside = computed(() => new Set((props.group.people ?? []).map((one) => one.id)))
const free = computed(() => found.value.users.filter((user) => !inside.value.has(user.id)))
const already = computed(() => found.value.users.filter((user) => inside.value.has(user.id)))
const settled = computed(() => found.value.asked === needle.value && needle.value.length >= LEAST)
const waiting = computed(() => (props.group.invited ?? []).some((one) => one.email === needle.value))
/** The hub leaves out whoever asks. */
const own = computed(() => needle.value === session.me?.email.toLowerCase())
/** Found by neither name nor e-mail: then by the address this person signs in with, which is what was typed. */
const byAddress = (user: UserRef) => user.email.toLowerCase() === needle.value || ![user.name, user.email].some((text) => text.toLowerCase().includes(needle.value))
/** A whole address that nobody here has. */
const stranger = computed(() => settled.value && !waiting.value && !own.value && ADDRESS.test(needle.value) && !found.value.users.some(byAddress))

let timer: ReturnType<typeof setTimeout> | undefined
watch(needle, (now) => {
  clearTimeout(timer)
  error.value = ''
  again.value = false
  if (now.length < LEAST) return void (found.value = { asked: '', users: [] })
  timer = setTimeout(() => void look(now), PAUSE_MS)
})
onScopeDispose(() => clearTimeout(timer))
async function look(asked: string): Promise<void> {
  error.value = ''
  again.value = false
  try {
    const { items } = await api.people(asked)
    if (needle.value === asked) found.value = { asked, users: items }
  } catch (reason) {
    if (needle.value !== asked) return
    error.value = errorText(reason)
    again.value = true
  }
}
function retry(): void {
  void look(needle.value)
  // The pressed button goes away.
  field.value?.focus()
}

watch(open, (now) => now && ([typed.value, error.value, done.value] = ['', '', '']))
async function invite(email: string, name: string): Promise<void> {
  if (busy.value) return
  busy.value = email
  error.value = ''
  again.value = false
  try {
    await api.invite(props.group.id, email)
    done.value = name
    emit('invited')
    // The pressed button went away.
    await nextTick()
    box.value?.closest('.dialog-body')?.querySelector<HTMLElement>('h2')?.focus()
  } catch (reason) {
    error.value = errorText(reason)
  } finally {
    busy.value = ''
  }
}
async function another(): Promise<void> {
  ;[typed.value, done.value] = ['', '']
  await nextTick()
  field.value?.focus()
}
</script>

<template>
  <AppDialog v-model:open="open" cross :title="done ? t('invite.done.title', { name: done }) : t('invite.title', { group: group.name })">
    <div v-if="done" ref="box" class="stack">
      <p>{{ t('invite.done.tell') }}</p>
      <div class="value"><strong class="wrap">{{ link }}</strong><CopyButton small :text="link" :what="t('invite.done.what')" /></div>
      <ActionRow decision>
        <button type="button" class="btn" @click="another">{{ t('invite.done.another') }}</button>
        <button type="button" class="btn primary" @click="open = false">{{ t('invite.done.close') }}</button>
      </ActionRow>
    </div>
    <template v-else>
      <p>{{ t('invite.reads') }}</p>
      <label class="field">{{ t('invite.field') }}<input ref="field" v-model="typed" class="input" type="text" inputmode="email" autocomplete="off" autocapitalize="none" spellcheck="false" /></label>
      <FailedNote v-if="error && again" :text="error" @retry="retry" />
      <p v-else-if="error" class="error" role="alert">{{ error }}</p>
      <ul v-if="free.length || stranger" class="rows slim found">
        <li v-for="user in free" :key="user.id" class="has-acts">
          <div class="row">
            <AppAvatar :user="user" :size="44" />
            <div class="grow wrap">
              <strong>{{ user.name }}</strong>
              <div class="small muted">{{ user.email }}</div>
            </div>
          </div>
          <IconButton class="primary" :disabled="!!busy" icon="newPerson" :size="24" :label="t('invite.aria', { name: user.name })" @click="invite(user.email, user.name)" />
        </li>
        <li v-if="stranger" class="has-acts">
          <div class="row">
            <AppAvatar :user="needle" :size="44" />
            <div class="grow wrap">
              <strong>{{ needle }}</strong>
              <div class="small muted">{{ t('common.state.notUsing') }}</div>
            </div>
          </div>
          <IconButton class="primary" :disabled="!!busy" icon="newPerson" :size="24" :label="t('invite.aria', { name: needle })" @click="invite(needle, needle)" />
        </li>
      </ul>
      <div class="muted" role="status">
        <p v-for="user in already" :key="user.id"><FaceText :say="(faces) => t('invite.inside', { name: faced(user.name, user, faces) })" /></p>
        <p v-if="own">{{ t('invite.you') }}</p>
        <p v-else-if="waiting">{{ t('invite.waiting', { name: needle }) }}</p>
        <p v-else-if="settled && !found.users.length && !stranger">{{ t('invite.none') }}</p>
      </div>
    </template>
  </AppDialog>
</template>

<style scoped>
.found {
  max-height: 40vh;
  overflow-y: auto;
}
li {
  padding: 0.375rem 0;
}
[role='status']:empty {
  display: none;
}
</style>
