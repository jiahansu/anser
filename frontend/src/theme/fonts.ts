/* Split by unicode-range into about 100 files per weight; the browser fetches only those a page needs, from our own host. */
import '@fontsource/noto-sans-tc/400.css'
import '@fontsource/noto-sans-tc/700.css'
import { watch } from 'vue'
import { locale } from '../i18n/index.ts'

/* Mainland letter forms, and the simplified characters that Noto Sans TC lacks. Its list of files alone is as large as the
   one above, so only a page in Simplified Chinese asks for it. Until it is there, or if it never comes, the device's own
   font draws the page (`app.css`). */
watch(locale, (now) => now === 'zh-CN' && void import('./fonts.zh-CN.ts').catch(() => {}), { immediate: true })
