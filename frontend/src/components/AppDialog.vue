<script setup lang="ts">
/** Ionic modal as a small centred dialog: focus trap, Escape, backdrop and focus return come from Ionic. */
import { IonModal } from '@ionic/vue'
import { onBeforeUnmount, ref, watch } from 'vue'
import { t } from '../i18n/index.ts'
import { dialogs } from '../lib/dialogs.ts'
import IconButton from './IconButton.vue'

const open = defineModel<boolean>('open', { required: true })
/** `sticky`: only its own button closes it. `cross`: a cross at its top right does, beside what the slot `acts` holds; no "Close" in its foot. `firm`: as `cross`, and a press beside it does not
    close it; the cross stays in view. `whole`: for a picture, the whole window and dark, always with the cross. */
const props = defineProps<{ title: string; sticky?: boolean; whole?: boolean; cross?: boolean; firm?: boolean }>()
/** Gone from the screen. Until then Ionic keeps the focus inside, so only now can it be sent somewhere else. */
const emit = defineEmits<{ closed: [] }>()
const body = ref<HTMLElement>()
function onClosed(): void {
  open.value = false
  emit('closed')
}

/** Ionic focuses its own wrapper: typing right after opening would go nowhere. What asks for it, the first field, else the heading. */
function onShown(): void {
  // Whoever was faster than the fading in stays where they are.
  if (body.value?.contains(document.activeElement)) return
  const field = body.value?.querySelector<HTMLElement>('[autofocus], input:not([type=checkbox], [type=radio], [type=file]), textarea, select')
  ;(field ?? body.value?.querySelector<HTMLElement>('h2'))?.focus()
}
const self = Symbol()
/** What a press beside it may not do, Ionic does not let Escape do either. */
function onKey(event: KeyboardEvent): void {
  if (event.key === 'Escape' && !event.isComposing && dialogs.value.at(-1) === self) open.value = false
}
function count(now: boolean): void {
  if (now === dialogs.value.includes(self)) return
  dialogs.value = now ? [...dialogs.value, self] : dialogs.value.filter((one) => one !== self)
  document.removeEventListener('keydown', onKey)
  if (now && props.firm) document.addEventListener('keydown', onKey)
}
watch(open, count, { immediate: true })
/** Ionic keeps an open one beside the page, where Vue does not find it: it would stay over the next page, and nothing in it work. */
onBeforeUnmount(() => {
  count(false)
  body.value?.closest('ion-modal')?.remove()
})
</script>

<template>
  <IonModal :is-open="open" :backdrop-dismiss="!sticky && !firm" :aria-label="title" class="dialog" :class="{ whole, firm }" @did-present="onShown" @did-dismiss="onClosed">
    <div ref="body" class="dialog-body">
      <div v-if="whole || cross || firm" class="dialog-head">
        <h2 tabindex="-1">{{ title }}</h2>
        <div class="dialog-acts">
          <slot name="acts" />
          <IconButton class="plain" icon="close" :size="24" :label="t('common.action.close')" @click="open = false" />
        </div>
      </div>
      <h2 v-else tabindex="-1">{{ title }}</h2>
      <slot />
    </div>
  </IonModal>
</template>

<style>
ion-modal.dialog {
  /* As large as the window: what is inside can ask for its height, too. */
  container: dialog / size;
  --width: min(27.5rem, calc(100% - 2rem));
  --height: auto;
  --max-height: calc(100% - 2rem);
  --border-radius: 14px;
  --background: var(--white);
  --backdrop-opacity: 0.45;
  --ion-backdrop-color: var(--navy);
  --box-shadow: 0 1.25rem 3rem rgb(19 41 75 / 0.35);
}
ion-modal.dialog.whole {
  --width: 100%;
  --height: 100%;
  --max-height: 100%;
  --border-radius: 0;
  --background: var(--night);
  --box-shadow: none;
}
/* One over another: Ionic would leave out what sets the upper one apart. */
ion-modal.dialog.show-modal ~ ion-modal.dialog.modal-default {
  --backdrop-opacity: 0.45;
  --box-shadow: 0 1.25rem 3rem rgb(19 41 75 / 0.35);
}
@media (forced-colors: active) {
  /* Shadow and shade are gone: a line says where one dialog ends, and which of two is on top. */
  ion-modal.dialog {
    --border-width: 2px;
    --border-style: solid;
    --border-color: CanvasText;
  }
}
.dialog-body {
  container: pane / inline-size;
  display: flex;
  flex-direction: column;
  gap: 1rem;
  padding: 1.25rem;
  overflow-y: auto;
}
.dialog-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: start;
  gap: 0.75rem;
}
/* With large text all of them go below the title. */
.dialog-acts {
  display: flex;
  align-items: inherit;
  gap: inherit;
}
/* The cross stays in view while it scrolls: this room is the head's. */
.firm .dialog-body {
  padding-top: 0;
}
.firm .dialog-head {
  position: sticky;
  z-index: 1;
  top: 0;
  margin: 0 -1.25rem -0.625rem;
  padding: 1.25rem 1.25rem 0.625rem;
  background: var(--white);
}
.dialog-head h2 {
  flex: 1 1 6rem;
  min-width: 0;
}
/* The cross itself, not its room for the finger, stands at the edge. */
.dialog-head .btn {
  margin: -0.5rem -0.625rem -0.5rem 0;
}
.dialog-body h2 {
  font-size: 1.25rem;
  line-height: 1.35;
  overflow-wrap: anywhere;
}
/* Nothing under the camera or the bar of a phone. */
.whole .dialog-body {
  box-sizing: border-box;
  gap: 0;
  height: 100%;
  padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
  overflow: hidden;
}
.whole .dialog-head {
  align-items: center;
  gap: min(0.25rem, 1vw);
  padding: 0.25rem min(0.5rem, 2vw) 0.25rem min(1rem, 4vw);
}
.whole .dialog-head h2 {
  overflow: hidden;
  font-size: 1rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.whole .dialog-head :is(h2, .btn) {
  color: var(--white);
}
.whole .dialog-head .btn {
  margin: 0;
}
.whole .dialog-head .btn:hover {
  background: var(--navy-raised);
}
.whole :focus-visible {
  outline-color: var(--white);
}
/* What went wrong, and the way back and the action under it. */
.dialog-foot {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
</style>
