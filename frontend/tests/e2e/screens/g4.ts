/** Screens of conversations: the lists, groups, private chats, files, their dialogs. Walked by `../screens.spec.ts`. */
import type { Locator, Page } from '@playwright/test'
import type { MessagePage } from '../../../src/api/types.ts'
import { API, choose as chooseItem, colleague, composer, dialog, expect, info, list, main, messageMenu, type Mock, opened, openInfo, tr } from '../app.ts'
import { choose, drag, media, picture, plain, png } from '../attached.ts'
import { cutter, cutting, photo } from '../pictures.ts'
import { agentPath, announceIn, endedAgent, firstMessage, groupPath, NOTICE, type Screen, WIDE, WRITTEN } from './shared.ts'

const fileCard = (page: Page, name: string) => main(page).getByRole('group', { name: tr('status.line.file', { name }), exact: true })
const writing = (page: Page) => composer(page, tr('composer.aria'))
const text = (page: Page) => writing(page).getByLabel(tr('composer.text'))

const LATER = `${NOTICE}\n\n1 月 1 日放假，問題等 2 日再問。`
const openNotice = (page: Page) => main(page).getByRole('button', { name: tr('announcement.open') }).click()
const editNotice = async (page: Page) => {
  await main(page).getByRole('button', { name: tr('announcement.edit') }).click()
  await opened(page, tr('announcement.edit'))
}

const drawn = (inside: Locator) => expect.poll(() => inside.locator('canvas').evaluate((el: HTMLCanvasElement) => el.width)).toBeGreaterThan(1)
async function attach(page: Page): Promise<void> {
  await choose(writing(page), picture('錯誤畫面.png'), plain('contract-test-results-refunds-negative-amounts-2026-12-26.tar.gz', 12 * 1024 * 1024))
  await text(page).fill('Both belong to the refunds.')
  await drawn(writing(page))
}

const latest = (page: Page) => main(page).locator('article').last()
const touched = (page: Page) => page.evaluate(() => matchMedia('(pointer: coarse)').matches)
async function replying(page: Page): Promise<void> {
  await (await messageMenu(page, latest(page), await touched(page))).getByRole('menuitem', { name: tr('messages.menu.reply'), exact: true }).click()
  await expect(writing(page).locator('.reply')).toBeVisible()
}
/** Replies in every kind of bubble: to a long message, to a file without a note, to a question; by this user and by another. */
async function answerEach(mock: Mock): Promise<void> {
  const [lin, chen] = [(await mock.user('lin@example.com')).id, (await mock.user('chen@example.com')).id]
  const { items } = (await (await mock.get(`/api/groups/${API}/messages`)).json()) as MessagePage
  const said = await mock.do<'say', { id: string }>('say', 'claude-後端', { group: 'API v2 遷移' }, WRITTEN)
  const file = items.find((one) => one.file)!
  const question = items.find((one) => one.question)!
  await mock.do('open', 'API v2 遷移')
  await mock.do('sendFromUser', lin, { group: API }, 'Fine, go on.', said.id)
  await mock.do('sendFromUser', lin, { group: API, agent: (await mock.agent('claude-後端')).id }, 'This one is old.', file.id)
  await mock.do('sendFromUser', chen, { group: API }, 'I would say no.', question.id)
}

const shareMedia = (mock: Mock, name: string, file: string, note: string, play = {}) =>
  mock.do('shareBytes', 'codex-測試', { group: 'API v2 遷移' }, name, media(file).toString('base64'), note, { seconds: 4, ...play })

/** An agent of somebody else leads a group that this user created, and has reported. */
async function leadsMine(mock: Mock): Promise<void> {
  await mock.do('setLead', (await mock.user('lin@example.com')).id, (await mock.group('夜間回歸')).id, (await mock.agent('gemini-翻譯')).id)
  await mock.do('say', 'gemini-翻譯', { to: 'lin@example.com', kind: 'progress' }, 'orders 翻譯完成，refunds 週五交。')
}

