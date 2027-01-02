/** Computers with a launcher: letting one in, bringing back what a reboot cut off, opening new agents, and what an agent asks for. */
import type { Page } from '@playwright/test'
import type { LauncherOut } from '../../src/api/types.ts'
import { API, dialog, expect, main, offered, choose, test } from './app.ts'
import { asks, computers, launch, said } from './screens/computers.ts'

const LIN = 'lin@example.com'
/** What a screen reader is told besides of what stands there. */
const heard = (page: Page) => page.locator('.sr-only[aria-live=polite]')
const card = (page: Page, title: string) => main(page).getByRole('region', { name: title, exact: true })
const item = (page: Page, kind: string) => main(page).locator(`.item[data-kind=${kind}]`)
/** What the page asked the hub for, by the end of its path. */
function asked(page: Page, end: string): unknown[] {
  const bodies: unknown[] = []
  page.on('request', (request) => void (request.method() === 'POST' && request.url().endsWith(end) && bodies.push(request.postDataJSON())))
  return bodies
}

test.describe('a computer asks to be let in', () => {
  test('the code of its terminal lets it in; another one refuses it and says so', async ({ page, mock }) => {
    await mock.do('launcher', 'scenePair', LIN)
    await page.goto('/todo')
    const asking = item(page, 'launchers')
    await expect(asking).toContainText('macOS 27.2，想連上雁書')
    await expect(asking).toContainText('連上後，你可以在這裡開啟、恢復和關閉它上面的 agent。')
    await asking.getByRole('button', { name: 'R2D-9WT' }).click()
    await expect(asking).toHaveCount(0)
    const wrong = main(page).getByRole('alert').filter({ hasText: 'R2D-9WT' })
    await expect(wrong).toContainText('你按的 R2D-9WT 不是 MacBook-Pro 終端機上的確認碼，所以它沒有連上。')
    await wrong.getByRole('button', { name: '知道了' }).click()
    await expect(wrong).toHaveCount(0)

    await mock.do('launcher', 'scenePair', LIN)
    await asking.getByRole('button', { name: 'K7M-4QX' }).click()
    await expect(card(page, '等你核准').getByRole('status')).toHaveText('MacBook-Pro 已連上。')
    await page.goto('/computers')
    await expect(page.getByRole('link', { name: /MacBook-Pro/ })).toContainText('已連線')
  })

  test('the page to add one gives a line for each system, or words for an agent, and the connect code', async ({ page }) => {
    await page.goto('/computers')
    await page.getByRole('region', { name: '電腦列表' }).getByRole('link', { name: '加一台電腦' }).last().click()
    await expect(page).toHaveURL(/\/computers\/new$/)
    const line = main(page).locator('pre')
    await main(page).getByRole('radio', { name: 'macOS / Linux' }).check()
    await expect(line).toHaveText(/^curl -fsSL https:\/\/github\.com\/\S+\/releases\/latest\/download\/anser-launcher-install\.sh \| sh -s -- http:\/\/127\.0\.0\.1:\d+$/)
    await main(page).getByRole('radio', { name: 'Windows' }).check()
    await expect(line).toContainText('anser-launcher-install.ps1')
    await main(page).getByRole('tab', { name: '自己安裝' }).press('ArrowRight')
    await expect(main(page).getByRole('tab', { name: '請 agent 幫忙' })).toBeFocused()
    await expect(line).toContainText('被擋下來就不要繞過，把這一行原樣給我')
    await expect(line).toContainText('anser-launcher-install.ps1')
    await expect(main(page)).toContainText('cc_')
  })
})

