import { IonicVue } from '@ionic/vue'
import '@ionic/vue/css/core.css'
import { createPinia } from 'pinia'
import { createApp } from 'vue'
import { setAccountHandler, setUnauthorizedHandler } from './api/client.ts'
import App from './App.vue'
import { i18n, preferred, setLocale } from './i18n/index.ts'
import { loadLogo } from './lib/operator.ts'
import { makeRouter } from './router.ts'
import { useSession } from './stores/session.ts'
import './theme/fonts.ts'
import './theme/app.css'

const pinia = createPinia()
const session = useSession(pinia)
setUnauthorizedHandler(() => session.signedOut())
setAccountHandler(() => void session.load().catch(() => {}))
void loadLogo()

// Before anything is drawn: the first screen already has texts, and `<html lang>` says whose.
await setLocale(preferred())

createApp(App)
  // One look on every platform; dialogs and toasts follow the reduced-motion setting.
  .use(IonicVue, { mode: 'md', animated: !matchMedia('(prefers-reduced-motion: reduce)').matches })
  .use(pinia)
  .use(i18n)
  .use(makeRouter())
  .mount('#app')
