<script setup lang="ts">
import { useRoute } from 'vue-router'
import { t, type MessageKey } from '../i18n/index.ts'
import { useChats } from '../stores/chats.ts'
import type { Tab } from '../router.ts'
import AppIcon, { type IconName } from './AppIcon.vue'

const route = useRoute()
const chats = useChats()
const tabs: { id: Tab; to: string; label: MessageKey; icon: IconName }[] = [
  { id: 'chats', to: '/chats', label: 'common.page.chats', icon: 'chats' },
  { id: 'todo', to: '/todo', label: 'common.page.todo', icon: 'todo' },
  { id: 'people', to: '/people', label: 'common.page.people', icon: 'people' },
  { id: 'agents', to: '/agents', label: 'common.page.agents', icon: 'agents' },
  { id: 'log', to: '/log', label: 'shell.nav.log', icon: 'log' },
  { id: 'help', to: '/help', label: 'common.page.help', icon: 'question' },
  { id: 'about', to: '/about', label: 'common.page.about', icon: 'info' },
  { id: 'me', to: '/me', label: 'common.page.account', icon: 'me' },
]
</script>

<template>
  <nav class="rail" :aria-label="t('shell.nav.label')">
    <RouterLink
      v-for="tab in tabs"
      :key="tab.id"
      v-slot="{ href, navigate }"
      :to="tab.to"
      custom
    >
      <a :href="href" class="tab" :class="tab.id" :aria-current="route.meta.tab === tab.id ? 'page' : undefined" @click="navigate">
        <AppIcon :name="tab.icon" />
        <span>{{ t(tab.label) }}</span>
        <!-- The number is seen; the sentence that holds it is heard instead. -->
        <template v-if="tab.id === 'todo' && chats.count"
          ><span class="badge count" aria-hidden="true">{{ chats.count }}</span
          ><span class="sr-only">{{ t('shell.nav.waiting', { n: chats.count }) }}</span></template
        >
      </a>
    </RouterLink>
  </nav>
</template>

<style scoped>
.rail {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow-y: auto;
  background: var(--navy);
}
.tab {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-height: 3.75rem;
  box-sizing: border-box;
  padding: 0.375rem 2px;
  color: var(--white);
  font-size: 0.8125rem;
  text-decoration: none;
}
.tab:hover {
  color: var(--white);
}
.tab[aria-current] {
  background: var(--navy-raised);
  /* The two navy tones are close: a bar marks the current tab without relying on them. */
  box-shadow: inset 4px 0 0 var(--gold);
}
.tab:focus-visible {
  outline-color: var(--white);
  outline-offset: -4px;
}
.tab.help {
  margin-top: auto;
}
.count {
  position: absolute;
  top: 0.3125rem;
  left: calc(50% + 0.375rem);
  min-width: 1.25rem;
  height: 1.25rem;
  padding: 0 0.3125rem;
  line-height: 1.25rem;
  /* Three digits reach over the next tab at 320 px: the current one would paint over them. */
  z-index: 1;
}
@container app (width < 47.5rem) {
  .rail {
    order: 2;
    flex-flow: row wrap;
    padding-bottom: env(safe-area-inset-bottom);
  }
  .tab {
    flex: 1 0 auto;
    min-width: 3.5rem;
  }
  /* Five have room in one row at 320 px; a phone has these three in the account menu. */
  .tab:is(.log, .help, .about) {
    display: none;
  }
  .tab[aria-current] {
    box-shadow: inset 0 4px 0 var(--gold);
  }
}
</style>
