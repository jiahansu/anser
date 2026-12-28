import type { CapacitorConfig } from '@capacitor/cli'

/**
 * Prepared only: no native project exists. The session cookie is same-origin, so a native shell has to load the deployed site
 * (YANSHU_PUBLIC_URL at `cap sync` time) instead of the bundled files. Choose the final appId before the first store build.
 */
const url = process.env.YANSHU_PUBLIC_URL

const config: CapacitorConfig = {
  appId: 'app.yanshu.client',
  appName: 'Yanshu',
  webDir: 'dist',
  ...(url ? { server: { url } } : {}),
}

export default config
