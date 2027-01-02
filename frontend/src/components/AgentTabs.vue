<script setup lang="ts">
/** The two parts of the page "Agents": the agents, and the computers they are opened on. */
import { useRoute } from 'vue-router'
import { t } from '../i18n/index.ts'

const route = useRoute()
</script>

<template>
  <nav class="tabs" :aria-label="t('computer.tabs')">
    <RouterLink v-for="{ to, list, label } in [
      { to: '/agents', list: 'agents', label: t('common.page.agents') },
      { to: '/computers', list: 'computers', label: t('computer.tab') },
    ]" :key="to" v-slot="{ href, navigate }" :to="to" custom>
      <a :href="href" :aria-current="route.meta.list === list ? 'page' : undefined" @click="navigate">{{ label }}</a>
    </RouterLink>
  </nav>
</template>
