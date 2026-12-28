<script setup lang="ts">
/** Beside a list with nothing chosen. Phones never see it: there the list is the page. */
import { ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { t, type MessageKey } from '../i18n/index.ts'
import { isVisible } from '../lib/a11y.ts'

/** `textKey`: what to say, as a key of the catalogues. `next`: what to open instead, where there is room for it. */
const props = defineProps<{ textKey: MessageKey; next?: string }>()
const root = ref<HTMLElement>()
const route = useRoute()
const router = useRouter()
// The same instance serves several tabs, so mounting alone is not enough.
watch(
  () => route.name,
  () => {
    if (props.next && isVisible(root.value ?? null)) void router.replace(props.next)
  },
  { immediate: true, flush: 'post' },
)
</script>

<template>
  <div ref="root" class="pane-body paper home"><p>{{ t(textKey) }}</p></div>
</template>

<style scoped>
.home {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
}
p {
  padding: 0.5rem 1rem;
  border-radius: 14px;
  background: var(--navy);
  color: var(--white);
  text-align: center;
}
</style>
