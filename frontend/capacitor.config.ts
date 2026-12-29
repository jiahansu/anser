import type { CapacitorConfig } from '@capacitor/cli'

/**
 * Prepared only: no native project exists. The session cookie is same-origin, so a native shell has to load the deployed site
 * (ANSER_PUBLIC_URL at `cap sync` time) instead of the bundled files. Choose the final appId before the first store build.
 */
const url = process.env.ANSER_PUBLIC_URL

const config: CapacitorConfig = {
  appId: 'app.anser.client',
  appName: 'Anser',
  webDir: 'dist',
  ...(url ? { server: { url } } : {}),
}

export default config
