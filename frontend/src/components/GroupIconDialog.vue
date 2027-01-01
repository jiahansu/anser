<script setup lang="ts">
/** Another icon, colour or picture for a group or an agent that exists. Sent once, with "Save": the arrow keys pass over many
    choices. A picture is saved where it is cut: whoever has cut one is done. */
import { computed, ref, shallowRef, watch } from 'vue'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { AgentOut, GroupColor, GroupIcon, GroupOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import type { Cut } from '../lib/cutting.ts'
import { OWN, wearing, worn } from '../lib/groupLook.ts'
import ActionRow from './ActionRow.ts'
import AppAvatar from './AppAvatar.vue'
import AppDialog from './AppDialog.vue'
import GroupIconPicker from './GroupIconPicker.vue'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ group: GroupOut; agent?: undefined } | { agent: AgentOut; group?: undefined }>()
/** `picture`: one of their own was sent. */
const emit = defineEmits<{ saved: [picture: boolean] }>()
const now = computed(() => {
  const { name, ...look } = props.group ?? { name: props.agent.name, ...props.agent.look }
  return { name, icon: look.icon ?? null, color: look.color ?? 'slate', picture: look.picture ?? null }
})
const icon = ref<string | null>(null)
const color = ref('')
/** As it was when the dialog opened: what is behind it is read again at every hint. */
let was: { icon: string | null; color: string } = { icon: null, color: '' }
const busy = ref(false)
const problem = shallowRef<unknown>(null)
const error = computed(() => (problem.value ? errorText(problem.value) : ''))
watch(open, (opens) => {
  if (opens) {
    was = { icon: now.value.picture ? OWN : now.value.icon, color: now.value.color }
    ;[icon.value, color.value] = [was.icon, was.color]
  }
  problem.value = null
})

const upload = ({ image }: Cut) => (props.group ? api.setGroupPicture(props.group.id, image) : api.setAgentPicture(props.agent.id, image))
function saved(picture: boolean): void {
  emit('saved', picture)
  open.value = false
}

/** What is to be sent. `OWN` is the picture that is worn already, one that was uploaded meanwhile, too: nothing to send. */
function change(): (() => Promise<unknown>) | null {
  const [newIcon, newColor] = [icon.value !== was.icon && icon.value !== OWN, color.value !== was.color]
  const look = { icon: icon.value as GroupIcon | null, color: color.value as GroupColor }
  // Only what was changed: a value of a later version stays, and so does what a colleague chose meanwhile.
  const patch = { ...(newIcon ? { icon: look.icon } : {}), ...(newColor ? { color: look.color } : {}) }
  if (props.agent) {
    const { id } = props.agent
    if (icon.value === OWN) return null
    if (icon.value === null) return newIcon ? () => api.setAgentLook(id, { icon: null }) : null
    // Its tile goes with an icon alone, and none is known while it wears none.
    if (was.icon === null || was.icon === OWN) patch.color = look.color
    return newIcon || newColor ? () => api.setAgentLook(id, patch) : null
  }
  const { id } = props.group
  return Object.keys(patch).length ? () => api.updateGroup(id, patch) : null
}

async function save(): Promise<void> {
  if (busy.value) return
  const call = change()
  if (!call) {
    open.value = false
    return
  }
  busy.value = true
  problem.value = null
  try {
    await call()
    saved(false)
  } catch (reason) {
    problem.value = reason
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AppDialog v-model:open="open" :title="agent ? t('groupIcon.agent.change') : t('groupIcon.change')">
    <form class="stack" novalidate @submit.prevent="save">
      <div class="row wrap-row">
        <AppAvatar v-if="agent" :brand="agent.brand" :worn="worn(icon, color, now.picture)" />
        <AppAvatar v-else :group="wearing(now.name, icon, color, now.picture)" />
        <strong class="grow wrap">{{ now.name }}</strong>
      </div>
      <GroupIconPicker v-model:icon="icon" v-model:color="color" :name="now.name" :brand="agent?.brand" :picture="now.picture" :action="t('common.action.save')" :take="upload" @took="saved(true)" />
      <div class="dialog-foot">
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <ActionRow decision>
          <button type="button" class="btn" @click="open = false">{{ t('common.action.cancel') }}</button>
          <button type="submit" class="btn primary" :disabled="busy">{{ t('common.action.save') }}</button>
        </ActionRow>
      </div>
    </form>
  </AppDialog>
</template>
