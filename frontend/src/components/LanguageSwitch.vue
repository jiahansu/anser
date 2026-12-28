<script setup lang="ts">
/** One button that opens the list of the languages, however many there are. The button says what it is for in the language
    of the page and in English, for whoever cannot read the page; each language is named in its own words and in English.
    A choice stays in this browser and applies at once. */
import { computed, ref, useId } from 'vue'
import { inEnglish, LANGUAGES, LOCALES, locale, nameInEnglish, setLocale, t, type AppLocale } from '../i18n/index.ts'
import { announce } from '../lib/a11y.ts'
import { useMenu } from '../lib/menu.ts'
import AppIcon from './AppIcon.vue'

const id = useId()
const button = ref<HTMLElement>()
const menu = ref<HTMLElement>()
const { open, show, close, onBefore, onToggle, onKey } = useMenu(button, menu, { count: () => LOCALES.length, at: () => LOCALES.indexOf(locale.value) })
const english = computed(() => inEnglish('language.label'))
const own = (item: AppLocale) => t(`language.name.${item}`)

async function choose(next: AppLocale): Promise<void> {
  const before = locale.value
  close()
  await setLocale(next, true)
  if (next !== before) announce(t('language.changed'))
}
</script>

<template>
  <div class="language">
    <button ref="button" type="button" class="btn" :popovertarget="id" aria-haspopup="menu" :aria-expanded="open" @keydown.down.prevent="show">
      <AppIcon name="globe" />
      <span class="words">
        <span class="what">{{ t('language.label') }}<template v-if="locale !== 'en'">{{ ' ' }}<span lang="en">{{ english }}</span></template></span>
        <span class="now" :lang="LANGUAGES[locale].spoken">{{ own(locale) }}</span>
      </span>
      <AppIcon name="unfold" :size="18" :weight="2.4" />
    </button>
    <div
      :id="id"
      ref="menu"
      class="pop-menu"
      popover
      role="menu"
      :aria-label="t('language.label')"
      @beforetoggle="onBefore"
      @toggle="onToggle"
      @keydown="onKey"
    >
      <button v-for="item in LOCALES" :key="item" type="button" class="option" role="menuitemradio" tabindex="-1" :aria-checked="item === locale" @click="choose(item)">
        <span class="names">
          <span class="own" :lang="LANGUAGES[item].spoken">{{ own(item) }}</span>
          <span v-if="nameInEnglish(item) !== own(item)" class="small muted" lang="en">{{ nameInEnglish(item) }}</span>
        </span>
        <AppIcon v-if="item === locale" name="check" :size="20" :weight="2.4" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.language {
  container: language / inline-size;
  display: flex;
  flex-direction: column;
}
.btn {
  text-align: left;
}
.words {
  flex: 1;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  column-gap: 0.625rem;
}
/* 320 px with text at 200%: the words need all of it. */
@container language (width < 9rem) {
  .icon {
    display: none;
  }
}
.now {
  color: var(--ink);
  font-weight: 400;
}
.option[aria-checked='true'] .own {
  color: var(--navy);
  font-weight: 700;
}
.names {
  flex: 1;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: 0.625rem;
}
/* All its letters from one font: the font of the other pages lacks some. */
:lang(zh-Hans) {
  font-family: var(--font-simplified);
}
</style>
