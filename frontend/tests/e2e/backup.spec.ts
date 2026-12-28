/** Regular backups (contract section 11): the administrators' page. What the host does is played by the mock. */
import type { Page } from '@playwright/test'
import type { BackupOut, BackupRun, BackupSettings } from '../../src/api/types.ts'
import { announced, dialog, expect, list, main, opened, test, type Mock } from './app.ts'

const PATH = '/me/backup'
const card = (page: Page, name: string) => main(page).getByRole('region', { name, exact: true })
const status = (page: Page) => card(page, '現況')
const form = (page: Page) => main(page).getByRole('form', { name: '設定' })
/** Not exact: the text around a select counts its choices. */
const field = (page: Page, label: string) => form(page).getByLabel(label)
const save = (page: Page) => form(page).getByRole('button', { name: '儲存' })
const backUp = (page: Page) => status(page).getByRole('button', { name: '立即備份' })
const row = (page: Page, name: string, n = 0) => card(page, name).getByRole('listitem').nth(n)
const read = async (mock: Mock) => (await (await mock.get('/api/admin/backup')).json()) as BackupOut
const me = async (mock: Mock) => (await mock.user('lin@example.com')).id
/** The bodies of the changes that were sent. */
function sent(page: Page): Partial<BackupSettings>[] {
  const bodies: Partial<BackupSettings>[] = []
  page.on('request', (request) => void (request.method() === 'PATCH' && request.url().endsWith('/api/admin/backup') && bodies.push(request.postDataJSON() as Partial<BackupSettings>)))
  return bodies
}
const answer = async (page: Page, button: string) => {
  await dialog(page).getByRole('button', { name: button, exact: true }).click()
  await expect(dialog(page)).toHaveCount(0)
}

test('how the backups stand, what is there and where it lies', async ({ page, phone }) => {
  if (phone) {
    await page.goto('/me')
    await list(page).getByRole('link', { name: '備份' }).click()
    await expect(page).toHaveURL(PATH)
  } else {
    await page.goto(PATH)
    await expect(list(page).getByRole('link', { name: '備份' })).toHaveAttribute('aria-current', 'page')
  }
  await expect(status(page).locator('dl')).toHaveText(/上次成功\s*\d{4}\/\d{1,2}\/\d{1,2} 03:30\s*下次備份\s*\d{4}\/\d{1,2}\/\d{1,2} 03:30\s*還原測試\s*\d{4}\/\d{1,2}\/\d{1,2} 03:37，成功/)
  // Nothing to say: no box for it.
  await expect(status(page).locator('.note')).toHaveCount(0)

  const kept = card(page, '現有的備份')
  await expect(kept.getByRole('listitem')).toHaveCount(6)
  await expect(row(page, '現有的備份')).toHaveText(/03:30\s*48 MB\s*新增 1\.4 MB$/)
  await expect(kept.getByRole('listitem').filter({ hasText: '還原測試成功' })).toHaveCount(1)
  await expect(kept.getByRole('listitem').filter({ hasText: '手動' })).toHaveCount(1)

  const runs = card(page, '最近的紀錄')
  await expect(runs.getByRole('listitem').locator('visible=true')).toHaveCount(5)
  await expect(row(page, '最近的紀錄')).toHaveText(/03:30\s*成功\s*定期備份，3 分鐘/)
  await expect(runs).toContainText('lin 手動備份，3 分鐘')
  await runs.getByText('更早的紀錄').click()
  const failed = runs.getByRole('listitem').filter({ hasText: '失敗' })
  await expect(failed).toContainText('目的地連不上、沒有掛上，或不能寫入。')
  await expect(failed.getByText('Operation timed out')).toBeHidden()
  await failed.getByText('技術訊息').click()
  await expect(failed.getByText('Operation timed out')).toBeVisible()

  await expect(row(page, '目的地')).toHaveText(/nas\s*使用中\s*剩餘 812 GB\s*\/srv\/backup\s*資料在 backup@nas\.example\.com:\/volume1\/yanshu\s*6 代，沒有加密/)
  await expect(row(page, '目的地', 1)).toHaveText(/這台主機\s*剩餘 96 GB\s*0 代，沒有加密，和資料庫在同一個磁碟上/)
})

