// Opens the site in Chromium and prints, as JSON, what the browser refused or reported. Used by "run.sh real".
//   node page.mjs <url> <admin e-mail> <path>...
import { createRequire } from 'node:module'

const { chromium } = createRequire(new URL('../../frontend/package.json', import.meta.url))('@playwright/test')
const [url, email, ...paths] = process.argv.slice(2)
// No name of another host leads anywhere: whatever a page asks for, nobody else is asked.
const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] })
const page = await browser.newPage()
const problems = []
page.on('pageerror', (error) => problems.push(String(error)))
page.on('console', (message) => {
  // Before sign-in the page asks who is signed in; that 401 is expected.
  if (message.type() === 'error' && !/401/.test(message.text())) problems.push(message.text())
})
await page.addInitScript(() => {
  globalThis.violations = []
  addEventListener('securitypolicyviolation', (e) => globalThis.violations.push(`${e.violatedDirective} ${e.blockedURI}`))
})
const visit = async (path) => {
  await page.goto(url + path)
  await page.locator('#app > *').first().waitFor()
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(1000)
  problems.push(...(await page.evaluate(() => globalThis.violations)))
  return new URL(page.url()).pathname
}
const signedOut = await visit('/')
const login = await page.evaluate(
  (body) => fetch('/api/auth/dev', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Yanshu': '1' }, body }).then((r) => r.status),
  JSON.stringify({ email }),
)
const pages = []
for (const path of paths) pages.push(await visit(path))

// The video of the help page: its frame passes this server's policy and says who we are; any other frame is refused.
// Nothing reaches YouTube.
const film = []
await page.route('https://www.youtube-nocookie.com/**', async (route) => {
  film.push([route.request().url().split('?')[0], await route.request().headerValue('referer')])
  await route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en"><title>film</title><body></body></html>' })
})
await visit('/help')
const early = film.length
await page.locator('.still').click()
await page.waitForTimeout(500)
const reported = [...problems, ...(await page.evaluate(() => globalThis.violations))] // before the refusal below, which is meant
const refused = await page.evaluate(async () => {
  globalThis.violations.length = 0
  for (const src of ['https://www.youtube.com/embed/x', 'https://www.youtube-nocookie.com/watch?v=x']) document.body.append(Object.assign(document.createElement('iframe'), { src }))
  await new Promise((done) => setTimeout(done, 300))
  return globalThis.violations
})
await browser.close()
console.log(JSON.stringify({ signedOut, login, pages, problems: reported, film: { early, film, refused } }))
