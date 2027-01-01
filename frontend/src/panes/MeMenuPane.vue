<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { errorText } from '../api/client.ts'
import AppAvatar from '../components/AppAvatar.vue'
import AppIcon, { type IconName } from '../components/AppIcon.vue'
import { t, type MessageKey } from '../i18n/index.ts'
import { faceOf } from '../lib/faces.ts'
import { useSession } from '../stores/session.ts'

const route = useRoute()
const router = useRouter()
const session = useSession()
/** Why signing out failed. The profile page beside this menu holds the language switch: worded when shown. */
const failure = shallowRef<{ reason: unknown } | null>(null)
const error = computed(() => (failure.value ? errorText(failure.value.reason) : ''))
const entries = computed(() => {
  const list: { name: string; to: string; label: MessageKey; icon: IconName }[] = [
    { name: 'profile', to: '/me/profile', label: 'common.page.profile', icon: 'me' },
    { name: 'connect', to: '/me/connect', label: 'common.page.connect', icon: 'plug' },
    { name: 'log', to: '/log', label: 'common.page.log', icon: 'log' },
    { name: 'help', to: '/help', label: 'common.page.help', icon: 'question' },
    { name: 'about', to: '/about', label: 'common.page.about', icon: 'info' },
  ]
  if (session.me?.is_admin)
    list.push(
      { name: 'users', to: '/me/users', label: 'common.page.users', icon: 'badge' },
      { name: 'standing', to: '/me/standing', label: 'common.page.standing', icon: 'agents' },
      { name: 'backup', to: '/me/backup', label: 'common.page.backup', icon: 'backup' },
    )
  return list
})

async function logout(): Promise<void> {
  failure.value = null
  try {
    await session.logout()
    await router.push('/login')
  } catch (reason) {
    failure.value = { reason }
  }
}
</script>

<template>
  <section class="pane list" :aria-label="t('shell.menu.label')">
    <header class="head">
      <h1 tabindex="-1">{{ t('common.page.account') }}</h1>
      <div v-if="session.me" class="row">
        <AppAvatar :user="faceOf(session.me)" />
        <div class="grow wrap">
          <strong>{{ session.me.display_name }}</strong>
          <div class="small muted">{{ session.me.email }}</div>
        </div>
      </div>
    </header>
    <ul class="pane-body entries">
      <li v-for="entry in entries" :key="entry.name">
        <RouterLink v-slot="{ href, navigate }" :to="entry.to" custom>
          <a :href="href" class="entry" :aria-current="route.name === entry.name ? 'page' : undefined" @click="navigate">
            <AppIcon :name="entry.icon" /><span class="grow">{{ t(entry.label) }}</span
            ><AppIcon name="forward" :size="18" />
          </a>
        </RouterLink>
      </li>
    </ul>
    <footer class="foot">
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button type="button" class="btn" @click="logout">{{ t('common.action.signOut') }}</button>
    </footer>
  </section>
</template>

<style scoped>
.head {
  flex: none;
  padding: 1rem 1rem 0.875rem;
}
h1 {
  min-height: 2.75rem;
  display: flex;
  align-items: center;
  font-size: 1.375rem;
  line-height: 1.3;
}
.entries {
  min-height: 9rem;
  padding: 0 0.5rem;
}
.entry {
  min-height: 3.25rem;
  font-weight: 700;
}
</style>