test('restoring and adding a destination: a command for the host, and no field for a place', async ({ page, context, mock }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const [nas, here] = (await read(mock)).targets
  const key = 'ssh-ed25519 AAAAexample yanshu-backup'
  await mock.do('backupHost', { targets: [nas, here, { ...nas, name: 'office', kind: 'ssh', place: 'backup@office.example.com:/backup', mounted_from: null, encrypted_to: 'age1qyqs', hard_links: false, key: { public: key, limited: true } }, { ...nas, name: 'old', place: '/srv/old', usable: false, same_disk: null }] })
  await page.goto(PATH)
  const copied = () => page.evaluate(() => navigator.clipboard.readText())
  await page.getByText('怎麼還原').click()
  await expect(card(page, '現有的備份')).toContainText('主機的設定和憑證不在備份裡，要另外保管。')
  await page.getByRole('button', { name: '複製還原的指令' }).click()
  expect(await copied()).toBe('deploy/remote.sh restore')
  await page.getByText('新增或修改目的地').click()
  await expect(card(page, '目的地')).toContainText('為了安全，網頁上不能改。請管理主機的人在部署用的電腦執行：')
  await page.getByRole('button', { name: '複製目的地的指令' }).click()
  expect(await copied()).toBe('deploy/remote.sh backup target')

  await expect(row(page, '目的地', 2)).toContainText('加密，公鑰 age1qyqs，每一代都佔完整的空間')
  await row(page, '目的地', 2).locator('summary').click()
  await expect(row(page, '目的地', 2)).toContainText('這把金鑰只能存取那個備份資料夾。')
  await row(page, '目的地', 2).getByRole('button').click()
  expect(await copied()).toBe(key)
  await expect(row(page, '目的地', 3)).toContainText('只供還原，不能選')

  // What is there for restoring only is no choice, and nothing on the page takes a place.
  await expect(field(page, '目的地').locator('option')).toHaveText(['nas', '這台主機', 'office'])
  expect(await main(page).locator('input, textarea').evaluateAll((all) => all.map((one) => (one as HTMLInputElement).type))).toEqual(['checkbox', 'time', 'number'])
})

test('period, time and number are saved: only what was changed is sent, and the host has it within a minute', async ({ page, mock }) => {
  const bodies = sent(page)
  await page.clock.install()
  await page.goto(PATH)
  await field(page, '多久一次').selectOption({ label: '每週' })
  await expect(field(page, '星期').locator('option')).toHaveText(['週一', '週二', '週三', '週四', '週五', '週六', '週日'])
  await field(page, '星期').selectOption({ label: '週日' })
  await field(page, '時間').fill('04:15')
  await field(page, '保留幾代').fill('7')
  await save(page).click()
  await expect(form(page).getByRole('status')).toHaveText('已儲存，一分鐘內生效。')
  expect(bodies).toEqual([{ every: 'week', weekday: 7, time: '04:15', keep: 7 }])
  await mock.do('backupHost', { taken: true })
  await page.clock.fastForward(5000)
  await expect(form(page).getByRole('status')).toHaveText('已儲存。')

  await page.reload()
  await expect(form(page).getByRole('status')).toHaveText('')
  await expect(field(page, '多久一次')).toHaveValue('week')
  await expect(field(page, '星期')).toHaveValue('7')
  await expect(field(page, '時間')).toHaveValue('04:15')
  await expect(field(page, '保留幾代')).toHaveValue('7')
  await page.goto('/log')
  await expect(main(page).getByRole('listitem').nth(0)).toContainText('lin 把備份保留的代數從 5 改為 7')
  await expect(main(page).getByRole('listitem').nth(1)).toContainText('lin 把備份時間改為每週日 04:15')
  await main(page).getByLabel('動作').selectOption({ label: '改備份設定' })
  await expect(main(page).getByRole('listitem')).toHaveCount(2)
})

