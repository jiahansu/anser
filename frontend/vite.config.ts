import VueI18nPlugin from '@intlify/unplugin-vue-i18n/vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import { mockServer } from './mock/server.ts'

export default defineConfig(({ mode }) => ({
  plugins: [
    vue(),
    // The catalogues are compiled here, and the compiler stays out of the bundle: the CSP allows none in the browser.
    VueI18nPlugin({ include: [fileURLToPath(new URL('./src/locales/**/*.json', import.meta.url))], dropMessageCompiler: true, fullInstall: false }),
    ...(mode === 'mock' ? [mockServer()] : []),
  ],
  build: {
    // Every catalogue is part of the main script on purpose: no visit depends on a second request.
    chunkSizeWarningLimit: 900,
    // Font slices as data: URIs would load all of them with the stylesheet.
    assetsInlineLimit: (file) => (file.endsWith('.woff2') ? false : undefined),
    // Ionic declares this in a nested package.json, which Rolldown does not read; without it every component is bundled.
    rolldownOptions: { treeshake: { moduleSideEffects: [{ test: /@ionic\/core\/components\//, sideEffects: false }] } },
  },
  server: {
    host: '127.0.0.1',
    // `npm run dev` talks to a real backend; `npm run dev:mock` needs none.
    ...(mode === 'mock' ? {} : { proxy: Object.fromEntries(['/api', '/files'].map((path) => [path, process.env.YANSHU_API ?? 'http://127.0.0.1:8000'])) }),
  },
  preview: { host: '127.0.0.1' },
  test: {
    environment: 'jsdom',
    include: ['tests/unit/**/*.test.ts'],
    setupFiles: ['tests/unit/setup.ts'],
    env: { TZ: 'Asia/Taipei' },
  },
}))
