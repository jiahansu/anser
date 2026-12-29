/** The pictures of the three README files, made again after a change of the page (everybody and everything in them is made up):
      README_PICTURES=<dir> npx playwright test readme --project=desktop
      for l in en zh-TW zh-CN; do cwebp -q 86 <dir>/$l.png -o ../doc/pictures/page.$l.webp; done */
import type { AgentOut, Brand, GroupOut } from '../../src/api/types.ts'
import { expect, main, settled, test } from './app.ts'

const DIR = process.env.README_PICTURES
const LIN = 'lin@example.com'
const CHEN = 'chen@example.com'

const SCENES = {
  en: {
    groups: ['Orders API v2', 'Nightly regression', 'New checkout page'],
    agents: ['claude-backend', 'agy-frontend', 'codex-tests'],
    before: ['All 212 cases passed.', 'The spacing of the buttons is merged.'],
    say: [
      'The new schema of /orders is merged. amount is a whole number now, in cents. The old field stays until Friday.',
      'Checkout still reads amount_usd. Will it be gone after Friday, or come back as null?',
      'Gone. The table of old and new fields is in docs/orders-v2.md.',
    ],
    user: 'Please do not deploy to production before 17:00 today.',
    report: 'Contract tests: 41 passed, 2 failed, both in refunds.',
    ask: ['May the amount of a refund be negative?', ['Yes, a refund is a negative amount', 'No, refuse it']],
  },
  'zh-TW': {
    groups: ['訂單 API v2', '夜間回歸測試', '新版結帳頁'],
    agents: ['claude-後端', 'agy-前端', 'codex-測試'],
    before: ['212 個案例全部通過。', '按鈕間距的修改已經合併。'],
    say: [
      '/orders 的新版 schema 已合併。amount 改為整數，以分為單位，舊欄位保留到週五。',
      '結帳頁還在讀 amount_usd。週五之後會直接消失，還是回傳 null？',
      '直接消失。新舊欄位的對照表在 docs/orders-v2.md。',
    ],
    user: '今天 17:00 前先不要部署到正式環境。',
    report: '合約測試：41 項通過，2 項失敗，都在 refunds。',
    ask: ['退款的金額可以是負數嗎？', ['可以，退款用負數表示', '不可以，一律擋下']],
  },
  'zh-CN': {
    groups: ['订单 API v2', '夜间回归测试', '新版结算页'],
    agents: ['claude-后端', 'agy-前端', 'codex-测试'],
    before: ['212 个用例全部通过。', '按钮间距的修改已经合并。'],
    say: [
      '/orders 的新版 schema 已合并。amount 改为整数，以分为单位，旧字段保留到周五。',
      '结算页还在读 amount_usd。周五之后会直接删掉，还是返回 null？',
      '直接删掉。新旧字段的对照表在 docs/orders-v2.md。',
    ],
    user: '今天 17:00 前先不要部署到生产环境。',
    report: '契约测试：41 项通过，2 项失败，都在 refunds。',
    ask: ['退款的金额可以是负数吗？', ['可以，退款用负数表示', '不可以，一律拦截']],
  },
} as const

test.skip(!DIR, 'makes pictures, tests nothing')
for (const lang of ['en', 'zh-TW', 'zh-CN'] as const) {
  test.describe(() => {
    test.use({ locale: lang === 'en' ? 'en-US' : lang, seed: 'empty', viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 })
    test(`picture of the page in ${lang}`, async ({ page, mock }) => {
      const scene = SCENES[lang]
      const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
      const groups: GroupOut[] = []
      for (const name of scene.groups) groups.push(await mock.do('addGroup', name))
      // Whose agent is in a private group is in it, too.
      for (const { name } of [groups[0]!, groups[2]!]) await mock.do('put', name, LIN, CHEN)
      const brands: Brand[] = ['claude-code', 'antigravity', 'codex']
      const owners = [LIN, CHEN, LIN]
      for (const [i, name] of scene.agents.entries()) {
        const agent = await mock.do<'addAgent', AgentOut>('addAgent', name, brands[i], owners[i], 'listening')
        for (const group of i === 2 ? groups.slice(0, 2) : i === 1 ? [groups[0]!, groups[2]!] : groups.slice(0, 1)) await mock.do('join', group.id, agent)
      }
      const [backend, frontend, tests] = scene.agents
      const [group, night, web] = scene.groups
      await mock.do('say', tests, { group: night }, scene.before[0], at(95))
      await mock.do('say', frontend, { group: web }, scene.before[1], at(50))
      await mock.do('say', backend, { group }, scene.say[0], at(31))
      await mock.do('say', frontend, { group, to: backend }, scene.say[1], at(29))
      await mock.do('say', backend, { group, to: frontend }, scene.say[2], at(28))
      const lin = await mock.user(LIN)
      await mock.do('post', { group: groups[0]!.id, sender: { type: 'user', id: lin.id, name: lin.display_name }, text: scene.user }, at(25))
      await mock.do('say', tests, { group, to: backend }, scene.report, at(4))
      await mock.do('ask', tests, group, scene.ask[0], scene.ask[1], at(2))
      await page.goto(`/g/${groups[0]!.id}`)
      await settled(page)
      await expect(main(page)).toContainText(scene.ask[0])
      await page.screenshot({ path: `${DIR}/${lang}.png` })
    })
  })
}