export const screens: Screen[] = [
  { name: 'chats-failed', path: '/chats', before: (_mock, page) => page.route(/\/api\/(chats|todo)$/, (route) => route.fulfill({ status: 500, json: {} })) },
  { name: 'chats', path: '/chats' },
  { name: 'chats-empty', path: '/chats', seed: 'empty' },
  { name: 'group', path: `/g/${API}` },
  { name: 'group-start', path: `/g/${API}`, after: (page) => main(page).locator('.scroller').evaluate((el) => (el.scrollTop = 0)) },
  { name: 'group-one-agent-composer', path: `/g/${API}`, after: async (page) => {
    // By the agent, not by the label of its choice: what stands after the name is worded elsewhere.
    const to = writing(page).getByRole('combobox', { name: tr('composer.to.label') })
    await to.selectOption(await to.locator('option').filter({ hasText: 'claude-文件' }).getAttribute('value'))
    await text(page).fill('回來以後先看 docs/orders-v2.md。\n然後更新版本說明。')
  } },
  { name: 'group-written', path: `/g/${API}`, before: (mock) => mock.do('say', 'claude-後端', { group: 'API v2 遷移' }, WRITTEN) },
  { name: 'group-written-own', path: `/g/${API}`, before: async (mock) => mock.do('sendFromUser', (await mock.user('lin@example.com')).id, { group: API }, WRITTEN) },
  { name: 'group-written-to-one', path: `/g/${API}`, before: (mock) => mock.do('say', 'claude-後端', { group: 'API v2 遷移', to: 'codex-測試' }, WRITTEN) },
  { name: 'group-written-wide', path: `/g/${API}`, before: (mock) => mock.do('say', 'claude-後端', { group: 'API v2 遷移' }, WIDE) },
  { name: 'group-message-menu', path: `/g/${API}`, after: async (page) => void (await messageMenu(page, latest(page), await touched(page))) },
  // The longest line there is: a name and a text that do not fit.
  { name: 'group-reply', path: `/g/${API}`, before: (mock) => mock.do('say', 'claude-後端', { group: 'API v2 遷移' }, WRITTEN), after: replying },
  { name: 'group-replied', path: `/g/${API}`, before: answerEach },
  { name: 'direct-reply', path: agentPath('claude-後端', '/a'), after: replying },
  { name: 'group-composer-near-limit', path: `/g/${API}`, after: (page) => text(page).fill('字'.repeat(2400)) },
  { name: 'group-composer-too-long', path: `/g/${API}`, after: (page) => text(page).fill('字'.repeat(2600)) },
  { name: 'group-info', path: `/g/${API}/info` },
  { name: 'group-announcement', path: `/g/${API}`, before: (mock) => announceIn(mock, API) },
  { name: 'group-announcement-open', path: `/g/${API}`, before: (mock) => announceIn(mock, API), after: openNotice },
  { name: 'group-announcement-written', path: `/g/${API}`, before: (mock) => announceIn(mock, API, WRITTEN), after: openNotice },
  { name: 'group-announcement-changed', path: `/g/${API}`, before: async (mock) => {
    await announceIn(mock, API)
    await announceIn(mock, API, WRITTEN, 'claude-後端')
  }, after: (page) => main(page).locator('.announced summary').last().click() },
  { name: 'group-announcement-longest', path: `/g/${API}`, before: (mock) => announceIn(mock, API, '字'.repeat(500), 'claude-後端'), after: openNotice },
  { name: 'group-announcement-deleted', path: async (mock) => {
    const { id } = await mock.group('實驗沙盒')
    await announceIn(mock, id)
    await mock.do('deleteGroup', (await mock.user('lin@example.com')).id, id)
    return `/g/${id}`
  } },
  { name: 'group-paused-announcement', path: async (mock) => {
    const { id } = await mock.group('夜間回歸')
    await announceIn(mock, id)
    return `/g/${id}`
  }, after: openNotice },
  { name: 'dialog-announcement-first', path: groupPath('實驗沙盒'), after: async (page, _mock, narrow) => {
    await (await openInfo(page, narrow, tr('group.infoLink'))).getByRole('button', { name: tr('announcement.write') }).click()
    await opened(page, tr('announcement.write'))
  } },
  { name: 'dialog-announcement', path: `/g/${API}`, before: (mock) => announceIn(mock, API), after: editNotice },
  { name: 'dialog-announcement-by-agent', path: `/g/${API}`, before: (mock) => announceIn(mock, API, LATER, 'claude-後端'), after: editNotice },
  { name: 'dialog-announcement-earlier', path: `/g/${API}`, before: async (mock) => {
    await announceIn(mock, API)
    await announceIn(mock, API, '')
    await announceIn(mock, API, LATER, 'claude-後端')
  }, after: async (page) => {
    await editNotice(page)
    await dialog(page).getByText(tr('announcement.earlier')).click()
    await dialog(page).getByRole('button', { name: tr('announcement.use') }).scrollIntoViewIfNeeded()
  } },
  { name: 'dialog-announcement-renewed', path: `/g/${API}`, before: (mock) => announceIn(mock, API), after: async (page, mock) => {
    await editNotice(page)
    await announceIn(mock, API, LATER, 'claude-後端')
    await expect(dialog(page).getByRole('alert')).toBeVisible()
  } },
  { name: 'dialog-announcement-overtaken', path: `/g/${API}`, before: (mock) => announceIn(mock, API), typed: [NOTICE.slice(0, 20)], after: async (page, mock) => {
    await editNotice(page)
    await dialog(page).getByLabel(tr('announcement.field')).fill(NOTICE.slice(0, 20))
    await announceIn(mock, API, LATER, 'claude-後端')
    await expect(dialog(page).getByRole('alert')).toContainText('claude-後端')
  } },
  { name: 'dialog-announcement-written', path: `/g/${API}`, before: async (mock) => {
    await announceIn(mock, API, WRITTEN)
    await announceIn(mock, API, LATER, 'claude-後端')
  }, after: async (page) => {
    await editNotice(page)
    await dialog(page).getByText(tr('announcement.earlier')).click()
    await dialog(page).getByRole('button', { name: tr('announcement.use') }).scrollIntoViewIfNeeded()
  } },
  { name: 'dialog-announcement-too-long', path: `/g/${API}`, before: (mock) => announceIn(mock, API), after: async (page) => {
    await editNotice(page)
    await dialog(page).getByLabel(tr('announcement.field')).fill('字'.repeat(520))
  } },
  { name: 'group-info-not-admin', path: `/g/${API}/info`, me: 'chen@example.com' },
  { name: 'group-info-lead-offline', path: `/g/${API}/info`, before: (mock) => mock.do('setPresence', 'claude-後端', 'offline', 301) },
  { name: 'group-deleted', path: async (mock) => {
    const { id } = await mock.group('每週發版')
    const lin = (await mock.user('lin@example.com')).id
    for (const name of ['claude-文件', 'claude-後端']) await mock.do('kick', lin, id, (await mock.agent(name)).id)
    await mock.do('deleteGroup', lin, id)
    return `/g/${id}`
  } },
  { name: 'group-deleted-info', path: async (mock) => {
    const { id } = await mock.group('實驗沙盒')
    await mock.do('deleteGroup', (await mock.user('lin@example.com')).id, id)
    return `/g/${id}/info`
  } },
  { name: 'group-window', path: async (mock) => `/g/${(await mock.group('資料標註')).id}?m=${await firstMessage(mock, '第 1 批第 30 張')}` },
  { name: 'group-same-name', path: '/chats', before: async (mock) => mock.do('createGroup', (await mock.user('lin@example.com')).id, '實驗沙盒') },
  { name: 'group-paused', path: groupPath('夜間回歸') },
  { name: 'group-paused-by-user', path: `/g/${API}`, before: async (mock) => mock.do('pause', API, await colleague(mock)) },
  { name: 'group-public-agent', path: groupPath('前端改版'), before: (mock) => mock.do('say', '公用助理', { group: '前端改版' }, '截圖整理好了，放在 shots/ 裡。') },
  { name: 'group-without-members', path: groupPath('實驗沙盒') },
  { name: 'group-missing', path: '/g/g-aaaaaaaaaaaa' },
  { name: 'group-file', path: `/g/${API}`, after: (page) => fileCard(page, 'orders-v2-對照表.md').scrollIntoViewIfNeeded() },
  { name: 'group-file-not-mine', path: `/g/${API}`, me: 'chen@example.com', after: (page) => fileCard(page, 'orders-v2-對照表.md').scrollIntoViewIfNeeded() },
  { name: 'group-file-deleted', path: groupPath('前端改版'), after: (page) => fileCard(page, 'dark-mode-shots.zip').scrollIntoViewIfNeeded() },
  { name: 'group-file-long-name', path: `/g/${API}`, before: (mock) =>
    mock.do('shareFile', 'codex-測試', { group: 'API v2 遷移', to: 'claude-後端' }, `${'contract-test-results-refunds-negative-amounts-'.repeat(2)}2026-12-26.tar.gz`, 50 * 1024 * 1024, '全部的測試輸出，含兩個失敗案例的請求和回應。\n看 refunds/ 底下的就好。') },
  { name: 'dialog-delete-file', path: `/g/${API}`, after: async (page) => {
    await fileCard(page, 'orders-v2-對照表.md').getByRole('button', { name: tr('file.delete.aria', { name: 'orders-v2-對照表.md' }) }).click()
    await opened(page, tr('common.confirm.delete', { name: 'orders-v2-對照表.md' }))
  } },
  { name: 'group-file-picture', path: `/g/${API}`, before: (mock) => mock.do('shareBytes', 'codex-測試', { group: 'API v2 遷移' }, 'refunds-chart.png', png(900, 600).toString('base64'), '負數的案例都在左邊。'), after: async (page) => {
    await fileCard(page, 'refunds-chart.png').scrollIntoViewIfNeeded() // drawn only in view
    await drawn(fileCard(page, 'refunds-chart.png'))
  } },
  { name: 'dialog-file-picture', path: `/g/${API}`, before: (mock) => mock.do('shareBytes', 'codex-測試', { group: 'API v2 遷移' }, 'refunds-chart.png', png(900, 600).toString('base64')), after: async (page) => {
    await fileCard(page, 'refunds-chart.png').getByRole('button', { name: tr('file.picture.aria', { name: 'refunds-chart.png' }) }).click()
    await opened(page, 'refunds-chart.png')
    await drawn(dialog(page))
  } },
  { name: 'group-video', path: `/g/${API}`, before: (mock) => shareMedia(mock, 'checkout-demo.mp4', 'h264.mp4', '新的結帳流程，後半是退款。'), after: (page) => fileCard(page, 'checkout-demo.mp4').scrollIntoViewIfNeeded() },
  { name: 'group-video-playing', path: `/g/${API}`, before: (mock) => shareMedia(mock, 'checkout-demo.mp4', 'h264.mp4', '新的結帳流程，後半是退款。'), after: async (page) => {
    await fileCard(page, 'checkout-demo.mp4').getByRole('button', { name: tr('file.play.aria', { name: 'checkout-demo.mp4' }) }).click()
    const video = fileCard(page, 'checkout-demo.mp4').locator('video')
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeGreaterThan(0)
    await video.evaluate((el: HTMLVideoElement) => el.pause())
  } },
  { name: 'group-video-unplayable', path: `/g/${API}`, before: (mock) => shareMedia(mock, 'checkout-demo-4k.mp4', 'hevc.mp4', '', { type: 'video/mp4; codecs="hvc1.1.6.L150.B0"' }), after: (page) => fileCard(page, 'checkout-demo-4k.mp4').scrollIntoViewIfNeeded() },
  { name: 'group-video-failed', path: `/g/${API}`, before: (mock) => shareMedia(mock, 'checkout-demo.mp4', 'h264.mp4', ''), after: async (page) => {
    await page.route('**/play', (route) => route.abort())
    await fileCard(page, 'checkout-demo.mp4').getByRole('button', { name: tr('file.play.aria', { name: 'checkout-demo.mp4' }) }).click()
    await expect(fileCard(page, 'checkout-demo.mp4').getByRole('alert')).toBeVisible()
  } },
  { name: 'group-video-own', path: `/g/${API}`, after: async (page) => {
    await choose(writing(page), { name: 'checkout-demo.mp4', mimeType: 'video/mp4', buffer: media('h264.mp4') })
    await writing(page).getByRole('button', { name: tr('composer.send.all') }).click()
    await fileCard(page, 'checkout-demo.mp4').scrollIntoViewIfNeeded()
  } },
  { name: 'group-sound', path: `/g/${API}`, before: (mock) => shareMedia(mock, 'standup-2026-12-26.mp3', 'sound.mp3', '今天站立會議的錄音。', { seconds: 754 }), after: (page) => fileCard(page, 'standup-2026-12-26.mp3').scrollIntoViewIfNeeded() },
  { name: 'group-attached', path: `/g/${API}`, typed: ['錯誤畫面.png'], after: attach },
  { name: 'group-attached-many', path: `/g/${API}`, after: async (page) => {
    await choose(writing(page), ...Array.from({ length: 11 }, (_, n) => plain(`contract-test-results-refunds-negative-amounts-2026-12-${n}.tar.gz`)), plain('empty.txt', 0))
    await expect(writing(page).getByRole('alert')).toHaveCount(2)
  } },
  { name: 'group-uploading', path: `/g/${API}`, typed: ['錯誤畫面.png'], before: (mock) => mock.set({ uploadStall: 4 * 1024 * 1024 }), after: async (page) => {
    await attach(page)
    await writing(page).getByRole('button', { name: tr('composer.send.all') }).click()
    await expect(writing(page).getByRole('progressbar')).toHaveAttribute('aria-valuenow', /[1-9]\d/)
  } },
  { name: 'group-upload-failed', path: `/g/${API}`, typed: ['錯誤畫面.png'], before: (_mock, page) => page.route('**/files/up/**', (route) => route.abort()), after: async (page) => {
    await attach(page)
    await writing(page).getByRole('button', { name: tr('composer.send.all') }).click()
    await expect(writing(page).getByRole('alert')).toContainText(tr('errors.NETWORK'))
  } },
  { name: 'group-drop', path: `/g/${API}`, after: async (page) => {
    await drag(page, 'dragover', main(page).locator('.scroller'), [plain('a.txt')])
    await expect(main(page).getByText(tr('composer.files.drop'))).toBeVisible()
  } },
  { name: 'direct-file', path: agentPath('claude-後端', '/a'), after: (page) => fileCard(page, 'refunds-plan.pdf').scrollIntoViewIfNeeded() },
  { name: 'agent-history-file', path: agentPath('claude-後端', '/agents'), after: (page) => fileCard(page, 'orders-v2-對照表.md').scrollIntoViewIfNeeded() },
  { name: 'direct', path: agentPath('claude-後端', '/a') },
  { name: 'direct-public', path: agentPath('公用助理', '/a'), me: 'chen@example.com' },
  { name: 'group-info-public', path: groupPath('前端改版', '/info') },
  { name: 'direct-lead', path: agentPath('gemini-翻譯', '/a'), before: leadsMine },
  { name: 'direct-lead-over', path: agentPath('gemini-翻譯', '/a'), before: async (mock) => {
    await leadsMine(mock)
    await mock.do('setLead', (await mock.user('lin@example.com')).id, (await mock.group('夜間回歸')).id, null)
  } },
  { name: 'direct-public-start', path: agentPath('公用助理', '/a') },
  { name: 'direct-public-waiting', path: agentPath('公用助理', '/a'), after: async (page) => {
    await writing(page).getByRole('textbox').fill('?')
    await writing(page).getByRole('button', { name: tr('composer.send.one') }).click()
    await expect(main(page).getByText(tr('status.receipt.waitingSoon'))).toBeVisible()
  } },
  { name: 'direct-of-others', path: agentPath('agy-前端', '/a') },
  { name: 'direct-ended', path: async (mock) => `/a/${await endedAgent(mock)}` },
  { name: 'agents', path: '/agents' },
  { name: 'agents-offline', path: '/agents?presence=offline' },
  { name: 'agents-ended', path: '/agents', after: async (page) => {
    await list(page).getByLabel(tr('agentList.filter.status')).selectOption({ label: tr('agentList.filter.ended') })
    await expect(list(page)).toContainText('codex-舊版')
  } },
  { name: 'dialog-create-group', path: '/chats', after: async (page) => {
    await page.getByRole('button', { name: tr('chatList.create.title') }).click()
    await opened(page, tr('chatList.create.title'))
    await dialog(page).getByRole('button', { name: tr('chatList.create.action'), exact: true }).click()
    await expect(dialog(page).getByRole('alert')).toHaveText(tr('group.name.missing'))
  } },
  { name: 'dialog-name-taken', path: '/chats', after: async (page) => {
    await page.getByRole('button', { name: tr('chatList.create.title') }).click()
    await opened(page, tr('chatList.create.title'))
    await dialog(page).getByLabel(tr('group.name.label')).fill('實驗沙盒')
    await expect(dialog(page).getByRole('status')).toHaveText(tr('group.name.taken'))
  } },
  { name: 'dialog-create-group-icon', path: '/chats', after: async (page) => {
    await page.getByRole('button', { name: tr('chatList.create.title') }).click()
    await opened(page, tr('chatList.create.title'))
    await dialog(page).getByRole('button', { name: tr('groupIcon.choose') }).click()
    await expect(dialog(page).getByRole('radio')).toHaveCount(33)
  } },
  { name: 'dialog-group-icon', path: `/g/${API}`, after: async (page, _mock, narrow) => {
    await (await openInfo(page, narrow, tr('group.infoLink'))).getByRole('button', { name: tr('groupIcon.change') }).click()
    await opened(page, tr('groupIcon.change'))
    await expect(dialog(page).getByRole('radio', { name: tr('groupIcon.icon.branch') })).toBeChecked()
  } },
  { name: 'dialog-create-group-icon-missing', path: '/chats', after: async (page) => {
    await page.getByRole('button', { name: tr('chatList.create.title') }).click()
    await opened(page, tr('chatList.create.title'))
    await dialog(page).getByRole('button', { name: tr('groupIcon.choose') }).click()
    await dialog(page).getByRole('button', { name: tr('chatList.create.action'), exact: true }).click()
    await expect(dialog(page).getByRole('alert')).toHaveText(tr('group.name.missing'))
  } },
  { name: 'group-letters-wide', path: `/g/${API}`, before: async (mock) => {
    const chen = await colleague(mock)
    await mock.do('rename', chen, API, 'mmWave 雷達')
    await mock.do('setLook', chen, API, { icon: null })
  } },
  { name: 'group-picture', path: `/g/${API}/info`, before: async (mock) => mock.do('wearPicture', await colleague(mock), 'API v2 遷移') },
  { name: 'chats-picture', path: '/chats', before: async (mock) => mock.do('wearPicture', await colleague(mock), 'API v2 遷移') },
  { name: 'dialog-group-icon-own', path: `/g/${API}`, before: async (mock) => mock.do('wearPicture', await colleague(mock), 'API v2 遷移'), after: async (page, _mock, narrow) => {
    await (await openInfo(page, narrow, tr('group.infoLink'))).getByRole('button', { name: tr('groupIcon.change') }).click()
    await opened(page, tr('groupIcon.change'))
    await expect(dialog(page).getByRole('radio', { name: tr('groupIcon.picture.own') })).toBeChecked()
  } },
  { name: 'dialog-group-icon-refused', path: `/g/${API}`, after: async (page, _mock, narrow) => {
    await (await openInfo(page, narrow, tr('group.infoLink'))).getByRole('button', { name: tr('groupIcon.change') }).click()
    await opened(page, tr('groupIcon.change'))
    await dialog(page).locator('input[type=file]').setInputFiles({ name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF') })
    await expect(dialog(page).getByRole('alert').filter({ hasText: tr('errors.INVALID_PICTURE') })).toBeVisible()
  } },
  { name: 'dialog-picture', path: `/g/${API}`, after: async (page, _mock, narrow) => {
    await (await openInfo(page, narrow, tr('group.infoLink'))).getByRole('button', { name: tr('groupIcon.change') }).click()
    await opened(page, tr('groupIcon.change'))
    await cutting(page, await photo(page))
  } },
  { name: 'dialog-picture-limit', path: `/g/${API}`, before: (mock) => mock.set({ picturesLeft: 0 }), after: async (page, _mock, narrow) => {
    await (await openInfo(page, narrow, tr('group.infoLink'))).getByRole('button', { name: tr('groupIcon.change') }).click()
    await opened(page, tr('groupIcon.change'))
    await cutting(page)
    await cutter(page).getByRole('button', { name: tr('common.action.save') }).click()
    await expect(cutter(page).getByRole('alert')).toHaveText(tr('errors.RATE_LIMITED.minutes', { n: 30 }))
  } },
  { name: 'dialog-create-group-picture', path: '/chats', after: async (page) => {
    await page.getByRole('button', { name: tr('chatList.create.title') }).click()
    await opened(page, tr('chatList.create.title'))
    await dialog(page).getByRole('button', { name: tr('groupIcon.choose') }).click()
    await cutting(page)
    await cutter(page).getByRole('button', { name: tr('groupIcon.picture.use') }).click()
    await expect(cutter(page)).toHaveCount(0)
    await expect(dialog(page).getByRole('radio', { name: tr('groupIcon.picture.own') })).toBeChecked()
  } },
  { name: 'group-unknown-look', path: `/g/${API}/info`, before: (mock) => mock.do('wearLater', 'API v2 遷移') },
  { name: 'dialog-kick-online', path: `/g/${API}`, after: async (page, _mock, narrow) => {
    await openInfo(page, narrow, tr('group.infoLink'))
    await chooseItem(page, 'codex-測試', tr('common.action.kickOne', { name: 'codex-測試' }))
    // The dialog is worded elsewhere: any heading will do.
    await opened(page)
  } },
  { name: 'dialog-add-public', path: `/g/${API}`, after: async (page, _mock, narrow) => {
    await (await openInfo(page, narrow, tr('group.infoLink'))).getByRole('button', { name: tr('addAgent.title') }).click()
    await opened(page, tr('addAgent.title'))
    await expect(dialog(page).getByRole('button', { name: tr('addAgent.add.aria', { name: '公用助理' }) })).toBeVisible()
  } },
  { name: 'dialog-add-agents', me: 'chen@example.com', path: `/g/${API}`, after: async (page, _mock, narrow) => {
    await (await openInfo(page, narrow, tr('group.infoLink'))).getByRole('button', { name: tr('addAgent.title') }).click()
    await opened(page, tr('addAgent.title'))
    await dialog(page).getByText(tr('addAgent.offline', { n: 1 })).click()
    await expect(dialog(page).getByText('cursor-樣式')).toBeVisible()
  } },
  { name: 'dialog-join-group', path: agentPath('codex-測試', '/agents', '/info'), after: async (page) => {
    await info(page).getByRole('button', { name: tr('joinGroup.action') }).click()
    await opened(page, tr('joinGroup.title', { name: 'codex-測試' }))
  } },
  { name: 'dialog-delete-group', path: groupPath('實驗沙盒'), after: async (page, _mock, narrow) => {
    await openInfo(page, narrow, tr('group.infoLink'))
    await info(page).getByRole('button', { name: tr('groupInfo.delete.action') }).click()
    await opened(page, tr('common.confirm.delete', { name: '實驗沙盒' }))
  } },
]