test('each period brings its own field; the time of another zone is explained', async ({ page, mock }) => {
  await page.goto(PATH)
  const labels = () => form(page).locator('.field').evaluateAll((all) => all.map((one) => one.firstChild!.textContent!.trim()))
  expect(await labels()).toEqual(['多久一次', '時間', '保留幾代', '目的地'])
  await expect(form(page)).not.toContainText('UTC')
  await field(page, '多久一次').selectOption({ label: '每隔幾小時' })
  expect(await labels()).toEqual(['多久一次', '間隔', '從幾點算起', '保留幾代', '目的地'])
  await expect(field(page, '間隔').locator('option')).toHaveText(['1 小時', '2 小時', '3 小時', '4 小時', '6 小時', '8 小時', '12 小時'])
  await field(page, '多久一次').selectOption({ label: '每月' })
  expect(await labels()).toEqual(['多久一次', '日期', '時間', '保留幾代', '目的地'])
  await expect(form(page)).not.toContainText('用最後一天')
  await field(page, '日期').selectOption({ label: '31 日' })
  await expect(form(page)).toContainText('沒有這一天的月份，用最後一天。')

  await mock.do('backupHost', { offset: '+00:00' })
  await page.reload()
  await expect(form(page)).toContainText(/主機的時間（UTC\+00:00），那裡現在是 \d\d:\d\d。/)
})

test('a number out of the limits, no time and a place that is gone are refused at the field', async ({ page, mock }) => {
  const bodies = sent(page)
  await page.goto(PATH)
  const refused = form(page).getByRole('alert')
  for (const number of ['4', '61', '', '5.5']) {
    await field(page, '保留幾代').fill(number)
    await save(page).click()
    await expect(refused).toHaveText('保留的代數要在可以填的範圍內。')
    await expect(field(page, '保留幾代')).toHaveAttribute('aria-invalid', 'true')
  }
  await field(page, '保留幾代').fill('6')
  await field(page, '時間').fill('')
  await save(page).click()
  await expect(refused).toHaveText('請填時間。')
  await expect(field(page, '時間')).toHaveAttribute('aria-invalid', 'true')
  await expect(field(page, '保留幾代')).not.toHaveAttribute('aria-invalid')
  expect(bodies).toEqual([])

  await field(page, '時間').fill('03:30')
  const [nas, here] = (await read(mock)).targets
  await mock.do('backupHost', { targets: [nas, { ...here, usable: false }] })
  await field(page, '目的地').selectOption({ label: '這台主機' })
  await save(page).click()
  await opened(page, '改用同一個磁碟上的目的地？')
  await dialog(page).getByRole('button', { name: '還是要改用' }).click()
  await expect(dialog(page).getByRole('alert')).toHaveText('不能用這個目的地：可能已經在主機上移除了，或只供還原。')
  await answer(page, '取消')
  await expect(field(page, '目的地')).toHaveValue('nas')
  expect((await read(mock)).settings).toMatchObject({ keep: 5, target: 'nas' })
})

test('fewer backups: asked first with the number that goes; cancel puts the old number back', async ({ page, mock }) => {
  const { settings, targets } = await read(mock)
  const old = (n: number) => ({ ...targets[0]!.generations[0]!, name: `old${n}` })
  await mock.do('backupHost', { settings: { ...settings, keep: 8 }, targets: [{ ...targets[0], generations: [...targets[0]!.generations, old(1), old(2), { ...old(3), damaged: true }] }, targets[1]] })
  const bodies = sent(page)
  await page.goto(PATH)
  await expect(form(page)).toContainText('5 到 60 代，手動的另外留 3 代。最近 5 個有備份的日子，每天最後一份一定會留。')
  // Seven that count: with this many none goes, so nothing is asked.
  await field(page, '保留幾代').fill('7')
  await save(page).click()
  await expect(form(page).getByRole('status')).toHaveText(/已儲存/)
  await field(page, '保留幾代').fill('5')
  await save(page).click()
  await opened(page, '只保留 5 代？')
  await expect(dialog(page)).toContainText('下次備份成功後，最多會刪掉 2 代舊的，刪掉就拿不回來。')
  await answer(page, '取消')
  await expect(field(page, '保留幾代')).toHaveValue('7')
  await expect(save(page)).toBeFocused()
  expect(bodies).toEqual([{ keep: 7 }])
  await field(page, '保留幾代').fill('5')
  await save(page).click()
  await answer(page, '減少')
  expect(bodies).toEqual([{ keep: 7 }, { keep: 5 }])
  await expect(form(page).getByRole('status')).toHaveText(/已儲存/)
})

