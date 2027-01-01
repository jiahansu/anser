<script setup lang="ts">
/** The colour and icon of a group or an agent, as two sets of radio buttons: one tab stop each, the arrow keys move inside, every choice
    is read by its name. A value of a later version is marked nowhere and stays until something else is chosen.
    A picture of one's own: chosen as a file, cut in a dialog of its own and handed to `take`; it is one more of the icons then. */
import { computed, ref, shallowRef, useId } from 'vue'
import { GROUP_COLORS, GROUP_ICONS, type Brand } from '../api/types.ts'
import { t, tCode } from '../i18n/index.ts'
import { cut, faithful, read, whole, type Cut, type Source, type View } from '../lib/cutting.ts'
import { OWN, tileStyle, wearing, worn } from '../lib/groupLook.ts'
import { byDecoder, isHeic, jpegOf } from '../lib/heic.ts'
import AppAvatar from './AppAvatar.vue'
import AppIcon from './AppIcon.vue'
import ConfirmDialog from './ConfirmDialog.vue'
import PictureCutter from './PictureCutter.vue'

const icon = defineModel<string | null>('icon', { required: true })
const color = defineModel<string>('color', { required: true })
const props = defineProps<{
  /** Of a group: its letters are the first choice. */
  name?: string
  /** Of an agent: the mark of its CLI is the first choice. */
  brand?: Brand
  /** Its own one, as an address: `OWN` among the icons. */
  picture: string | null
  /** On the button that ends the cutting, and what it does. A refusal is said there, and the cut stays as it is. */
  action: string
  take: (picture: Cut) => unknown
}>()
/** `took`: `take` went through, and the dialog for cutting is off the screen. */
const emit = defineEmits<{ took: [] }>()
const id = useId()
// Without a name of its own a code is offered as it is.
const icons = computed(() => [
  { value: null, label: props.brand ? t('groupIcon.agent.cli') : t('groupIcon.letters') },
  ...GROUP_ICONS.map((value) => ({ value, label: tCode('groupIcon.icon', value) ?? value })),
  ...(props.picture ? [{ value: OWN, label: t('groupIcon.picture.own') }] : []),
])
/** The mark of a CLI has its own colour and a picture covers the tile: for an agent there is none to choose then. Of a group it is kept. */
const fixed = computed(() => !!props.brand && (icon.value === null || icon.value === OWN))
const colors = computed(() => GROUP_COLORS.map((value) => ({ value, label: tCode('groupIcon.colors', value) ?? value })))

const file = ref<HTMLInputElement>()
const source = shallowRef<Source | null>(null)
const view = shallowRef<View>({ x: 0, y: 0, zoom: 1 })
const cutting = ref(false)
/** Of a photo of a phone: a second or two on a slow one. */
const reading = ref(false)
/** Why there is nothing to cut: the file, or this browser. */
const refused = ref<'file' | 'browser' | null>(null)
/** With these names a phone hands over a photo of its own kind (HEIC) as a JPEG. */
const kinds = computed(() => `image/png,image/jpeg,image/webp${byDecoder() ? ',image/heic,.heic,.heif' : ''}`)
/** As it is; a HEIC that this browser cannot draw as a JPEG, where the page can make one. */
const opened = async (chosen: File) => (await read(chosen)) ?? ((await isHeic(chosen)) ? jpegOf(chosen).then(read, () => null) : null)
async function onFile(): Promise<void> {
  const chosen = file.value?.files?.[0]
  if (!chosen || reading.value) return
  reading.value = true
  refused.value = null
  // Asked each time: some browsers let the person allow it, and ask only now.
  if (!faithful()) refused.value = 'browser'
  else if (!(source.value = await opened(chosen))) refused.value = 'file'
  // Else the same file, chosen once more, would be no change.
  if (file.value) file.value.value = ''
  reading.value = false
  if (!refused.value) {
    view.value = whole(source.value!)
    cutting.value = true
  }
}
const use = async () => props.take(await cut(source.value!, view.value))
</script>