test.describe('after a reboot', () => {
  test('one press brings back those that are chosen; each says how far it is, and the card goes with the last', async ({ page, mock }) => {
    await computers(mock, true)
    const sent = asked(page, '/restore')
    await page.goto('/todo')
    const cut = item(page, 'cut_off')
    await expect(cut).toContainText('3 個 agent 沒有回來')
    await expect(cut.getByRole('checkbox', { checked: true })).toHaveCount(3)
    // Those that were closed before stay so, unless they are chosen. One of a CLI that cannot be brought back is not offered.
    await cut.locator('summary').filter({ hasText: '之前就關閉的，1 個' }).click()
    await expect(cut).not.toContainText('審稿')
    await cut.getByRole('checkbox', { name: /報表/ }).uncheck()
    await cut.getByRole('button', { name: '恢復 2 個：MacBook-Pro' }).click()
    await expect(cut).toContainText('已恢復 0 個，共 3 個')
    expect((sent[0] as { agent_ids: string[] }).agent_ids).toHaveLength(2)

    await said(mock, '網站', 'sent')
    await expect(cut.getByRole('listitem').filter({ hasText: '網站' })).toContainText('正在開啟…')
    await said(mock, '網站', 'listening')
    await expect(cut).toContainText('已恢復 1 個，共 3 個')
    await expect(cut.getByRole('listitem').filter({ hasText: '網站' })).toContainText('已恢復')
    await said(mock, '資料整理', 'open', { waits_for: 'permission' })
    const waits = cut.getByRole('button', { name: '在電腦上等你回答：要不要允許一個動作' })
    await waits.click()
    await expect(waits).toHaveAttribute('aria-expanded', 'true')
    await expect(cut).toContainText('用手機：在 Claude app 裡打開它的對話（它要有開 Remote Control）。')
    await expect(cut.locator('code')).toHaveText(`anser-launcher open ${(await mock.agent('資料整理')).id}`)
    await said(mock, '資料整理', 'listening')
    // The third was left out, and stays so until it is chosen.
    await expect(cut.getByRole('button', { name: '恢復', exact: true })).toBeDisabled()
    await cut.getByRole('checkbox', { name: /報表/ }).check()
    await cut.getByRole('button', { name: '恢復 1 個：MacBook-Pro' }).click()
    await said(mock, '報表', 'listening')
    await expect(cut).toHaveCount(0)
    await expect(card(page, '中斷的 agent').getByRole('status')).toHaveText('MacBook-Pro 上的 agent 都回來了。')
  })

  test('that all are back is said only when they are: not when the computer goes, nor when one was removed', async ({ page, mock }) => {
    await computers(mock, true)
    await page.goto('/todo')
    const cut = item(page, 'cut_off')
    await expect(cut).toContainText('3 個 agent 沒有回來')
    const gone = async (run: () => Promise<unknown>) => {
      const read = page.waitForResponse((response) => response.url().endsWith('/api/launchers'))
      await run()
      await expect(cut).toHaveCount(0)
      await read
      await expect(main(page)).not.toContainText('都回來了')
    }
    await gone(() => mock.do('launcher', 'turn', 'MacBook-Pro', { online: false }))
    await mock.do('launcher', 'turn', 'MacBook-Pro', { online: true })
    await expect(cut).toContainText('3 個 agent 沒有回來')
    await cut.getByRole('button', { name: '恢復 3 個：MacBook-Pro' }).click()
    await expect(cut).toContainText('已恢復 0 個，共 3 個')
    for (const name of ['資料整理', '報表']) await said(mock, name, 'listening')
    await expect(cut).toContainText('已恢復 2 個，共 3 個')
    await gone(async () => mock.do('removeAgent', (await mock.user(LIN)).id, (await mock.agent('網站')).id))
  })

  test('what failed says why and can be tried again; none of them is wanted back', async ({ page, mock }) => {
    await computers(mock, true)
    await page.goto('/todo')
    const cut = item(page, 'cut_off')
    await cut.getByRole('button', { name: /^恢復 \d 個/ }).click()
    await expect(cut.getByRole('button', { name: '其餘的不要開' })).toBeVisible()
    await cut.getByRole('button', { name: '其餘的不要開' }).click()
    await expect(cut.getByRole('button', { name: '恢復 3 個：MacBook-Pro' })).toBeVisible()
    await cut.getByRole('button', { name: /^恢復 \d 個/ }).click()
    for (const name of ['網站', '資料整理', '報表']) await said(mock, name, 'failed', { error: 'FOLDER_GONE' })
    await expect(cut.getByText('它的資料夾不在了')).toHaveCount(3)
    await cut.getByRole('button', { name: '不用了：MacBook-Pro' }).click()
    await expect(cut).toHaveCount(0)
  })
})

