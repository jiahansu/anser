/** Signing in with Google beside Microsoft, or alone (section 9). Without it nothing on any page speaks of Google. */
import type { Page } from '@playwright/test'
import { dialog, expect, list, main, test, type Mock } from './app.ts'

const offer = (mock: Mock, microsoft = true) => mock.set({ options: { microsoft, google: true, dev: false } })
const google = (who: string, more: { error?: string; alive?: boolean; sure?: boolean } = {}) => ({ google: { who, error: '', alive: true, sure: true, ...more } })
const button = (page: Page, name: string) => page.getByRole('link', { name: `使用 ${name} 登入` })
const account = (page: Page, email: string) => main(page).getByRole('region', { name: '帳號', exact: true }).getByRole('listitem').filter({ hasText: email })
const renewal = (page: Page, way: string) => page.waitForRequest((request) => request.url().includes(`/api/auth/${way}/start?`) && request.url().includes('silent=1'))

test.describe('signed out', () => {
  test.use({ me: null })

  test('two buttons of one size, Microsoft above, and one hint', async ({ page, mock }) => {
    await offer(mock)
    await page.goto('/login')
    const [first, second] = [await button(page, 'Microsoft').boundingBox(), await button(page, 'Google').boundingBox()]
    expect([second!.x, second!.width, second!.height]).toEqual([first!.x, first!.width, first!.height])
    expect(second!.y).toBeGreaterThan(first!.y + first!.height)
    await expect(main(page)).toContainText('第一次登入後，可能要等管理員核准才能使用。')
    await expect(main(page)).not.toContainText('Microsoft 365')
  })

  test('Google leads to the page that was asked for, and the renewal goes there, too', async ({ page, mock }) => {
    await offer(mock)
    await page.goto('/agents')
    await button(page, 'Google').click()
    await expect(page).toHaveURL('/agents')
    await expect(list(page)).toBeVisible()
    const renewed = renewal(page, 'google')
    await mock.do('endSessions')
    await renewed
    await expect(page).toHaveURL('/agents')
    await expect(list(page)).toBeVisible()
  })

  test('a session by Google that cannot be renewed ends at the sign-in page, as no failure', async ({ page, mock }) => {
    await offer(mock)
    await page.goto('/agents')
    await button(page, 'Google').click()
    await expect(list(page)).toBeVisible()
    await mock.set(google('lin@example.com', { alive: false }))
    await mock.do('endSessions')
    await expect(page).toHaveURL('/login?error=LOGIN_REQUIRED&by=google&next=%2Fagents')
    await expect(page.getByRole('status').filter({ hasText: '登入已經過期，請重新登入。' })).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)
  })

  test('an account that is there: the page says by which way', async ({ page, mock }) => {
    await offer(mock)
    await mock.set(google('', { error: 'SIGN_IN_AS_BEFORE' }))
    await page.goto('/login?next=/todo')
    await button(page, 'Google').click()
    await expect(page.getByRole('alert')).toHaveText('這個 e-mail 已經有帳號了，請和以前一樣用 Microsoft 登入。')
    // And leads back to where the person was going.
    await button(page, 'Microsoft').click()
    await expect(page).toHaveURL('/todo')
  })

  test('Google alone', async ({ page, mock }) => {
    await offer(mock, false)
    await page.goto('/login')
    await expect(button(page, 'Google')).toBeVisible()
    await expect(main(page)).not.toContainText('Microsoft')
  })
})

test('a new person whose address Google does not vouch for: administrators read it before they approve', async ({ page, mock }) => {
  await offer(mock)
  await mock.set(google('stranger@example.com', { sure: false }))
  await mock.do('signIn', 'stranger@example.com', 'google')
  const warning = 'Google 沒有證實這個 e-mail 是對方的，核准前請先向本人確認。'
  await page.goto('/todo')
  await expect(main(page).getByRole('region', { name: /帳號/ })).toContainText(warning)
  await page.goto('/me/users')
  await expect(account(page, 'stranger@example.com')).toContainText(warning)
  await expect(account(page, 'wang@example.com')).not.toContainText(warning)
  // Nor does the form for the address of somebody else let this one in.
  const form = main(page).getByRole('form', { name: '預先核准一個 e-mail' })
  await expect(form).toContainText('用 Google 登入時，只適用公司發的帳號和 gmail.com')
  await form.getByLabel('E-mail').fill('stranger@example.com')
  await form.getByRole('button', { name: '預先核准' }).click()
  await expect(form.getByRole('alert')).toHaveText('已經有人用這個 e-mail 申請，但 Google 沒有證實這個 e-mail 是對方的。請先向本人確認，再到清單裡核准。')
  // A domain lets in the one who waits, not this one: the question counts one account.
  await main(page).getByLabel(/^網域/).fill('example.com')
  await main(page).getByRole('button', { name: '新增網域' }).click()
  await expect(dialog(page)).toContainText('有 1 個 @example.com 的帳號正在等待核准。')
  await dialog(page).getByRole('button', { name: '新增網域' }).click()
  await expect(account(page, 'wang@example.com')).toContainText('可以使用')
  await expect(account(page, 'stranger@example.com')).toContainText('等待核准')
  // Approved: no more to say.
  await page.getByRole('button', { name: '核准 stranger@example.com' }).click()
  await expect(account(page, 'stranger@example.com')).toContainText('可以使用')
  await expect(account(page, 'stranger@example.com')).not.toContainText(warning)
})

test('both ways of one person: on the users page, in the profile, in the operation log', async ({ page, mock }) => {
  await offer(mock)
  await mock.do('signIn', 'lin@example.com', 'google')
  await page.goto('/me/users')
  await expect(account(page, 'lin@example.com')).toContainText('登入方式：Microsoft、Google')
  await expect(account(page, 'chen@example.com')).toContainText('登入方式：Microsoft')
  await expect(account(page, 'chen@example.com')).not.toContainText('Google')
  await expect(account(page, 'former@example.com')).not.toContainText('登入方式')
  // What an administrator has to know when IT disables a Microsoft account.
  await expect(main(page)).toContainText('對方還是可能用同一個 e-mail 的 Google 帳號登入，就算以前沒用過。')
  await expect(main(page)).toContainText('用公司的 Microsoft 365 或 Google Workspace 帳號登入後就能直接使用')
  await page.goto('/me/profile')
  await expect(main(page).getByRole('region', { name: '帳號' })).toContainText('Microsoft、Google')
  await page.goto('/log')
  await expect(main(page)).toContainText('lin 現在也用 Google 登入')
})

test('a domain where everybody can have an address is refused, with the reason', async ({ page, mock }) => {
  await offer(mock)
  await page.goto('/me/users')
  await main(page).getByLabel(/^網域/).fill('gmail.com')
  await main(page).getByRole('button', { name: '新增網域' }).click()
  await expect(main(page).locator('#domain-error')).toHaveText('誰都可以申請這個網域的 e-mail，加進來等於每個人都不用核准，所以不能新增。')
})

test('without Google the pages of accounts do not speak of it', async ({ page }) => {
  for (const path of ['/me/users', '/me/profile', '/todo']) {
    await page.goto(path)
    await expect(main(page).getByRole('heading').first()).toBeVisible()
    await expect(main(page)).not.toContainText('Google')
    await expect(main(page)).not.toContainText('登入方式')
  }
})