<template>
  <div class="picker">
    <input ref="file" type="file" :accept="kinds" hidden @change="onFile" />
    <button type="button" class="btn" :aria-disabled="reading" @click="reading || file?.click()">
      <AppIcon name="picture" :size="20" />{{ reading ? t('common.loading') : t('groupIcon.picture.upload') }}
    </button>
    <p class="error small" role="alert">{{ refused === 'file' ? t('errors.INVALID_PICTURE') : refused ? t('groupIcon.picture.altered') : '' }}</p>
    <div class="choices" :class="{ fixed }" role="radiogroup" :aria-label="t('groupIcon.color')" :aria-disabled="fixed || undefined">
      <span v-for="item in colors" :key="item.value" class="choice" :class="{ on: !fixed && item.value === color }" role="none" :title="item.label">
        <input v-model="color" type="radio" :name="`${id}-color`" :value="item.value" :aria-label="item.label" :disabled="fixed" />
        <span class="swatch" :style="tileStyle(item.value)"><AppIcon v-if="!fixed && item.value === color" name="check" :size="20" :weight="2.6" /></span>
      </span>
    </div>
    <div class="choices" role="radiogroup" :aria-label="t('groupIcon.label')">
      <span v-for="item in icons" :key="item.value ?? ''" class="choice" :class="{ on: item.value === icon }" role="none" :title="item.label">
        <input v-model="icon" type="radio" :name="`${id}-icon`" :value="item.value" :aria-label="item.label" />
        <AppAvatar v-if="brand" :brand="brand" :worn="worn(item.value, color, picture)" :size="36" aria-hidden="true" />
        <AppAvatar v-else :group="wearing(name ?? '', item.value, color, picture)" :size="36" />
      </span>
    </div>
    <ConfirmDialog v-model:open="cutting" :title="t('groupIcon.picture.title')" :action="action" :run="use" @done="emit('took')">
      <PictureCutter v-if="source" v-model="view" :source="source" :round="!!brand" />
    </ConfirmDialog>
  </div>
</template>

<style scoped>
.picker {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}
/* Large text on a small screen: the words need all the room. */
@container dialog (width < 17rem) {
  .picker > .btn {
    padding-inline: 0.5rem;
  }
  .picker > .btn .icon {
    display: none;
  }
}
.choices {
  /* Six in a row, 44 px each on the smallest screen: for that it takes half a rem of the dialog's padding on both sides.
     Fewer only with larger text. */
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(max(2.75rem, 100% / 6), 1fr));
  row-gap: 0.25rem;
  margin: 0 -0.5rem;
}
.error:empty {
  display: none;
}
.choice {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  min-height: 2.875rem;
  border: 2px solid transparent;
  border-radius: 12px;
  cursor: pointer;
}
/* The real control lies over the whole choice, its frame included, unseen: a finger that explores and the frame of a
   screen reader meet it. The tooltip is on a span without a role: a `label` or the radio itself would say the name twice. */
.choice input {
  position: absolute;
  top: -2px;
  left: -2px;
  width: calc(100% + 4px);
  height: calc(100% + 4px);
  /* A tile with a picture is placed, too, and comes later. */
  z-index: 1;
  margin: 0;
  /* Else only the round button itself is hit. */
  appearance: none;
  opacity: 0;
  cursor: pointer;
}
.choice:hover {
  background: var(--tint);
}
.choices.fixed {
  opacity: 0.35;
}
.choices.fixed :is(.choice, input) {
  background: none;
  cursor: not-allowed;
}
/* The frame, not a colour of the tile, says what is chosen. */
.choice.on {
  border-color: var(--navy);
}
.choice:has(:focus-visible) {
  outline: 3px solid var(--blue);
  outline-offset: 1px;
}
.swatch {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 2rem;
  height: 2rem;
  border-radius: 10px;
}
@media (forced-colors: active) {
  /* A transparent border is drawn here, so every choice would look chosen. */
  .choice {
    border-color: Canvas;
  }
  /* What is offered here is the colour itself. */
  .swatch {
    forced-color-adjust: none;
  }
  .choice.on {
    border-color: Highlight;
  }
}
</style>

<style>
/* The picker is taller than a small phone, and so is the cutter on one that lies: the buttons stay in sight, or a tap beside
   the dialog throws the choice away. What gets the focus stops above them, and a field below the top with its label. */
.dialog-body:has(.picker, .cutter) .dialog-foot {
  margin: 0 -1.25rem -1.25rem;
  padding: 0.625rem 1.25rem;
  border-top: 1px solid var(--line);
  background: var(--white);
}
/* Not where they would cover most of what they belong to: a very low window, or large text that puts one above the other. */
@container dialog ((height >= 19rem) and (width >= 17rem)) or (height >= 26rem) {
  .dialog-body:has(.picker, .cutter) {
    scroll-padding-block: 3rem 4.5rem;
  }
  .dialog-body:has(.picker, .cutter) .dialog-foot {
    position: sticky;
    /* Over the dialog's own padding, which the place to stick to leaves out. */
    bottom: -1.25rem;
    /* Over the choices, whose radios are placed. */
    z-index: 1;
  }
}
</style>
