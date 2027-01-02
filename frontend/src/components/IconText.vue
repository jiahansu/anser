<script lang="ts">
import type { MessageKey } from '../i18n/index.ts'
import type { IconName } from './AppIcon.vue'

/** What the button with this icon says of itself where the sentences lead (held against the components by
    `tests/unit/help.test.ts`). */
export const BUTTONS = {
  chats: 'common.action.chat',
  clip: 'composer.files.attach',
  download: 'file.download.action',
  info: 'common.action.viewAgent',
  joinAgent: 'addAgent.title',
  joinGroup: 'joinGroup.action',
  newAgent: 'agentList.connect',
  newGroup: 'chatList.create.title',
  newPerson: 'common.action.inviteColleague',
  pause: 'groupInfo.pause.action',
  pencil: 'groupIcon.agent.change',
  people: 'group.infoLink',
  trash: 'agentInfo.remove.action',
} as const satisfies Partial<Record<IconName, MessageKey>>
</script>

<script setup lang="ts">
/** A paragraph that says where to press. A value of its message named like an icon (`{trash}`) is that icon with the name
    of its button behind it, in quotation marks; every other value comes in `values`. */
import { I18nT } from 'vue-i18n'
import { quoted, t } from '../i18n/index.ts'
import AppIcon from './AppIcon.vue'

defineProps<{ keypath: MessageKey; values?: Record<string, string> }>()
</script>

<template>
  <I18nT :keypath="keypath" tag="p" scope="global">
    <!-- With the first character: no line ends between the icon and its name. -->
    <template v-for="(label, icon) in BUTTONS" :key="icon" #[icon]><span class="start"><AppIcon :name="icon" :size="20" />{{ quoted(t(label)).slice(0, 1) }}</span>{{ quoted(t(label)).slice(1) }}</template>
    <template v-for="(value, name) in values" :key="name" #[name]>{{ value }}</template>
  </I18nT>
</template>

<style scoped>
.start {
  white-space: nowrap;
}
.icon {
  margin-inline: 0.125rem;
  color: var(--navy);
  vertical-align: -0.25em;
}
</style>
