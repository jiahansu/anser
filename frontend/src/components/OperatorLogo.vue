<script setup lang="ts">
import { logo } from '../lib/operator.ts'
</script>

<template>
  <img v-if="logo" :src="logo.src" class="logo" :alt="logo.name" :width="logo.width" :height="logo.height" :style="{ width: `${logo.width}px` }" />
</template>

<style scoped>
/* Whatever picture it is: whole, at its own proportions, on white, clear space below it before the product's logo. Never narrower than
   asked for: 240 px, the most, fit at 320 px with text at 200%. */
.logo {
  flex: none;
  display: block;
  height: auto;
  margin-bottom: 10px;
}
/* High contrast may paint the page black. The ground takes no room: the logo keeps its place and size. */
@media (forced-colors: active) {
  .logo {
    forced-color-adjust: none;
    background: var(--white);
    box-shadow: 0 0 0 8px var(--white);
  }
}
</style>
