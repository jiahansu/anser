/** The ways to sign in (section 9): which ones this hub offers, for the pages that say something else where Google is one. */
import { computed, ref } from 'vue'
import { api } from '../api/index.ts'
import type { AuthOptions, SignInWay } from '../api/types.ts'
import { t } from '../i18n/index.ts'

export const wayName = (way: SignInWay): string => (way === 'google' ? t('login.way.google') : t('login.way.microsoft'))
/** What a query of the address names; the first way there was, for anything else. */
export const wayOf = (value: unknown): SignInWay => (value === 'google' ? 'google' : 'microsoft')

/** Kept for the next page, so that its texts do not change while they are read. */
const options = ref<AuthOptions | null>(null)
export function useOffered() {
  // Without an answer the texts stay those of a hub with Microsoft alone.
  api.authOptions().then((now) => (options.value = now), () => {})
  const google = computed(() => !!options.value?.google)
  const both = computed(() => google.value && !!options.value?.microsoft)
  return { google, both }
}