test('switching off asks first; every administrator is warned until it is on again', async ({ page, mock, browser, baseURL }) => {
  await mock.do('setAdmin', await me(mock), (await mock.user('chen@example.com')).id, true)
  const other = await browser.newContext({ baseURL })
  await mock.enter(other, baseURL!)
  await mock.signIn('chen@example.com', other)
  const theirs = await other.newPage()
  await theirs.goto('/todo')
  await expect(main(theirs)).toContainText('件事等你處理')
  const warning = main(theirs).locator('[data-kind=backup_off]')
  await expect(warning).toHaveCount(0)

  await page.goto(PATH)
  await form(page).getByRole('checkbox', { name: '定期備份' }).uncheck()
  await save(page).click()
  await opened(page, '關閉定期備份？')
  await expect(dialog(page)).toContainText('之後不會自動備份，現有的備份會留著。')
  await expect(dialog(page)).toContainText('所有管理員都會收到提醒。')
  await answer(page, '取消')
  await expect(form(page).getByRole('checkbox')).toBeChecked()
  expect((await read(mock)).settings.enabled).toBe(true)

  await form(page).getByRole('checkbox').uncheck()
  await save(page).click()
  await answer(page, '關閉')
  await expect(status(page).locator('.note')).toHaveText('定期備份已關閉。')
  await expect(status(page).locator('dl')).not.toContainText('下次備份')
  await expect(warning).toHaveText(/^定期備份在 .* 被關閉了，資料庫不會自動備份。$/)
  await form(page).getByRole('checkbox').check()
  await save(page).click()
  await expect(status(page).locator('.note')).toHaveCount(0)
  await expect(warning).toHaveCount(0)
  await other.close()
  await page.goto('/log')
  await expect(main(page).getByRole('listitem').nth(0)).toContainText('lin 開啟定期備份')
  await expect(main(page).getByRole('listitem').nth(1)).toContainText('lin 關閉定期備份')
})

test('onto the disk of the database: asked first, then said until it is changed back', async ({ page, mock }) => {
  await page.goto(PATH)
  await field(page, '目的地').selectOption({ label: '這台主機' })
  await save(page).click()
  await opened(page, '改用同一個磁碟上的目的地？')
  await expect(dialog(page)).toContainText('「這台主機」和資料庫在同一個磁碟上，磁碟壞了會一起不見。')
  await answer(page, '還是要改用')
  await expect(status(page).locator('.note')).toHaveText('備份和資料庫在同一個磁碟上，磁碟壞了會一起不見。可以改用「nas」。')
  await expect(card(page, '現有的備份')).toContainText('還沒有備份。')
  await expect(row(page, '目的地', 1)).toContainText('使用中')
  await page.goto('/todo')
  await expect(main(page).locator('[data-kind=backup_same_disk]')).toContainText('放在和資料庫同一個磁碟上')
  await page.goto(PATH)
  await field(page, '目的地').selectOption({ label: 'nas' })
  await save(page).click()
  await expect(form(page).getByRole('status')).toHaveText(/已儲存/)
  await expect(status(page).locator('.note')).toHaveCount(0)
  await page.goto('/log')
  await expect(main(page).getByRole('listitem').first()).toContainText('lin 把備份目的地從「這台主機」改為「nas」')

  // Nowhere else to go: another sentence, and no warning.
  const [, here] = (await read(mock)).targets
  await mock.do('backupHost', { targets: [here], settings: { ...(await read(mock)).settings, target: 'here' } })
  await page.goto(PATH)
  await expect(status(page).locator('.note')).toHaveText('備份和資料庫在同一個磁碟上，磁碟壞了會一起不見。請管理主機的人加一個別的目的地。')
})