test.describe('on the page of a computer', () => {
  test('one is started, one is closed from its menu; what was not opened from here has no way to close it', async ({ page, mock }) => {
    const lid = await computers(mock)
    await page.goto(`/computers/${lid}`)
    const row = (name: string) => card(page, '這台電腦上的 agent').getByRole('listitem').filter({ hasText: name })
    await row('簡報').getByRole('button', { name: '啟動 簡報' }).press('Enter')
    await expect(row('簡報')).toContainText('排隊中')
    await expect(row('簡報').getByRole('button')).toHaveCount(0)
    // The button is gone, and its row moves up once it is open: the focus stays with it, and what becomes of it is heard.
    await expect(row('簡報')).toBeFocused()
    await expect(heard(page)).toContainText('簡報：排隊中')
    await said(mock, '簡報', 'listening')
    await expect(row('簡報')).toContainText('待命中')
    await expect(row('簡報')).toBeFocused()
    await expect(heard(page)).toContainText('簡報：待命中')
    expect(await offered(page, '網站')).toEqual(['關閉視窗：網站'])
    await choose(page, '網站', '關閉視窗：網站')
    await expect(row('網站')).toContainText('正在關閉…')
    await said(mock, '網站', 'closed')
    await expect(row('網站')).toContainText('已關閉')
    await expect(row('審稿')).toContainText('這種 agent 還不能從這裡啟動')
    await expect(row('審稿').getByRole('button')).toHaveCount(0)
    // The hub does not know its conversation: what helps is said, with the words to paste.
    await expect(card(page, '這台電腦上的 agent')).toContainText('會議記錄 還不能從這裡啟動。下次打開時，貼上這一句：')
  })

  test('one that came back and asks something later says so; the line is only for a window that was opened from here', async ({ page, mock }) => {
    const lid = await computers(mock)
    await said(mock, '網站', 'open', { waits_for: 'permission' })
    await mock.do('setPresence', '網站', 'offline')
    await mock.do('launcher', 'byHand', 'MacBook-Pro', '報表', 'permission')
    await page.goto(`/computers/${lid}`)
    const row = (name: string) => card(page, '這台電腦上的 agent').getByRole('listitem').filter({ hasText: name })
    for (const name of ['網站', '報表']) await row(name).getByRole('button', { name: '在電腦上等你回答：要不要允許一個動作' }).click()
    await expect(row('網站').locator('code')).toHaveText(`anser-launcher open ${(await mock.agent('網站')).id}`)
    await expect(row('報表')).toContainText('在那台電腦：回到你打開它的視窗回答。')
    await expect(row('報表')).toContainText('用手機：')
    await expect(row('報表').locator('code')).toHaveCount(0)
    const details = page.getByRole('complementary', { name: 'Agent 資料' })
    await page.goto(`/agents/${(await mock.agent('網站')).id}/info`)
    await expect(details.getByRole('button', { name: '在電腦上等你回答：要不要允許一個動作' })).toBeVisible()
  })

  test('it gets another name, and is removed with what was opened from here', async ({ page, mock }) => {
    await page.goto(`/computers/${await computers(mock)}`)
    await main(page).getByRole('button', { name: '改名：MacBook-Pro' }).click()
    await main(page).getByLabel('電腦名稱').fill('我的筆電')
    await main(page).getByLabel('電腦名稱').press('Enter')
    await expect(main(page).getByRole('button', { name: '改名：我的筆電' })).toBeVisible()
    await main(page).getByRole('button', { name: '移除這台電腦' }).click()
    await expect(dialog(page)).toContainText('移除後，這裡不能再開啟或恢復它上面的 agent。Agent 和群組都不受影響。')
    await expect(dialog(page).getByRole('checkbox', { name: '也關閉從這裡開啟的 3 個' })).not.toBeChecked()
    const gone = page.waitForRequest((request) => request.method() === 'DELETE')
    await dialog(page).getByRole('button', { name: '移除' }).click()
    expect((await gone).url()).toContain('close=false')
    await expect(page).toHaveURL(/\/computers$/)
    await expect(page.getByRole('region', { name: '電腦列表' })).not.toContainText('我的筆電')
  })
})

