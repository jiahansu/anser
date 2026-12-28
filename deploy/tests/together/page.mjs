// An administrator at the page "備份", in Chromium. Prints what the page then says, as JSON. For "run.sh together".
//   node page.mjs <url> <admin e-mail> <step>...    steps: "<label>=<value>" (a field), "press <button>", "wait <words>", "gone <words>", "picture <file>"
import { createRequire } from 'node:module'

const { chromium } = createRequire(new URL('../../../frontend/package.json', import.meta.url))('@playwright/test')
const [url, email, ...steps] = process.argv.slice(2)
const [width, height] = (process.env.SIZE ?? '1440x900').split('x').map(Number)
const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] })
const page = await browser.newPage({ locale: 'zh-TW', timezoneId: 'Asia/Taipei', viewport: { width, height } })
const problems = []
page.on('pageerror', (error) => problems.push(String(error)))
page.on('console', (message) => message.type() === 'error' && !/401/.test(message.text()) && problems.push(message.text()))
await page.goto(url)
await page.evaluate((body) => fetch('/api/auth/dev', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Yanshu': '1' }, body }), JSON.stringify({ email }))
await page.goto(`${url}/me/backup`)
const main = page.getByRole('main')
await main.getByRole('heading', { name: '現況' }).waitFor()
try {
  for (const step of steps) {
    const [, word, rest] = /^(press|wait|gone|picture) (.*)$/s.exec(step) ?? []
    if (word === 'press') await page.getByRole('button', { name: rest, exact: true }).last().click()
    else if (word === 'wait') await main.getByText(rest).first().waitFor({ timeout: 200_000 })
    else if (word === 'gone') await main.getByText(rest).first().waitFor({ state: 'hidden', timeout: 200_000 })
    else if (word === 'picture') await page.screenshot({ path: rest })
    else {
      const [, label, value] = /^([^=]+)=(.*)$/s.exec(step)
      const field = main.getByRole('form', { name: '設定' }).getByLabel(label)
      if ((await field.evaluate((element) => element.tagName)) === 'SELECT') await field.selectOption(value)
      else await field.fill(value)
    }
  }
} catch (error) {
  problems.push(String(error).slice(0, 400))
}
const said = {}
for (const card of await main.locator('.card').all()) said[await card.getByRole('heading').first().innerText()] = (await card.innerText()).replace(/\s*\n\s*/g, ' | ')
await browser.close()
console.log(JSON.stringify({ problems, ...said }))