test('some that were there are gone: said here and in the to-do, until they are no longer counted', async ({ page, mock }) => {
  const [nas, here] = (await read(mock)).targets
  await mock.do('backupHost', { targets: [{ ...nas, missing: 2 }, here] })
  await page.goto(PATH)
  await expect(status(page).locator('.note')).toHaveText('目的地有 2 代備份不見了，不是系統刪的。')
  await page.goto('/todo')
  await expect(main(page).locator('[data-kind=backup_gone]')).toHaveText(/目的地有備份不見了，不是系統刪的。請到「備份」頁面看看。/)
  await mock.do('backupHost', { targets: [nas, here] })
  await page.goto(PATH)
  await expect(status(page).locator('dl')).toBeVisible()
  await expect(status(page).locator('.note')).toHaveCount(0)
})

test('what was odd about a good backup is there folded; a restore test that passed has nothing to unfold', async ({ page, mock }) => {
  const { runs } = await read(mock)
  const test = runs.find((run) => run.kind === 'test')!
  await mock.do('backupHost', { runs: [{ ...runs[0], detail: '000012_20270102-033000 is damaged and does not count' }, { ...test, detail: '8 tables' }] })
  await page.goto(PATH)
  const [good, passed] = [row(page, '最近的紀錄'), row(page, '最近的紀錄', 1)]
  await expect(good.locator('pre')).toBeHidden()
  await good.getByText('技術訊息').click()
  await expect(good.locator('pre')).toHaveText('000012_20270102-033000 is damaged and does not count')
  await expect(passed).toHaveText(/成功\s*還原測試，3 分鐘$/)
})

test('two questions of one change come one after the other; a no leaves the rest as it was typed', async ({ page, mock }) => {
  const bodies = sent(page)
  await page.goto(PATH)
  await form(page).getByRole('checkbox').uncheck()
  await field(page, '目的地').selectOption({ label: '這台主機' })
  await field(page, '時間').fill('05:00')
  await save(page).click()
  await opened(page, '關閉定期備份？')
  await dialog(page).getByRole('button', { name: '關閉' }).click()
  await opened(page, '改用同一個磁碟上的目的地？')
  expect(bodies).toEqual([])
  await answer(page, '取消')
  await expect(field(page, '目的地')).toHaveValue('nas')
  await expect(form(page).getByRole('checkbox')).not.toBeChecked()
  await expect(field(page, '時間')).toHaveValue('05:00')
  await save(page).click()
  await opened(page, '關閉定期備份？')
  await answer(page, '關閉')
  expect(bodies).toEqual([{ enabled: false, time: '05:00' }])
  expect((await read(mock)).settings).toMatchObject({ enabled: false, target: 'nas', time: '05:00' })
})

test('what is being typed stays when the page reads anew; what somebody else saved shows after saving', async ({ page, mock }) => {
  await page.clock.install()
  await page.goto(PATH)
  await field(page, '保留幾代').fill('9')
  await mock.do('updateBackup', await me(mock), { time: '01:00', keep: 12 })
  await page.clock.fastForward(60_000)
  await expect(form(page).getByRole('status')).toHaveText('已儲存，一分鐘內生效。')
  await expect(field(page, '保留幾代')).toHaveValue('9')
  await expect(field(page, '時間')).toHaveValue('03:30')
  await save(page).click()
  await expect(field(page, '時間')).toHaveValue('01:00')
  expect((await read(mock)).settings).toMatchObject({ time: '01:00', keep: 9 })
  // Untouched, the form follows.
  await mock.do('updateBackup', await me(mock), { time: '02:00', keep: 9 })
  await page.clock.fastForward(5000)
  await expect(field(page, '時間')).toHaveValue('02:00')
})

