<script setup lang="ts">
/** The picture of a file, as large as the window allows; a larger one also in its own size, to scroll. */
import { nextTick, onBeforeUnmount, ref } from 'vue'
import { fileUrl } from '../api/index.ts'
import type { FileOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { pictureOf } from '../lib/pictures.ts'
import ActionRow from './ActionRow.ts'
import AppDialog from './AppDialog.vue'
import AppIcon from './AppIcon.vue'
import StillPicture from './StillPicture.vue'

const open = defineModel<boolean>('open', { required: true })
defineProps<{ file: FileOut }>()
/** A whole page: fitted into the window it would be a strip. */
const tall = ref(false)
const frame = ref<HTMLElement>()
let canvas: HTMLCanvasElement | undefined
/** It has clearly more to show than fits. */
const larger = ref(false)
const actual = ref(false)

const sizes = new ResizeObserver(() => {
  if (canvas && !actual.value) larger.value = canvas.width > 1.2 * canvas.clientWidth
})
onBeforeUnmount(() => sizes.disconnect())

function onDrawn(drawn: HTMLCanvasElement): void {
  canvas = drawn
  tall.value = drawn.height > 2.5 * drawn.width
  sizes.observe(drawn)
}

/** What was pressed stays in the middle; by the button: the middle, of a whole page its top. */
async function turn(event?: MouseEvent): Promise<void> {
  if (!canvas || !(larger.value || actual.value)) return
  const before = canvas.getBoundingClientRect()
  const [x, y] = event ? [(event.clientX - before.left) / before.width, (event.clientY - before.top) / before.height] : [0.5, tall.value ? 0 : 0.5]
  actual.value = !actual.value
  await nextTick()
  const box = frame.value
  if (box && actual.value) box.scrollTo(x * canvas.clientWidth - box.clientWidth / 2, y * canvas.clientHeight - box.clientHeight / 2)
}
</script>

<template>
  <AppDialog v-model:open="open" :title="file.name" wide>
    <div ref="frame" class="frame" :class="{ actual, larger }" :role="actual ? 'group' : undefined" :aria-label="actual ? file.name : undefined" :tabindex="actual ? 0 : undefined">
      <StillPicture class="full" :load="() => pictureOf(file)" :side="4000" :label="file.name" :class="{ tall }" @click="turn" @drawn="onDrawn" @failed="open = false" />
    </div>
    <div class="dialog-foot">
      <ActionRow decision>
        <a class="btn" :href="fileUrl(file.id)" :download="file.name" :aria-label="t('file.download.aria', { name: file.name })"><AppIcon name="download" :size="18" />{{ t('file.download.action') }}</a>
        <button v-if="larger || actual" type="button" class="btn" @click="turn()">{{ actual ? t('file.picture.fit') : t('file.picture.actual') }}</button>
        <button type="button" class="btn primary" @click="open = false">{{ t('common.action.close') }}</button>
      </ActionRow>
    </div>
  </AppDialog>
</template>

<style scoped>
.frame {
  display: grid;
  justify-items: center;
}
.frame.larger .full {
  cursor: zoom-in;
}
.full {
  max-width: 100%;
  max-height: 70vh;
  border-radius: 6px;
}
.full.tall {
  max-height: none;
}
/* One pixel of the picture is one of the page. */
.frame.actual {
  justify-items: start;
  max-height: 70vh;
  overflow: auto;
  overscroll-behavior: contain;
}
.frame.actual .full {
  max-width: none;
  max-height: none;
  margin: 0;
  border-radius: 0;
  cursor: zoom-out;
}
/* In view while the dialog scrolls. */
.dialog-foot {
  position: sticky;
  bottom: 0;
  margin: -0.625rem -1.25rem 0;
  padding: 0.625rem 1.25rem 1.25rem;
  background: var(--white);
}
/* A phone: from edge to edge. */
@container dialog (width < 40rem) {
  .frame {
    margin-inline: -1.25rem;
  }
  .full {
    max-height: none;
    border-radius: 0;
  }
}
</style>
