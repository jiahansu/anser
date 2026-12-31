import VueI18nPlugin from '@intlify/unplugin-vue-i18n/vite'
import vue from '@vitejs/plugin-vue'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import { mockServer } from './mock/server.ts'
import { packageLicenses } from './scripts/licenses.ts'

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const decoder = process.env.HEIC_DECODER === '1'
// Caches keep a worker with its headers for a year, and nginx.map gives it a policy: a new policy needs a new name.
const policy = decoder ? `${createHash('sha256').update(readFileSync(at('./vendor/libheif/nginx.map'))).digest('hex').slice(0, 8)}-` : ''

export default defineConfig(({ mode }) => ({
  plugins: [
    // For types of other files in `defineProps`: TypeScript 7 no longer offers Vue's compiler a file system.
    vue({ script: { fs: { fileExists: (file) => !!statSync(file, { throwIfNoEntry: false })?.isFile(), readFile: (file) => readFileSync(file, 'utf8') } } }),
    // The catalogues are compiled here, and the compiler stays out of the bundle: the CSP allows none in the browser.
    VueI18nPlugin({ include: [at('./src/locales/**/*.json')], dropMessageCompiler: true, fullInstall: false }),
    packageLicenses(),
    ...(mode === 'mock' ? [mockServer()] : []),
  ],
  // With HEIC_DECODER=1 the files are there: the web image compiles them; here `npm run build:heic` does.
  resolve: { alias: { '#heic-decoder': at(decoder ? './vendor/libheif/page.ts' : './src/lib/noDecoder.ts') } },
  // Modules: the decoder's own script is one.
  worker: { format: 'es', rolldownOptions: { output: { entryFileNames: `assets/[name]-${policy}[hash].js` } } },
  build: {
    // Every catalogue is part of the main script on purpose: no visit depends on a second request.
    chunkSizeWarningLimit: 900,
    // Font slices as data: URIs would load all of them with the stylesheet.
    assetsInlineLimit: (file) => (/\.woff2$|\/vendor\/libheif\//.test(file) ? false : undefined),
    // Ionic declares this in a nested package.json, which Rolldown does not read; without it every component is bundled.
    rolldownOptions: { treeshake: { moduleSideEffects: [{ test: /@ionic\/core\/components\//, sideEffects: false }] } },
  },
  server: {
    host: '127.0.0.1',
    // `npm run dev` talks to a real backend; `npm run dev:mock` needs none.
    ...(mode === 'mock' ? {} : { proxy: Object.fromEntries(['/api', '/files'].map((path) => [path, process.env.ANSER_API ?? 'http://127.0.0.1:8000'])) }),
  },
  preview: { host: '127.0.0.1' },
  test: {
    environment: 'jsdom',
    include: ['tests/unit/**/*.test.ts'],
    setupFiles: ['tests/unit/setup.ts'],
    env: { TZ: 'Asia/Taipei' },
  },
}))