test('back up now: asked for, running, done; a second press is refused in words', async ({ page, mock }) => {
  await page.clock.install()
  await page.goto(PATH)
  const [said, refused] = [status(page).getByRole('status'), status(page).getByRole('alert')]
  await backUp(page).click()
  await expect(said).toHaveText('已要求備份，主機會在一分鐘內開始。')
  await expect(refused).toHaveText('')
  await backUp(page).click()
  await expect(refused).toHaveText('已經有一個備份在進行，或正在等主機開始。')
  await mock.do('backupStart')
  await page.clock.fastForward(5000)
  await expect(said).toHaveText('正在備份。')
  await expect(refused).toHaveText('')
  await expect(row(page, '最近的紀錄')).toHaveText(/進行中\s*lin 手動備份$/)
  await mock.do('backupFinish')
  await page.clock.fastForward(5000)
  await expect(said).toHaveText('')
  await expect(announced(page)).toHaveText('lin 手動備份：成功')
  await expect(row(page, '最近的紀錄')).toHaveText(/成功\s*lin 手動備份，(不到 )?1 分鐘/)
  await expect(row(page, '現有的備份')).toContainText('手動')
  await page.goto('/log')
  await expect(main(page).getByRole('listitem').first()).toContainText('lin 要求立即備份')
})

test('a failure is said in words, with the line of the tool on demand; an unknown code shows that line', async ({ page, mock }) => {
  const fail = async (problem: string, detail: string | null = null) => {
    await mock.do('backupStart')
    await mock.do('backupFinish', problem, { detail })
    await page.goto(PATH)
  }
  await fail('target_away', 'mount: silent <script>alert(1)</script>')
  await expect(status(page).locator('.note')).toHaveText(/^\d.* 的備份沒有成功。目的地連不上、沒有掛上，或不能寫入。$/)
  const top = row(page, '最近的紀錄')
  await expect(top.getByText('mount: silent')).toBeHidden()
  await top.getByText('技術訊息').click()
  await expect(top.locator('pre')).toHaveText('mount: silent <script>alert(1)</script>')
  // The copy that waits on the host.
  await mock.do('backupHost', { waiting_at: new Date().toISOString() })
  await page.reload()
  await expect(status(page).locator('.note p')).toHaveText([/沒有成功/, /的備份先放在主機上，目的地恢復後會自動複製過去。$/])
  await mock.do('backupHost', { waiting_at: null })

  await fail('host_changed')
  await expect(status(page).locator('.note')).toContainText('主機金鑰變了')
  await expect(top.locator('summary')).toHaveCount(0)
  await fail('no_room')
  await expect(status(page).locator('.note')).toContainText('目的地的空間不夠，舊的備份都還在。請管理主機的人刪掉一代舊的。')
  await fail('not_encrypted')
  await expect(status(page).locator('.note')).toContainText('這個目的地要加密，但主機上的公鑰不見了或不能用。沒有傳送任何資料。')
  await fail('made_up_later', 'exit 77')
  await expect(status(page).locator('.note')).toHaveText(/^\d\S+ \d\d:\d\d 的備份沒有成功。$/)
  await expect(top.locator('pre')).toHaveText('exit 77')
  await expect(top.locator('pre')).toBeVisible()

  // A good one ends it.
  await mock.do('backupStart')
  await mock.do('backupFinish', null, { mended: 4 })
  await page.reload()
  await expect(top).toContainText('修好了 4 個壞掉的檔案')
  await expect(status(page).locator('.note')).toHaveCount(0)
})

test('a restore test that failed: nothing old goes, the backup is marked, administrators are warned', async ({ page, mock }) => {
  const { runs, targets } = await read(mock)
  const at = new Date().toISOString()
  const test = (more: Partial<BackupRun>): BackupRun => ({ ...runs[0]!, id: at, kind: 'test', started_at: at, ended_at: at, ...more })
  const [first, second, ...rest] = targets[0]!.generations
  await mock.do('backupHost', {
    last_test: { at, result: 'failed' },
    runs: [test({ state: 'failed', problem: 'test_failed' }), ...runs],
    targets: [{ ...targets[0], generations: [{ ...first, trial: 'failed' }, { ...second, damaged: true }, ...rest] }, targets[1]],
  })
  await page.goto(PATH)
  await expect(status(page).locator('dl')).toContainText(/還原測試\s*\S+ \S+，失敗/)
  await expect(status(page).locator('.note')).toHaveText('還原測試成功之前，舊的備份都不會刪。')
  await expect(row(page, '現有的備份')).toContainText('還原測試失敗')
  await expect(row(page, '現有的備份', 1)).toContainText('有檔案壞了，修不好。不算在保留的代數裡。')
  await expect(row(page, '最近的紀錄')).toContainText('備份存好了，但還原時讀不回來，或筆數不對。')
  await page.goto('/todo')
  await expect(main(page).locator('[data-kind=backup_untested]')).toHaveText(/的還原測試沒有成功。成功之前，舊的備份都不會刪。請到「備份」頁面看原因。$/)
  await mock.do('backupHost', { last_test: { at, result: 'not_run' } })
  await page.goto(PATH)
  await expect(status(page).locator('dl')).toContainText('，主機做不了')
})