test.describe('a new agent on a computer', () => {
  test('as it is set there, beside the agents of this group; what cannot be chosen says why', async ({ page, mock }) => {
    await computers(mock)
    const sent = asked(page, '/start')
    await page.goto(`/g/${API}/info`)
    await launch(page)
    const field = (name: string) => dialog(page).getByRole(name === '名稱' ? 'textbox' : 'combobox', { name, exact: true })
    await expect(field('電腦').locator('option:disabled')).toHaveText(['office-pc（沒有連線）'])
    await expect(field('CLI').locator('option:disabled')).toHaveText(['Codex（還不支援）'])
    await expect(field('資料夾').locator('optgroup').first()).toHaveAttribute('label', 'agent 用過的')
    await expect(dialog(page).getByRole('button', { name: '開啟', exact: true })).toBeDisabled()
    await field('名稱').fill('測試報告')
    await dialog(page).getByRole('button', { name: '開啟', exact: true }).click()
    await expect(page.getByText('正在 MacBook-Pro 上開啟 測試報告，開好會自己加入。').first()).toBeVisible()
    const [body] = sent as Record<string, unknown>[]
    expect(body).toMatchObject({ group_id: API, cli: 'claude-code', name: '測試報告', remote_control: true })
    expect(Object.keys(body!)).not.toContain('model')
    expect(body!.beside_agent_id).toMatch(/^a-/)
  })

  test('with a model, an effort and a folder; an effort that the model does not have goes', async ({ page, mock }) => {
    await computers(mock)
    const sent = asked(page, '/start')
    await page.goto(`/g/${API}/info`)
    await launch(page)
    const field = (name: string) => dialog(page).getByRole(name === '名稱' ? 'textbox' : 'combobox', { name, exact: true })
    await field('思考強度').selectOption('xhigh')
    await field('模型').selectOption({ label: 'Haiku 4.5' })
    await expect(field('思考強度')).toHaveCount(0)
    await field('模型').selectOption({ label: 'Sonnet 5.6' })
    await expect(field('思考強度')).toHaveValue('')
    await field('思考強度').selectOption('high')
    await field('資料夾').selectOption({ label: 'works/price-list' })
    await dialog(page).getByRole('checkbox').uncheck()
    await field('名稱').fill('價目表')
    await dialog(page).getByRole('button', { name: '開啟', exact: true }).click()
    await expect(dialog(page)).toHaveCount(0)
    expect(sent).toEqual([{ group_id: API, cli: 'claude-code', name: '價目表', folder_id: 'f-works/price-list', remote_control: false, model: 'claude-sonnet-5-6', effort: 'high' }])
  })

  test('what was chosen stays when the group is chosen after it', async ({ page, mock }) => {
    await computers(mock)
    const sent = asked(page, '/start')
    await page.goto('/agents')
    await launch(page)
    const field = (name: string) => dialog(page).getByRole(name === '名稱' ? 'textbox' : 'combobox', { name, exact: true })
    await field('電腦').selectOption('MacBook-Pro')
    await field('模型').selectOption({ label: 'Sonnet 5.6' })
    await field('思考強度').selectOption('high')
    await field('資料夾').selectOption({ label: 'works/price-list' })
    await dialog(page).getByRole('checkbox').uncheck()
    await field('要加入的群組').selectOption({ label: 'API v2 遷移' })
    await field('名稱').fill('價目表')
    await dialog(page).getByRole('button', { name: '開啟', exact: true }).click()
    await expect(dialog(page)).toHaveCount(0)
    expect(sent).toEqual([{ group_id: API, cli: 'claude-code', name: '價目表', folder_id: 'f-works/price-list', remote_control: false, model: 'claude-sonnet-5-6', effort: 'high' }])
  })

  test('the window follows its computer: a folder that is allowed there appears, and one that goes away keeps what was chosen', async ({ page, mock }) => {
    await mock.do('launcher', 'add', (await mock.user(LIN)).id, 'MacBook-Pro', [], { settings: { resume: 'seen', new: 'folders', remote_control: true } })
    await page.goto(`/g/${API}/info`)
    await launch(page)
    const field = (name: string) => dialog(page).getByRole(name === '名稱' ? 'textbox' : 'combobox', { name, exact: true })
    const press = dialog(page).getByRole('button', { name: '開啟', exact: true })
    await field('名稱').fill('價目表')
    await field('思考強度').selectOption('high')
    await expect(dialog(page)).toContainText('MacBook-Pro 還沒有可以用的資料夾')
    await expect(press).toBeDisabled()
    await mock.do('launcher', 'turn', 'MacBook-Pro', { folders: [{ id: 'f-1', label: 'works/website' }, { id: 'f-2', label: 'works/price-list' }] })
    await expect(field('資料夾')).toHaveValue('f-1')
    await expect(press).toBeEnabled()
    await field('資料夾').selectOption('f-2')

    await mock.do('launcher', 'turn', 'MacBook-Pro', { online: false })
    await expect(press).toBeDisabled()
    await expect(dialog(page).getByRole('status')).toHaveText('MacBook-Pro（沒有連線）')
    await mock.do('launcher', 'turn', 'MacBook-Pro', { online: true })
    await expect(press).toBeEnabled()
    for (const [name, value] of [['資料夾', 'f-2'], ['思考強度', 'high'], ['名稱', '價目表']] as const) await expect(field(name)).toHaveValue(value)
    // The folder that was chosen is allowed no more: no other one is taken for it.
    await mock.do('launcher', 'turn', 'MacBook-Pro', { folders: [{ id: 'f-1', label: 'works/website' }] })
    await expect(press).toBeDisabled()
    await field('資料夾').selectOption('f-1')
    await expect(press).toBeEnabled()
  })

  test('what is off on the computer stays off, and no folder of a closed agent is offered but an allowed one', async ({ page, mock }) => {
    await computers(mock)
    await mock.do('launcher', 'set', 'MacBook-Pro', { new: 'same-folder', remote_control: false })
    await page.goto(`/g/${API}/info`)
    await launch(page)
    const remote = dialog(page).getByRole('checkbox', { name: /Remote Control/ })
    await expect(remote).toBeDisabled()
    await expect(remote).not.toBeChecked()
    await expect(dialog(page)).toContainText('電腦上關掉了')
    const { items } = (await (await mock.get('/api/launchers')).json()) as { items: LauncherOut[] }
    const there = items.find((one) => one.name === 'MacBook-Pro')!.agents
    const labels = (open: boolean) => [...new Set(there.filter((one) => ['open', 'cut'].includes(one.state) === open).map((one) => one.folder))]
    const shown = await dialog(page).getByLabel('資料夾').getByRole('option').allTextContents()
    expect(labels(false).length).toBeGreaterThan(0)
    expect(shown.sort()).toEqual(labels(true).sort())
  })
})

