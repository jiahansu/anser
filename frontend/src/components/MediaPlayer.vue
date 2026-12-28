<script setup lang="ts">
/** A video or a sound of a message, with the browser's own controls. Not a byte of it is asked for before somebody presses
    play; then the browser fetches the parts it needs, and seeks in the same way. */
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import { ApiError } from '../api/client.ts'
import { playUrl } from '../api/index.ts'
import type { Playable } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { hearOnly, isVideo, refused, release } from '../lib/media.ts'
import AppIcon from './AppIcon.vue'

const props = defineProps<{ id: string; name: string; media: Playable }>()
/** This browser does not show it, or: it was not to be had, or broke off. */
const emit = defineEmits<{ failed: [reason: ApiError | null] }>()
const player = ref<HTMLVideoElement | HTMLAudioElement>()
const video = computed(() => isVideo(props.media))
const started = ref(false)

async function start(): Promise<void> {
  started.value = true
  await nextTick()
  // The pressed button is gone; the player takes the keys from here.
  player.value?.focus()
  // Refused or broken: `error` says so.
  await player.value?.play().catch(() => {})
}

/** A browser that knows only the sound of a video plays that, and calls it no error. */
function onLoaded(): void {
  const { value } = player
  if (value instanceof HTMLVideoElement && !value.videoWidth) emit('failed', null)
}

async function onError(): Promise<void> {
  const broken = player.value?.error?.code === MediaError.MEDIA_ERR_NETWORK ? new ApiError(0, 'NETWORK', '') : null
  emit('failed', (await refused(props.id)) ?? broken)
}

onBeforeUnmount(() => release(player.value))
</script>

<template>
  <button v-if="video && !started" type="button" class="screen" :aria-label="t('file.play.aria', { name })" @click="start">
    <span class="disc"><AppIcon name="play" :size="28" /></span>
  </button>
  <video v-else-if="video" ref="player" class="screen" :src="playUrl(id)" controls controlslist="nodownload" playsinline tabindex="0" :aria-label="name" @play="hearOnly(player!)" @loadeddata="onLoaded" @error="onError" />
  <audio v-else ref="player" :src="playUrl(id)" controls controlslist="nodownload" preload="none" :aria-label="name" @play="hearOnly(player!)" @error="onError" />
</template>

<style scoped>
/* As high before as after: nothing moves when it begins. */
.screen {
  display: grid;
  place-items: center;
  width: 100%;
  aspect-ratio: 16 / 9;
  min-height: 9rem;
  max-height: 20rem;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: var(--navy);
  object-fit: contain;
}
button {
  cursor: pointer;
}
.disc {
  display: grid;
  place-items: center;
  width: 3.5rem;
  height: 3.5rem;
  border-radius: 50%;
  background: var(--white);
  color: var(--navy);
}
audio {
  display: block;
  width: 100%;
  height: 3rem;
}
</style>