test('a host that is silent, and one that never spoke: said, and "now" is refused', async ({ page, mock }) => {
  await mock.do('backupSilent', 125)
  await page.goto(PATH)
  await expect(status(page).locator('.note')).toHaveText('主機已經 2 小時沒有動靜，現在不會備份。請管理主機的人在部署用的電腦執行 deploy/remote.sh status。')
  await expect(status(page).locator('dl')).not.toContainText('下次備份')
  await backUp(page).click()
  await expect(status(page).getByRole('alert')).toHaveText('主機上的備份工作沒有動靜，按了也不會開始。請先請管理主機的人檢查。')
  // Nobody takes it within a minute.
  await field(page, '保留幾代').fill('6')
  await save(page).click()
  await expect(form(page).getByRole('status')).toHaveText('已儲存。')

  await mock.do('backupHost', { seen_at: null, targets: [], runs: [], last_test: null })
  await page.reload()
  await expect(status(page).locator('.note')).toContainText('主機還沒有回報過，現在不會備份。')
  await expect(status(page).locator('dl')).toHaveText(/上次成功\s*還沒有\s*還原測試\s*還沒有/)
  await expect(field(page, '目的地')).toHaveValue('nas')
})

test('the page asks again only while it can be seen, and tries again when it could not read', async ({ page }) => {
  let asked = 0
  let broken = true
  await page.route('**/api/admin/backup', (route) => {
    asked++
    return broken ? route.fulfill({ status: 500, json: {} }) : route.fallback()
  })
  await page.clock.install()
  await page.goto(PATH)
  await expect(main(page).getByRole('alert')).toHaveText('伺服器暫時無法處理，請稍後再試一次。')
  broken = false
  await main(page).getByRole('button', { name: '再試一次' }).click()
  await expect(status(page)).toBeVisible()
  const seen = asked
  const hide = (hidden: boolean) =>
    page.evaluate((state) => {
      Object.defineProperty(document, 'hidden', { value: state, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
  await hide(true)
  await page.clock.fastForward(600_000)
  expect(asked).toBe(seen)
  await hide(false)
  await expect.poll(() => asked).toBe(seen + 1)
  // A read that fails later leaves what is there.
  broken = true
  await expect
    .poll(async () => {
      await page.clock.fastForward(60_000) // no use before the answer above is in
      return asked
    })
    .toBeGreaterThan(seen + 1)
  await expect(status(page)).toBeVisible()
})

test.describe('no administrator', () => {
  test.use({ me: 'chen@example.com' })
  test('nothing of the backups is shown or asked for, and the server refuses each call', async ({ page, mock }) => {
    const asked: string[] = []
    page.on('request', (request) => void (request.url().includes('/api/admin/backup') && asked.push(request.url())))
    await page.goto('/me')
    await expect(list(page).getByRole('link', { name: '使用說明' })).toBeVisible()
    await expect(list(page).getByRole('link', { name: '備份' })).toHaveCount(0)
    await page.goto(PATH)
    await expect(main(page)).toContainText('只有管理員可以看備份。')
    expect(asked).toEqual([])
    const headers = { 'X-Yanshu': '1' }
    const answers = [await mock.get('/api/admin/backup'), await page.request.patch('/api/admin/backup', { data: { keep: 9 }, headers }), await page.request.post('/api/admin/backup/run', { headers })]
    expect(answers.map((response) => response.status())).toEqual([403, 403, 403])
  })
})
