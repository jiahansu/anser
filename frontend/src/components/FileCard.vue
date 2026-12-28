<script setup lang="ts">
/** A shared file inside its message (section 13): what it is, a picture also to see, a video or a sound to play, how long it
    stays, download, and delete for those who may. */
import { computed, nextTick, ref, watch } from 'vue'
import { I18nT } from 'vue-i18n'
import { api, fileUrl } from '../api/index.ts'
import { type ApiError, errorText } from '../api/client.ts'
import type { FileOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { useNow } from '../lib/clock.ts'
import { dateTime, fileNote, fileSize, fileState, playTime } from '../lib/format.ts'
import { canPlay } from '../lib/media.ts'
import { hasPreview, pictureOf } from '../lib/pictures.ts'
import { toast } from '../lib/toast.ts'
import { useChats } from '../stores/chats.ts'
import { useThreads } from '../stores/threads.ts'
import ActionRow from './ActionRow.ts'
import AppIcon from './AppIcon.vue'
import ConfirmDialog from './ConfirmDialog.vue'
import MediaPlayer from './MediaPlayer.vue'
import PictureDialog from './PictureDialog.vue'
import StillPicture from './StillPicture.vue'

const props = defineProps<{ file: FileOut }>()
const now = useNow()
const chats = useChats()
const threads = useThreads()
const root = ref<HTMLElement>()
const state = computed(() => fileState(props.file, now.value))
/** The dialog exists from the first click on, and stays: the button may go while it is open. */
const asked = ref(false)
const asking = ref(false)
const undrawn = ref(false)
const pictured = computed(() => state.value === 'ready' && !undrawn.value && hasPreview(props.file))
const looked = ref(false)
const looking = ref(false)
const unplayable = ref(!!props.file.play && !canPlay(props.file.play))
/** Players that failed. The next one begins with its button again. */
const failures = ref(0)
/** Why the last one did, when it was not for the browser. */
const refusal = ref<ApiError>()

/** Gone while the keys were in it, a player leaves them to its file. */
watch(
  () => [state.value, failures.value],
  () => {
    if (root.value !== document.activeElement && root.value?.contains(document.activeElement)) void settle()
  },
)

function onFailed(reason: ApiError | null): void {
  failures.value++
  unplayable.value = !reason
  refusal.value = reason ?? undefined
  // Expired or deleted: the file says so itself.
  if (reason) void threads.refreshFile(props.file.id).catch(() => {})
}

/** Ionic hands the focus back to the button that opened the dialog, which is gone by then: the file takes it after that. */
const settle = () => nextTick(() => root.value?.focus())

async function remove(): Promise<void> {
  const { id, name } = props.file
  try {
    await api.deleteFile(id)
    void toast(t('file.delete.done', { name }))
  } finally {
    // Also after a refusal: somebody else deleted it, or its time ran out.
    await threads.refreshFile(id).catch(() => {})
    void chats.load().catch(() => {})
  }
}
</script>

<template>
  <div ref="root" class="file" :data-state="state" role="group" tabindex="-1" :aria-label="t('status.line.file', { name: file.name })">
    <div class="box">
      <button v-if="pictured" type="button" class="picture" :aria-label="t('file.picture.aria', { name: file.name })" @click="looked = looking = true">
        <StillPicture :load="() => pictureOf(file)" :side="800" @failed="undrawn = true" />
      </button>
      <MediaPlayer v-else-if="file.play && state === 'ready' && !unplayable" :id="file.id" :key="failures" class="player" :name="file.name" :media="file.play" @play="refusal = undefined" @failed="onFailed" />
      <AppIcon v-else name="file" :size="30" :weight="1.6" />
      <!-- It stands still here; what moves is in the file. -->
      <span v-if="pictured && file.picture === 'image/gif'" class="gif tiny">{{ t('file.picture.gif') }}</span>
      <div class="about">
        <strong class="wrap">{{ file.name }}</strong>
        <I18nT v-if="state === 'deleted' && file.deleted_at" keypath="file.factsDeleted" tag="span" class="small sub wrap" scope="global">
          <template #size>{{ fileSize(file.size) }}</template>
          <template #note>{{ fileNote(file, now) }}</template>
          <template #when
            ><time :datetime="file.deleted_at">{{ dateTime(file.deleted_at) }}</time></template
          >
        </I18nT>
        <I18nT v-else :keypath="file.play?.seconds ? 'file.factsPlay' : 'file.facts'" tag="span" class="small sub wrap" scope="global">
          <template #length>{{ playTime(file.play?.seconds ?? 0) }}</template>
          <template #size>{{ fileSize(file.size) }}</template>
          <template #note
            ><time v-if="state === 'ready'" :datetime="file.expires_at">{{ fileNote(file, now) }}</time
            ><template v-else>{{ fileNote(file, now) }}</template></template
          >
        </I18nT>
        <span v-if="state === 'ready' && (unplayable || refusal)" class="small wrap" :class="{ error: refusal }" :role="failures ? 'alert' : undefined">{{ refusal ? errorText(refusal) : t('file.play.impossible') }}</span>
      </div>
      <ActionRow v-if="state === 'ready'" class="does">
        <a class="btn" :href="fileUrl(file.id)" :download="file.name" :aria-label="t('file.download.aria', { name: file.name })"><AppIcon name="download" :size="18" />{{ t('file.download.action') }}</a>
        <button v-if="file.can_delete" type="button" class="btn danger" :aria-label="t('file.delete.aria', { name: file.name })" @click="asked = asking = true">
          {{ t('common.action.delete') }}
        </button>
      </ActionRow>
    </div>
    <PictureDialog v-if="looked" v-model:open="looking" :file="file" />
    <ConfirmDialog v-if="asked" v-model:open="asking" :title="t('common.confirm.delete', { name: file.name })" :action="t('common.action.delete')" danger :run="remove" @done="settle">
      <p>{{ t('file.delete.effect') }}</p>
      <p>{{ t('file.delete.final') }}</p>
    </ConfirmDialog>
  </div>
</template>

<style scoped>
.file {
  container-type: inline-size;
  margin-top: 0.25rem;
  border-radius: 10px;
}
.box {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 0.75rem;
  padding: 0.625rem 0.75rem;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--tint);
  color: var(--ink);
}
.box > .icon {
  color: var(--navy);
}
/* Its height is known before the picture is: nothing moves when it comes. */
.picture {
  flex: 0 0 100%;
  display: grid;
  place-items: center;
  height: 12rem;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: var(--tile);
  cursor: zoom-in;
  overflow: hidden;
}
.picture canvas {
  max-width: 100%;
  max-height: 12rem;
}
.gif {
  position: absolute;
  top: 1rem;
  left: 1.125rem;
  padding: 0 0.375rem;
  border-radius: 4px;
  background: var(--navy);
  color: var(--white);
  font-weight: 700;
  pointer-events: none;
}
.player {
  flex: 0 0 100%;
}
.about {
  /* Beside the icon down to a 320 px phone. */
  flex: 1 1 6.5rem;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.sub {
  color: var(--muted);
}
.does {
  flex: 1 0 100%;
}
@container (width >= 29rem) {
  .does {
    flex: 0 1 auto;
  }
}
/* Both on one line on a phone, in English too. */
.does .btn {
  gap: 0.25rem;
  padding-inline: 0.375rem;
}
/* Gone: the name stays as a record, no longer as something to take. */
.file:not([data-state='ready']) .box {
  border-style: dashed;
  border-color: var(--edge);
}
.file:not([data-state='ready']) :is(.box > .icon, strong) {
  color: var(--muted);
}
/* A phone with text at 200%: words before decoration. */
@container (width < 10rem) {
  .box {
    gap: 0.375rem;
    padding: 0.375rem;
  }
  .icon {
    display: none;
  }
  .about {
    flex-basis: 100%;
  }
  .does .btn {
    padding: 0.25rem;
  }
}
</style>
