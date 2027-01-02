<script setup lang="ts">
/** The mark of a computer, where an agent has its avatar. Its name stands beside it. */
import { tileStyle } from '../lib/groupLook.ts'
import AppIcon from './AppIcon.vue'

withDefaults(defineProps<{ size?: number }>(), { size: 46 })
</script>

<template>
  <span class="avatar group drawn" :style="{ width: `${size / 16}rem`, height: `${size / 16}rem`, '--side': `${size / 16}rem`, ...tileStyle('slate') }" aria-hidden="true"><AppIcon name="computer" /></span>
</template>
