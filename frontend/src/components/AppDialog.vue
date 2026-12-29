<script setup lang="ts">
/** Ionic modal as a small centred dialog: focus trap, Escape, backdrop and focus return come from Ionic. */
import { IonModal } from '@ionic/vue'
import { onBeforeUnmount, ref } from 'vue'
import { t } from '../i18n/index.ts'
import AppIcon from './AppIcon.vue'

const open = defineModel<boolean>('open', { required: true })
/** `sticky`: only its own button closes it. `wide`: for a picture; a cross at its top right closes it, no button in its foot. */
defineProps<{ title: string; sticky?: boolean; wide?: boolean }>()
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
/** Ionic keeps an open one beside the page, where Vue does not find it: it would stay over the next page, and nothing in it work. */
onBeforeUnmount(() => body.value?.closest('ion-modal')?.remove())
</script>

<template>
  <IonModal :is-open="open" :backdrop-dismiss="!sticky" :aria-label="title" class="dialog" :class="{ wide }" @did-present="onShown" @did-dismiss="onClosed">
    <div ref="body" class="dialog-body">
      <div v-if="wide" class="dialog-head">
        <h2 tabindex="-1">{{ title }}</h2>
        <button type="button" class="btn plain icon-only" :aria-label="t('common.action.close')" @click="open = false"><AppIcon name="close" :size="24" /></button>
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
/* On a phone as wide as the window. */
ion-modal.dialog.wide {
  --width: min(60rem, max(100% - 2rem, min(100%, 40rem)));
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
/* Its cross and its buttons stay in view while it scrolls: this room is theirs. */
.wide .dialog-body {
  padding-block: 0;
}
.dialog-head {
  position: sticky;
  z-index: 1;
  top: 0;
  display: flex;
  align-items: start;
  gap: 0.75rem;
  margin: 0 -1.25rem -0.625rem;
  padding: 1.25rem 1.25rem 0.625rem;
  background: var(--white);
}
.dialog-head h2 {
  flex: 1;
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
/* What went wrong, and the way back and the action under it. */
.dialog-foot {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
</style>
