<script setup lang="ts">
import mark from '../assets/anser/mark.svg'
import { t } from '../i18n/index.ts'
</script>

<!-- The approved lockup (doc/ui/brand/anser) with the name as text: read once, in the page's language. -->
<template>
  <span class="product"><img :src="mark" alt="" /><span>{{ t('common.app') }}</span></span>
</template>

<style scoped>
/* Grows with the text, less so in a narrow window: the name may not break inside. Without room beside the mark it goes
   below it. */
.product {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0 0.3em;
  font-size: min(1em, 9.5vw);
  word-break: keep-all;
}
img {
  flex: none;
  width: 1.4em;
  aspect-ratio: 1;
}
/* High contrast may paint the page black, and the goose is navy. */
@media (forced-colors: active) {
  img {
    forced-color-adjust: none;
    border-radius: 10%;
    background: var(--white);
    box-shadow: 0 0 0 2px var(--white);
  }
}
</style>
