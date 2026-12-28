<script setup lang="ts">
/**
 * The film of the help page: a picture of ours until somebody presses play, then YouTube's player in a frame. This frame is
 * the only thing in the app that asks another host (`frame-src` of nginx.conf allows that host and no other), so it is
 * made by the press and never before.
 */
import { computed, nextTick, ref, watch } from 'vue'
import still from '../assets/help/film.svg'
import { LANGUAGES, locale, t, type Film } from '../i18n/index.ts'
import AppIcon from './AppIcon.vue'

const PLAYER = 'https://www.youtube-nocookie.com/embed'
/** YouTube refuses to play for a page that does not say who it is (error 153), and this site sends no referrer to others:
    the frame alone sends the site's address, without the path. */
const REFERRER = 'strict-origin-when-cross-origin'

/** At least one of the two is there. */
const props = defineProps<{ films: Record<Film, string | null> }>()
/** The other film was asked for. */
const switched = ref(false)
const playing = ref(false)
const frame = ref<HTMLIFrameElement>()
const both = computed(() => !!props.films.zh && !!props.films.en)
/** The one whose voice the page's readers understand. */
const mine = computed(() => LANGUAGES[locale.value].film)
const own = computed(() => (both.value ? !switched.value : !!props.films[mine.value]))
const film = computed<Film>(() => (own.value ? mine.value : mine.value === 'en' ? 'zh' : 'en'))
const id = computed(() => props.films[film.value])
/** The film's subtitles are files on YouTube and not in the picture, so the player is told which to show: the page's
    language, or that of the voice. */
const subtitles = computed(() => (own.value ? locale.value : film.value === 'zh' ? 'zh-TW' : 'en'))
const source = computed(() => `${PLAYER}/${id.value}?${new URLSearchParams({ autoplay: '1', playsinline: '1', rel: '0', hl: locale.value, cc_load_policy: '1', cc_lang_pref: subtitles.value })}`)

watch(locale, () => {
  switched.value = false
  playing.value = false
})
function change(): void {
  switched.value = !switched.value
  playing.value = false
}
async function play(): Promise<void> {
  playing.value = true
  await nextTick()
  // The pressed button is gone; the player takes the keys from here.
  frame.value?.focus()
}
</script>

<template>
  <div class="stage">
    <iframe
      v-if="playing"
      ref="frame"
      :src="source"
      :title="own ? t('help.film.frame.own') : t('help.film.frame.other')"
      allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
      :referrerpolicy="REFERRER"
    ></iframe>
    <button v-else type="button" class="still" @click="play">
      <img :src="still" alt="" width="1280" height="720" />
      <span class="play"><AppIcon name="play" />{{ own ? t('help.film.play.own') : t('help.film.play.other') }}</span>
    </button>
  </div>
  <p v-if="!both && !own" class="small">{{ t('help.film.onlyOther') }}</p>
  <p class="small muted">{{ playing ? t('help.film.after') : t('help.film.before') }}</p>
  <div class="row wrap-row links">
    <button v-if="both" type="button" class="link-btn" @click="change">{{ own ? t('help.film.switch.other') : t('help.film.switch.own') }}</button>
    <a :href="`https://youtu.be/${id}`" target="_blank" rel="noopener" class="link-btn">{{ t('help.film.youtube') }}</a>
  </div>
</template>

<style scoped>
/* From edge to edge of its card. YouTube asks for 200 px each way at least: at 320 px that is more than 16:9 gives. With
   large text the button needs more height than that, and the picture grows with it. */
.stage {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  margin: 0 -1.25rem;
  background: var(--navy);
}
.stage::before {
  content: '';
  grid-area: 1 / 1;
  width: 100%;
  min-height: 200px;
  aspect-ratio: 16 / 9;
}
iframe,
.still {
  grid-area: 1 / 1;
  width: 100%;
  padding: 0;
  border: 0;
}
iframe {
  height: 100%;
}
.still {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  background: none;
  cursor: pointer;
}
.still:focus-visible {
  outline-color: var(--white);
  outline-offset: -5px;
}
img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.play {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  max-width: 90%;
  box-sizing: border-box;
  /* A tenth of the height, which is 9/16 of the width. */
  margin: 1rem 0 max(5.625%, 20px);
  padding: 0.625rem 1.25rem;
  border-radius: 1.5rem;
  background: var(--gold);
  color: var(--navy);
  font-weight: 700;
}
.links {
  gap: 0 1.25rem;
}
/* A phone with text at 200%: beside the sign a word would be cut in two. */
@container app (width < 16rem) {
  .play {
    flex-wrap: wrap;
  }
}
</style>
