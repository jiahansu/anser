<script setup lang="ts">
/** One button that opens the list of the languages, however many there are. The button says what it is for in the language
    of the page and in English, for whoever cannot read the page; each language is named in its own words and in English.
    A choice stays in this browser and applies at once. */
import { computed, onBeforeUnmount, ref, useId } from 'vue'
import { inEnglish, LANGUAGES, LOCALES, locale, nameInEnglish, setLocale, t, type AppLocale } from '../i18n/index.ts'
import { announce } from '../lib/a11y.ts'
import AppIcon from './AppIcon.vue'

const id = useId()
const button = ref<HTMLElement>()
const menu = ref<HTMLElement>()
const open = ref(false)
const english = computed(() => inEnglish('language.label'))
const own = (item: AppLocale) => t(`language.name.${item}`)

/** Under the button, or above it where there is more room; never higher than that room. */
function place(): void {
  const [box, list] = [button.value!.getBoundingClientRect(), menu.value!]
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
  const [above, below] = [box.top - rem, document.documentElement.clientHeight - box.bottom - rem]
  const down = below >= Math.min(above, (LOCALES.length * 2.75 + 0.75) * rem)
  Object.assign(list.style, {
    left: `${box.left}px`,
    width: `${box.width}px`,
    top: down ? `${box.bottom + rem / 4}px` : 'auto',
    bottom: down ? 'auto' : `${document.documentElement.clientHeight - box.top + rem / 4}px`,
    maxHeight: `${down ? below : above}px`,
  })
}
function follow(on: boolean): void {
  const act = on ? window.addEventListener : window.removeEventListener
  act('resize', place)
  act('scroll', place, true)
}
onBeforeUnmount(() => follow(false))

const items = () => [...menu.value!.querySelectorAll<HTMLElement>('[role=menuitemradio]')]
function onToggle(event: Event): void {
  open.value = (event as ToggleEvent).newState === 'open'
  follow(open.value)
  if (open.value) items()[LOCALES.indexOf(locale.value)]?.focus()
}
function onKey(event: KeyboardEvent): void {
  const all = items()
  const at = all.indexOf(document.activeElement as HTMLElement)
  const next = { ArrowDown: (at + 1) % all.length, ArrowUp: (at - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[event.key]
  // The focus goes back to the button, and on from there.
  if (event.key === 'Tab') menu.value!.hidePopover()
  if (next === undefined) return
  event.preventDefault()
  all[next]!.focus()
}

async function choose(next: AppLocale): Promise<void> {
  const before = locale.value
  menu.value!.hidePopover()
  await setLocale(next, true)
  if (next !== before) announce(t('language.changed'))
}
</script>

<template>
  <div class="language">
    <button ref="button" type="button" class="btn" :popovertarget="id" aria-haspopup="menu" :aria-expanded="open" @keydown.down.prevent="menu!.showPopover()">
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
      class="menu"
      popover
      role="menu"
      :aria-label="t('language.label')"
      @beforetoggle="($event as ToggleEvent).newState === 'open' && place()"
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
.menu {
  position: fixed;
  inset: auto;
  margin: 0;
  box-sizing: border-box;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0.25rem;
  border: 1px solid var(--edge);
  border-radius: 8px;
  background: var(--white);
  color: var(--ink);
  box-shadow: 0 0.5rem 1.5rem rgb(19 41 75 / 0.25);
}
.option {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 2.75rem;
  box-sizing: border-box;
  padding: 0.25rem 0.5rem;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--ink);
  text-align: left;
  cursor: pointer;
}
.option:hover {
  background: var(--tint);
}
.option:focus-visible {
  outline-offset: -3px;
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
