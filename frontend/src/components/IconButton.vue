<script setup lang="ts">
/** A button that is an icon alone (AGENTS.md, "Buttons"). `label`: what it does, in full: its name and its tooltip.
    `to`: a page of the app; `href`: another address. */
import { computed } from 'vue'
import { RouterLink, type RouteLocationRaw } from 'vue-router'
import AppIcon, { type IconName } from './AppIcon.vue'

const props = defineProps<{ icon: IconName; label: string; size?: number; to?: RouteLocationRaw; href?: string }>()
const leads = computed(() => (props.to ? { to: props.to } : props.href ? { href: props.href } : { type: 'button' }))
</script>

<template>
  <component :is="to ? RouterLink : href ? 'a' : 'button'" v-bind="leads" class="btn icon-only" :aria-label="label" :title="label"><AppIcon :name="icon" :size="size" /></component>
</template>