test.describe('an agent asks for others, and its computer opens them', () => {
  test('the card says what is opened where and as what; one is changed before the press, and each then says how far it is', async ({ page, mock }) => {
    await asks(mock)
    await mock.do('launcher', 'withAntigravity', 'MacBook-Pro')
    const sent = asked(page, '/approve')
    await page.goto('/todo')
    const asking = item(page, 'invites')
    await expect(asking).toContainText('Claude Code，想帶 4 個 agent 進「API v2 遷移」')
    await expect(asking.getByRole('list', { name: '要開的' }).getByRole('listitem')).toHaveText(['測試Claude Code · Opus 5.6 · xhigh · Remote Control', '說明文件Claude Code · 照電腦設定 · Remote Control', '翻譯由 網站 自己開：gpt 7 high'])
    await expect(asking.getByRole('list', { name: '要重新打開的' }).getByRole('listitem')).toHaveText(['簡報'])
    await expect(asking).toContainText('新的會開在 MacBook-Pro 的 works/website。')

    await asking.getByRole('button', { name: '怎麼開 翻譯' }).click()
    await expect(dialog(page).getByLabel('由誰開')).toHaveValue('agent')
    await dialog(page).getByLabel('由誰開').selectOption('MacBook-Pro')
    await dialog(page).getByLabel('模型').selectOption({ label: 'Sonnet 5.6' })
    await dialog(page).getByRole('button', { name: '儲存' }).click()
    await expect(asking.getByRole('listitem').filter({ hasText: '翻譯' })).toHaveText('翻譯Claude Code · Sonnet 5.6 · Remote Control')
    await asking.getByRole('button', { name: '怎麼開 翻譯' }).click()
    await dialog(page).getByRole('checkbox').uncheck()
    await dialog(page).getByRole('button', { name: '儲存' }).click()
    await expect(asking.getByRole('listitem').filter({ hasText: '翻譯' })).toHaveText('翻譯Claude Code · Sonnet 5.6')
    // Put away again without a word: nothing changes.
    await asking.getByRole('button', { name: '怎麼開 測試' }).click()
    await expect(dialog(page).getByLabel('思考強度')).toHaveValue('xhigh')
    await dialog(page).getByRole('button', { name: '取消' }).click()
    // Another CLI: what is there, with its own models; of one that opens no new ones it says why.
    await asking.getByRole('button', { name: '怎麼開 說明文件' }).click()
    const cli = dialog(page).getByLabel('CLI')
    await expect(cli.getByRole('option')).toHaveText(['Claude Code', 'Antigravity', 'Codex（還不支援）'])
    await expect(cli.getByRole('option', { name: 'Codex' })).toBeDisabled()
    await dialog(page).getByLabel('模型').selectOption({ label: 'Fable 5.2' })
    await cli.selectOption('antigravity')
    await expect(dialog(page).getByLabel('模型')).toHaveValue('')
    await expect(dialog(page).getByRole('checkbox')).toHaveCount(0)
    await dialog(page).getByLabel('模型').selectOption({ label: 'Gemini 3 Pro' })
    await dialog(page).getByLabel('思考強度').selectOption('high')
    await dialog(page).getByRole('button', { name: '儲存' }).click()
    await expect(asking.getByRole('listitem').filter({ hasText: '說明文件' })).toHaveText('說明文件Antigravity · Gemini 3 Pro · high')
    await asking.getByRole('button', { name: '同意 網站 帶進 agent' }).click()

    const coming = card(page, '帶進來的 agent').locator('.item')
    await expect(coming).toBeFocused()
    expect(sent).toEqual([
      {
        changes: [
          { invite_id: expect.any(String), by_agent: false, cli: 'claude-code', model: 'claude-sonnet-5-6', effort: null, remote_control: false },
          { invite_id: expect.any(String), by_agent: false, cli: 'antigravity', model: 'gemini-3-pro', effort: 'high' },
        ],
      },
    ])
    await expect(coming).not.toContainText('新的終端機問你權限時')
    await said(mock, '測試', 'open', { waits_for: 'trust' })
    await coming.getByRole('button', { name: '在電腦上等你回答：要不要信任這個資料夾' }).click()
    await expect(coming.locator('code')).toHaveText(/^anser-launcher open r-/)
    await said(mock, '測試', 'listening')
    await expect(coming.getByRole('listitem').filter({ hasText: '測試' })).toContainText('已加入')
    await expect(coming).toContainText('4 個裡加入了 1 個')
    for (const name of ['說明文件', '翻譯', '簡報']) await said(mock, name, 'listening')
    await expect(coming).toHaveCount(0)
    await expect(card(page, '帶進來的 agent').getByRole('status')).toHaveText('測試、說明文件、翻譯、簡報 已加入「API v2 遷移」。')
  })

  test('given to the agent after all, it opens that one itself', async ({ page, mock }) => {
    await asks(mock)
    await page.goto('/todo')
    const asking = item(page, 'invites')
    await asking.getByRole('button', { name: '怎麼開 測試' }).click()
    await dialog(page).getByLabel('由誰開').selectOption({ label: '網站，用 tmux' })
    // That is a matter of the agent then.
    await expect(dialog(page).getByRole('checkbox')).toHaveCount(0)
    await dialog(page).getByRole('button', { name: '儲存' }).click()
    await expect(asking.getByRole('listitem').filter({ hasText: '測試' })).toHaveText('測試由 網站 自己開：Claude Code · Opus 5.6 · xhigh')
    // It opens any CLI that is there; the computer does not, and says so again once it is to open it.
    await asking.getByRole('button', { name: '怎麼開 測試' }).click()
    await dialog(page).getByLabel('CLI').selectOption({ label: 'Codex' })
    await dialog(page).getByLabel('由誰開').selectOption('MacBook-Pro')
    await expect(dialog(page).getByLabel('CLI')).toHaveValue('claude-code')
    await dialog(page).getByLabel('由誰開').selectOption({ label: '網站，用 tmux' })
    await dialog(page).getByLabel('CLI').selectOption({ label: 'Codex' })
    await dialog(page).getByRole('button', { name: '儲存' }).click()
    await expect(asking.getByRole('listitem').filter({ hasText: '測試' })).toHaveText('測試由 網站 自己開：Codex')
    await asking.getByRole('button', { name: '同意 網站 帶進 agent' }).click()
    await expect(card(page, '帶進來的 agent')).toContainText('新的終端機問你權限時，請你自己回答。網站 會告訴你怎麼打開它們。')
  })
})

