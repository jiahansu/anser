<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { t } from '../i18n/index.ts'
import AppIcon from './AppIcon.vue'

const props = defineProps<{ title: string; subtitle?: string; back?: { to: string; label: string }; /** No list beside it: this is the page's first heading. */ top?: boolean }>()
const router = useRouter()
const route = useRoute()

/** Where the user came from inside the app (a search, a group, the to-do). The browser's history is read anew for every page. */
const cameFrom = computed(() => (route.fullPath ? (window.history.state as { back?: string | null } | null)?.back : null))

/** Back to where the user came from. `to` is only for a page that was opened directly. */
function goBack(): void {
  if (!props.back) return
  if (cameFrom.value) router.back()
  else void router.replace(props.back.to)
}
</script>

<template>
  <header class="pane-head">
    <button v-if="back" type="button" class="btn plain icon-only back" :aria-label="cameFrom ? t('components.back') : back.label" @click="goBack"><AppIcon name="back" /></button>
    <span v-if="$slots.mark" class="mark"><slot name="mark" /></span>
    <div class="grow">
      <component :is="top ? 'h1' : 'h2'" tabindex="-1">{{ title }}</component>
      <div v-if="subtitle || $slots.subtitle" class="small muted wrap"><slot name="subtitle">{{ subtitle }}</slot></div>
    </div>
    <slot />
  </header>
</template>

<style scoped>
.pane-head {
  container: pane-head / inline-size;
}
/* On a narrower pane an ordinary name and the line below it would need one line more. Without the padding: 22.5rem of pane. */
@container pane-head (width < 20.5rem) {
  .mark {
    display: none;
  }
}
.back {
  margin-left: -0.5rem;
}
</style>
