<script setup lang="ts">
/** The CLIs of `GET /connect`, one of them chosen. */
import type { Brand, ConnectBrand } from '../api/types.ts'
import { brandName } from '../i18n/connect.ts'
import AppAvatar from './AppAvatar.vue'

const brand = defineModel<Brand | ''>({ required: true })
defineProps<{ items: ConnectBrand[]; legend: string }>()
</script>

<template>
  <fieldset>
    <legend class="tiny muted">{{ legend }}</legend>
    <label v-for="item in items" :key="item.brand" class="pick" :class="{ on: item.brand === brand }">
      <input v-model="brand" type="radio" name="brand" :value="item.brand" class="sr-only" />
      <AppAvatar :brand="item.brand" :size="32" aria-hidden="true" />
      {{ brandName(item) }}
    </label>
  </fieldset>
</template>

<style scoped>
fieldset {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(10.5rem, 100%), 1fr));
  /* A name on two lines in one tile makes all as high. */
  grid-auto-rows: 1fr;
  gap: 0.5rem;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
legend {
  padding: 0 0 0.375rem;
}
.pick {
  /* Holds its hidden radio: placed against the page instead, focusing it would scroll the whole pane away. */
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  max-width: 100%;
  min-height: 2.75rem;
  box-sizing: border-box;
  padding: 0.25rem 0.875rem 0.25rem 0.375rem;
  border: 1px solid var(--edge);
  border-radius: 8px;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.pick.on {
  border-color: var(--navy);
  background: var(--tint);
  box-shadow: inset 0 0 0 1px var(--navy);
  font-weight: 700;
}
@media (forced-colors: active) {
  .pick.on {
    border: 3px solid Highlight;
  }
}
.pick:has(:focus-visible) {
  outline: 3px solid var(--blue);
  outline-offset: 2px;
}
</style>
