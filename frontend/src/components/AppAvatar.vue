<script setup lang="ts">
/** Agent: brand mark in a circle. Group: its picture, its icon, else its short name, in a rounded square. User: initial in a circle. */
import { computed, ref } from 'vue'
import type { Brand } from '../api/types.ts'
import { useAgain } from '../lib/again.ts'
import { brandLook } from '../lib/brand.ts'
import { shortName } from '../lib/format.ts'
import { iconPath, tileStyle, type GroupLook } from '../lib/groupLook.ts'

/** `group`: a name alone gets letters on the plain tile (the hub's own mark). */
const props = withDefaults(defineProps<{ brand?: Brand | null; group?: string | GroupLook; user?: string; size?: number }>(), { size: 46 })
const look = computed(() => (props.group === undefined && props.user === undefined ? brandLook(props.brand) : null))
const place = computed<GroupLook | null>(() => (props.group === undefined ? null : typeof props.group === 'string' ? { name: props.group, icon: null, color: 'slate' } : props.group))
const path = computed(() => place.value && iconPath(place.value.icon))
/** The one that did not come: what lies behind it stays. Another picture has another address and is tried. */
const lost = ref('')
const { later, came } = useAgain(() => (lost.value = ''))
function onLost(address: string): void {
  lost.value = address
  later()
}
const picture = computed(() => (place.value?.picture && place.value.picture !== lost.value ? place.value.picture : null))
const box = computed(() => {
  const side = `${props.size / 16}rem`
  return { width: side, height: side, ...(place.value ? { ...tileStyle(place.value.color), '--side': side } : {}) }
})
</script>

<template>
  <span v-if="look" class="avatar" :style="{ ...box, background: look.tile }" role="img" :aria-label="look.label" v-html="look.svg" />
  <span v-else-if="place" class="avatar group" :style="box" aria-hidden="true"
    ><svg v-if="path" viewBox="0 0 24 24"><path :d="path" /></svg><template v-else>{{ shortName(place.name) }}</template
    ><img v-if="picture" :key="picture" :src="picture" alt="" decoding="async" draggable="false" @load="came" @error="onLost(picture)"
  /></span>
  <span v-else class="avatar user" :style="box" aria-hidden="true">{{ [...(user || '?')][0]!.toUpperCase() }}</span>
</template>

<style>
.avatar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  color: var(--white);
  font-size: 0.9375rem;
  font-weight: 700;
  line-height: 1;
}
.avatar svg {
  width: 54%;
  height: 54%;
}
.avatar.group {
  /* Both follow the tile: three wide letters stay on one line in the smallest one. At 46 px: 15 and 14 px. */
  border-radius: calc(var(--side) * 0.304);
  font-size: calc(var(--side) * 0.326);
  white-space: nowrap;
}
/* Over the letters, which are seen until it has come. */
.avatar.group:has(img) {
  position: relative;
}
.avatar.group img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: inherit;
}
/* A white picture ends somewhere on a white list. */
.avatar.group:has(img)::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow: inset 0 0 0 1px rgb(19 41 75 / 0.14);
}
.avatar.group path {
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.avatar.user {
  background: var(--tile);
  color: var(--navy);
}
</style>