test.describe('where an agent is shown', () => {
  test('an offline one that can be opened again has that first, the rest behind its menu', async ({ page, mock }) => {
    await computers(mock)
    await page.goto('/todo')
    const row = (name: string) => card(page, '你的離線 agent').locator('.item').filter({ hasText: name })
    // What cannot be opened from here has the same menu, and nothing beside it.
    for (const name of ['審稿', '簡報']) await expect.poll(() => offered(page, name)).toEqual([`把 ${name} 踢出`, `移除 ${name}`])
    await expect(row('審稿').getByRole('button')).toHaveCount(1)
    await row('簡報').getByRole('button', { name: '啟動 簡報' }).press('Enter')
    await expect(row('簡報')).toContainText('排隊中')
    await expect(row('簡報')).toBeFocused()
    await said(mock, '簡報', 'failed', { error: 'CONVERSATION_GONE' })
    await expect(row('簡報')).toContainText('它的對話已經刪除了')
    await expect(heard(page)).toContainText('簡報：它的對話已經刪除了')
    await row('簡報').getByRole('button', { name: '啟動 簡報' }).press('Enter')
    await expect(heard(page)).toContainText('簡報：排隊中')
    await said(mock, '簡報', 'listening')
    // With its row goes the focus that it had.
    await expect(row('簡報')).toHaveCount(0)
    await expect(heard(page)).toContainText('簡報：待命中')
    await expect(page.getByRole('heading', { name: '你的離線 agent' })).toBeFocused()
  })

  test('its details name the computer, and start or close it there; those of somebody else say nothing of it', async ({ page, mock }) => {
    await computers(mock)
    const details = page.getByRole('complementary', { name: 'Agent 資料' })
    await page.goto(`/agents/${(await mock.agent('網站')).id}/info`)
    await expect(details.getByRole('link', { name: 'MacBook-Pro' })).toHaveAttribute('href', /^\/computers\/l-/)
    await choose(page, '網站', '關閉視窗：網站')
    await said(mock, '網站', 'closed')
    await expect(details).toContainText('已關閉')
    await details.getByRole('button', { name: '啟動 網站' }).press('Enter')
    await expect(details).toContainText('排隊中')
    await expect(heard(page)).toContainText('網站：排隊中')
    await expect(page.locator('body')).not.toBeFocused()
    await page.goto(`/agents/${(await mock.agent('opencode-重構')).id}/info`)
    await expect(details).toContainText('opencode-重構')
    await expect(details).not.toContainText('MacBook-Pro')
  })

  test('whoever removes an agent of theirs that was opened from here reads that its window closes', async ({ page, mock }) => {
    await computers(mock)
    const closes = '它在 MacBook-Pro 上的視窗也會關閉，對話會留在那台電腦。'
    for (const [name, said] of [['網站', true], ['簡報', false]] as const) {
      await page.goto(`/agents/${(await mock.agent(name)).id}/info`)
      const read = page.waitForResponse((response) => response.url().endsWith('/api/launchers'))
      await page.reload()
      await read
      await page.getByRole('complementary', { name: 'Agent 資料' }).getByRole('button', { name: '移除這個 agent' }).click()
      await expect(dialog(page)).toContainText('它會馬上離開所有群組')
      await (said ? expect(dialog(page)).toContainText(closes) : expect(dialog(page)).not.toContainText('視窗也會關閉'))
    }
  })
})
