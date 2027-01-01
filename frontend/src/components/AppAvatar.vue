<script setup lang="ts">
/** Agent: what its user chose for it (`worn`), else the mark of its CLI, in a circle, with whose it is over its lower right corner.
    Group: its picture, its icon, else its short name, in a rounded square. User: their picture, else the initial, in a circle. Only
    the CLI is read out: the name of a group or a person stands beside its mark, and so has to stand that of an `owner`. */
import { computed, ref } from 'vue'
import type { AgentLook, Brand } from '../api/types.ts'
import { useAgain } from '../lib/again.ts'
import { brandLook } from '../lib/brand.ts'
import { isOver, showedPicture, type Face } from '../lib/faces.ts'
import { shortName } from '../lib/format.ts'
import { iconPath, tileStyle, type GroupLook } from '../lib/groupLook.ts'

/** `group`: a name alone gets letters on the plain tile (the hub's own mark). `user`: an address alone, of somebody without an account. */
const props = withDefaults(defineProps<{ brand?: Brand | null; worn?: AgentLook | null; owner?: Face | null; group?: string | GroupLook; user?: string | Face; size?: number }>(), { size: 46 })
const look = computed(() => (props.group === undefined && props.user === undefined ? brandLook(props.brand) : null))
const place = computed<GroupLook | null>(() => (props.group === undefined ? null : typeof props.group === 'string' ? { name: props.group, icon: null, color: 'slate' } : props.group))
const path = computed(() => iconPath((place.value ?? props.worn)?.icon ?? null))
/** The one that did not come: what lies behind it stays. Another picture has another address and is tried. */
const lost = ref('')
const { later, came } = useAgain(() => (lost.value = ''))
function onLost(address: string): void {
  lost.value = address
  later()
}
const person = computed<Face | null>(() => (props.user === undefined ? null : typeof props.user === 'string' ? { name: props.user, picture: null } : props.user))
const picture = computed(() => {
  const address = (look.value ? props.worn : (place.value ?? person.value))?.picture
  return address && address !== lost.value && !isOver(address) ? address : null
})
function onFace(address: string): void {
  came()
  showedPicture(address)
}
const box = computed(() => {
  const side = `${props.size / 16}rem`
  const tile = place.value?.color ?? (path.value && (props.worn?.color ?? ''))
  return { width: side, height: side, '--side': side, ...(typeof tile === 'string' ? tileStyle(tile) : { background: look.value?.tile }) }
})
</script>

<template>
  <span v-if="look && owner" class="held"><AppAvatar :brand="brand" :worn="worn" :size="size" /><AppAvatar :user="owner" :size="size < 44 ? 17 : 20" class="corner" /></span>
  <span v-else-if="look" class="avatar agent" :class="{ drawn: path }" :style="box" role="img" :aria-label="look.label"
    ><svg v-if="path" viewBox="0 0 24 24"><path :d="path" /></svg><span v-else class="mark" v-html="look.svg" /><img v-if="picture" :key="picture" :src="picture" alt="" decoding="async" draggable="false" @load="came" @error="onLost(picture)"
  /></span>
  <span v-else-if="place" class="avatar group drawn" :style="box" aria-hidden="true"
    ><svg v-if="path" viewBox="0 0 24 24"><path :d="path" /></svg><template v-else>{{ shortName(place.name) }}</template
    ><img v-if="picture" :key="picture" :src="picture" alt="" decoding="async" draggable="false" @load="came" @error="onLost(picture)"
  /></span>
  <span v-else class="avatar user" :class="{ small: size < 36, large: size > 60 }" :style="box" :data-letter="[...(person!.name || '?')][0]!.toUpperCase()" aria-hidden="true"
    ><img v-if="picture" :key="picture" :src="picture" alt="" decoding="async" draggable="false" @load="onFace(picture)" @error="onLost(picture)"
  /></span>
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
.mark {
  display: contents;
}
/* Over the letters or the mark, which are seen until it has come. */
.avatar:has(> img) {
  position: relative;
}
.avatar > img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: inherit;
}
/* A white picture ends somewhere on a white list. */
.avatar:has(> img)::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow: inset 0 0 0 1px rgb(19 41 75 / 0.14);
}
.avatar.drawn path {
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
/* Drawn, not text: a sentence that is copied has no letter more than its words. */
.avatar.user::before {
  content: attr(data-letter);
}
.avatar.user.small {
  font-size: calc(var(--side) * 0.6);
}
.avatar.user.large {
  font-size: calc(var(--side) * 0.4);
}
.held {
  position: relative;
  flex: none;
  display: flex;
}
.held > .corner {
  position: absolute;
  right: -5px;
  bottom: -4px;
  box-shadow: 0 0 0 2px var(--white);
}
</style>
