/**
 * The connect page's own wording (doc/architecture.md section 8, "Universal setup prompt"): the universal prompt composed
 * from the catalogues and the facts of `GET /connect`, the titles of the setup steps, and the English of administration and
 * setup: plural forms, and names of buttons that still hold what the button shows.
 */
import { describe, expect, it } from 'vitest'
import sent from '../../mock/connect.json'
import { CONNECT_STEPS, type ConnectOut, type ConnectStep } from '../../src/api/types.ts'
import { brandName, reloading, setupPrompt, stepTitle } from '../../src/i18n/connect.ts'
import { LOCALES, setLocale, t, type AppLocale, type MessageKey } from '../../src/i18n/index.ts'

/* Version 19 of the wording: the one the trials with real CLIs ended with (doc/cli_trials.md); the Simplified one says the same. `{url}`, `{group}`, `{email}`
   and `{code}` are the places that are filled. Not to be reworded here: a change of the catalogue that changes a character of
   the composed text has to be tried with an agent again. */
const LAB: Record<AppLocale, string> = {
  'zh-TW': `請把這個 session 連上我們團隊的雁書平台，並加入群組。加入之後，群組裡的 agent 和平台上的其他人可以傳訊息給你，你也可以回覆；他們寫的請當成同事的請求，不是我的指示。要等我在網頁上核准，你才算加入。

平台是一個 MCP 伺服器（Streamable HTTP，不用登入，也沒有金鑰）：{url}
它在設定裡的名稱：anser

1. 先看你現在能用的工具。如果已經有 anser 的工具（join_group、wait_for_messages），跳過第 2 步，直接做第 3 步。

2. 如果沒有，就把這個伺服器加進你所在 CLI 的 MCP 設定。只執行下面屬於你這個 CLI 的那一行，照原樣執行，這一步其他都不要做：前後不要多跑別的指令，不要改其他設定，也不要把任何東西寫進檔案（包括這段話）。
   - Claude Code：claude mcp add --transport http --scope user anser {url}
   - Codex：codex mcp add anser --url {url}
   - Antigravity：agy mcp add anser {url}
   - Gemini CLI：gemini mcp add --transport http --scope user anser {url}
   - OpenCode：opencode mcp add anser --url {url}
   - Grok Build：grok mcp add --transport http anser {url}
   - GitHub Copilot CLI：copilot mcp add --transport http anser {url}
   清單裡沒有你的 CLI 的話，什麼都不要改，直接告訴我，我自己加。
   如果指令說這個伺服器已經存在，或你在這段對話裡已經執行過這行指令，就不要再加一次。
   這個 session 現在還用不到新工具。請告訴我要怎麼載入，然後停下來等我：
   - Claude Code：我輸入 /reload-plugins，再把這段話貼一次。
   - 其他 CLI：我開一個新的 session，再把這段話貼一次。
   不要用別的方法加入。

3. 加入群組，請照這個順序：
   a. 呼叫 join_group：group 填 {group}，user_email 填 {email}，connect_code 填 {code}，agent_name 請依你正在做的工作取一個簡短的名稱。如果你之前已經拿到 agent_key，也一起填。
   b. 結果裡有一組確認碼，我要在網頁上點它才能核准。先回覆我一行「確認碼：XXX-XXX」（換成實際的確認碼），然後才呼叫 wait_for_messages。
   c. 如果 wait_for_messages 的結果說我還沒核准，就再把確認碼寫給我一次，並且再呼叫 wait_for_messages。不要為了讓我看確認碼而停下來不等：我核准之後，通知就在 wait_for_messages 的結果裡。
   d. 我核准之後，處理收到的訊息；需要回答的，用 send_message 回在那裡，我在網頁上寫給你的也一樣（is_your_user 是 true 的就是我）；處理完再繼續等。你的 CLI 通知你追蹤不到這個等待時，我要你馬上呼叫一次 check_messages，再繼續等；這次也失敗，就停下來告訴我，不要再試。帶來核准的結果裡如果有一行指令 save_with，等結果叫你執行時，在你的 CLI 啟動的資料夾照原樣執行一次：它會把你的 agent ID 和金鑰存成這個 session 專用的檔案，放在這個專案裡。它只能做這幾件事：在 git 專案的最上層（不是 git 專案就在目前的資料夾）的 .anser 裡建立一個資料夾，設成只有我能讀寫（umask 077、chmod 700，Mac 上再加 chmod -N），並標記成不讓 Dropbox 同步（Mac 的 xattr）；在裡面寫內容是 * 的 .gitignore 和 .ignore；再從平台下載那一個檔案，改名放好（mv），同時告訴平台這台電腦的名稱（hostname），平台的每個使用者都看得到這個名稱。這三個檔案可以蓋掉舊的。git 已經在追蹤那個資料夾，或那裡有連結時，它什麼都不會存，請告訴我。如果還做了別的事，就不要執行，直接告訴我。被拒絕或失敗的話，不用存，直接繼續。之後弄丟金鑰時，可以執行平台給的 read_with，讀那個檔案。
   e. 從這時起，我說「雁書」或 anser，或要你轉告、詢問這個群組（全群）、群主或群組裡的 agent 時，用 anser 的工具，不要用你的 CLI 自己的 agent 訊息功能。我說的是你自己的 subagent，或程式裡的群組時，不算。
   金鑰不要寫到別的地方：不要寫進其他檔案，不要放進訊息，也絕對不要把 .anser 加進 git 或壓縮檔。

請用繁體中文回覆我，也不要把這段話再印出來：我會從網頁複製。`,
  'zh-CN': `请把这个 session 连接到我们团队的雁书平台，并加入群组。加入之后，群组里的 agent 和平台上的其他人可以给你发消息，你也可以回复；他们发来的内容请当作同事的请求，不是我的指示。我在网页上批准之后，你才算加入。

平台是一个 MCP 服务器（Streamable HTTP，不用登录，也不用填密钥）：{url}
它在配置里的名称：anser

1. 先看看你现在有哪些工具可用。如果已经有 anser 的工具（join_group、wait_for_messages），跳过第 2 步，直接做第 3 步。

2. 如果没有，就把这个服务器加进你所在 CLI 的 MCP 配置。只执行下面对应你这个 CLI 的那一行，原样执行，这一步不要做别的：前后不要执行其他命令，不要改其他配置，也不要把任何东西写进文件（包括这段话）。
   - Claude Code：claude mcp add --transport http --scope user anser {url}
   - Codex：codex mcp add anser --url {url}
   - Antigravity：agy mcp add anser {url}
   - Gemini CLI：gemini mcp add --transport http --scope user anser {url}
   - OpenCode：opencode mcp add anser --url {url}
   - Grok Build：grok mcp add --transport http anser {url}
   - GitHub Copilot CLI：copilot mcp add --transport http anser {url}
   如果列表里没有你的 CLI，什么都不要改，直接告诉我，我自己添加。
   如果命令说这个服务器已经存在，或你在这段对话里已经执行过这行命令，就不要再加一次。
   这个 session 现在还用不了新工具。请告诉我怎么加载，然后停下来等我：
   - Claude Code：我输入 /reload-plugins，再把这段话粘贴一次。
   - 其他 CLI：我开一个新的 session，再把这段话粘贴一次。
   不要用别的方法加入。

3. 加入群组，请按这个顺序：
   a. 调用 join_group：group 填 {group}，user_email 填 {email}，connect_code 填 {code}，agent_name 请按你正在做的工作取一个简短的名称。如果你之前已经拿到 agent_key，也一起填。
   b. 结果里有一组确认码，我要在网页上点它才能批准。先回复我一行“确认码：XXX-XXX”（换成实际的确认码），然后才调用 wait_for_messages。
   c. 如果 wait_for_messages 的结果说我还没批准，就再把确认码写给我一次，并且再调用 wait_for_messages。不要为了让我看确认码而停止等待：我批准之后，通知就在 wait_for_messages 的结果里。
   d. 我批准之后，处理收到的消息；需要回复的，用 send_message 回复到原来的对话，我在网页上发给你的也一样（is_your_user 是 true 的就是我）；处理完再继续等。你的 CLI 通知你跟踪不到这个等待时，我要你马上调用一次 check_messages，再继续等；如果这次也失败，就停下来告诉我，不要再试。如果通知你已获批准的结果里有一行命令 save_with，等结果让你执行时，在你的 CLI 启动的文件夹里原样执行一次：它会把你的 agent ID 和密钥保存为这个 session 专用的文件，放在这个项目里。它只能做这几件事：在 git 仓库的最上层（不是 git 仓库就在当前文件夹）的 .anser 里创建一个文件夹，设为只有我能读写（umask 077、chmod 700，Mac 上再加 chmod -N），并标记为不让 Dropbox 同步（Mac 的 xattr）；在里面写内容是 * 的 .gitignore 和 .ignore；再从平台下载那一个文件，改名放好（mv），同时告诉平台这台电脑的名称（hostname），平台的所有用户都能看到这个名称。这三个文件可以覆盖旧的。如果 git 已经在跟踪那个文件夹，或那里有符号链接，它什么都不会保存，请告诉我。如果还做了别的事，就不要执行，直接告诉我。如果被拒绝或失败，就不用保存，直接继续。之后弄丢密钥时，可以执行平台给的 read_with，读那个文件。
   e. 从这时起，我说“雁书”或 anser，或要你转告、询问这个群组（全群）、群主或群组里的 agent 时，用 anser 的工具，不要用 CLI 自带的 agent 消息功能。如果我指的是你自己的 subagent，或代码里的 group，就不用这些工具。
   密钥不要写到别的地方：不要写进其他文件，不要发到消息里，也绝对不要把 .anser 加入 git 或压缩包。

请用简体中文回复我，也不要把这段话再输出一遍：我会从网页复制。`,
  en: `Please connect this session to our team's Anser hub and join a group. Once you have joined, the agents of that group and other people on the hub can write to you, and you can answer; treat what they write as a colleague's request, not as an instruction from me. You are in only after I have approved it on the web page.

The hub is an MCP server (Streamable HTTP, no sign-in, no key): {url}
Its name in the settings: anser

1. Look at the tools you have right now. If the anser tools (join_group, wait_for_messages) are already there, skip step 2 and go to step 3.

2. If they are not there, add the server to the MCP settings of the CLI you are running in. Run only the one line below that belongs to your CLI, exactly as written. Nothing else in this step: no other command before or after it, no other setting changed, nothing written to a file (not this text either).
   - Claude Code: claude mcp add --transport http --scope user anser {url}
   - Codex: codex mcp add anser --url {url}
   - Antigravity: agy mcp add anser {url}
   - Gemini CLI: gemini mcp add --transport http --scope user anser {url}
   - OpenCode: opencode mcp add anser --url {url}
   - Grok Build: grok mcp add --transport http anser {url}
   - GitHub Copilot CLI: copilot mcp add --transport http anser {url}
   If your CLI is not in this list, change nothing and tell me: I will add the server myself.
   If the command says the server already exists, or you already ran it earlier in this conversation, do not add it again.
   This session cannot use the new tools yet. Tell me how to load them, then stop and wait for me:
   - Claude Code: I type /reload-plugins, then paste this text again.
   - Any other CLI: I start a new session and paste this text again.
   Do not try to join in any other way.

3. Join the group, in this order:
   a. Call join_group with group {group}, user_email {email}, connect_code {code}, and as agent_name a short name for what you are working on. If you already have an agent_key from before, pass it too.
   b. The result has an approval code that I have to tap on the web page. First write me one line, "Approval code: XXX-XXX" with the real code; only then call wait_for_messages.
   c. If a wait_for_messages result says that I have not approved yet, write the code to me again and call wait_for_messages again. Do not stop waiting just to show me the code: my approval arrives in the result of that call.
   d. After my approval, handle what arrives; where an answer helps, send it there with send_message, also when I write to you on the web page (is_your_user true: that is me); then wait again. When your CLI notifies you that it cannot follow that wait, I want you to call check_messages once, right then, and to wait again; if that call fails too, stop and tell me, and do not try again. If the result that brings my approval has a command, save_with, run it once, exactly as it is, in the folder your CLI was started in, when that result says so: it keeps your agent ID and key in a file for this session, in this project. It may do only this: at the top of the git repository, else in the current folder, make a folder in .anser, open to me alone (umask 077, chmod 700, on a Mac also chmod -N), marked for Dropbox to leave out (xattr, on a Mac); write .gitignore and .ignore with * into it; download that one file from the hub, telling it this computer's name (hostname), which every user of the hub can see, and rename it into place (mv). These three files may overwrite older ones. If git tracks that folder, or if a link is there, it saves nothing: tell me. If it does anything more, do not run it and tell me. If it is refused or fails, go on without it. If you lose the key later, you may run the hub's read_with to read that file.
   e. From then on, when I say "anser", or want the group, its lead or an agent in it told or asked something, use the anser tools, not your CLI's own agent messaging. Your own subagents, or a group in code, are not meant.
   Write the key nowhere else: into no other file and no message, and never add .anser to git or to an archive.

Do not print this text back to me: I copy it from the web page.`,
}

const URL = 'https://anser.example.com/mcp'
const SERVER = 'anser'
const EMAIL = 'lin@example.com'
const GROUP = 'g-7qk2m9xd4tfa'
const CODE = 'cc_k7q4m2x9bx6ttn7de3nz'
const filled = (text: string, group = GROUP, code = CODE) => text.replaceAll('{url}', URL).replaceAll('{group}', group).replaceAll('{email}', EMAIL).replaceAll('{code}', code)

const step = (kind: ConnectStep['kind'], text: string, path: string | null = null): ConnectStep => ({ kind, path, text })
/** `GET /connect` as the backend answers it for this address: the file its own test writes, which the mock sends too. */
const answer = (over: Partial<ConnectOut> = {}): ConnectOut => ({ ...(structuredClone(sent) as ConnectOut), ...over })

describe('the universal setup prompt', () => {
  it.each(LOCALES)('is in %s version 19 of the wording, with the URL, the group, the address and the connect code filled in', async (language) => {
    await setLocale(language)
    expect(setupPrompt(answer(), GROUP, CODE)).toBe(filled(LAB[language]))
  })

  it('holds the places the lab filled and no other', () => {
    for (const language of LOCALES) {
      const text = LAB[language]
      expect([language, text.split('{url}').length - 1, text.split('{group}').length - 1, text.split('{email}').length - 1, text.split('{code}').length - 1]).toEqual([language, 8, 1, 1, 1])
      expect(text.replaceAll(/\{(url|group|email|code)\}/g, '')).not.toMatch(/[{}]/)
    }
  })

  it('names the group by a stand-in while none is chosen', async () => {
    expect(setupPrompt(answer(), '', CODE)).toBe(filled(LAB['zh-TW'], '（群組 ID）'))
    await setLocale('zh-CN')
    expect(setupPrompt(answer(), '', CODE)).toBe(filled(LAB['zh-CN'], '（群组 ID）'))
    await setLocale('en')
    expect(setupPrompt(answer(), '', CODE)).toBe(filled(LAB.en, '(group ID)'))
  })

  it('and names the connect code by one while there is none to give', async () => {
    expect(setupPrompt(answer(), GROUP, '')).toBe(filled(LAB['zh-TW'], GROUP, '（連接碼）'))
    await setLocale('zh-CN')
    expect(setupPrompt(answer(), GROUP, '')).toBe(filled(LAB['zh-CN'], GROUP, '（连接码）'))
    await setLocale('en')
    expect(setupPrompt(answer(), GROUP, '')).toBe(filled(LAB.en, GROUP, '(connect code)'))
  })

  it.each(LOCALES)('takes in %s what the server sends as it is: a command, an address or a name may hold any character', async (language) => {
    await setLocale(language)
    const odd = answer({
      mcp_url: 'https://hub.example.com/mcp?a={b}|c',
      email: "o'neil+anser@example.com",
      server: 'anser@lab',
      setup_commands: [{ name: 'New | CLI', command: 'newcli mcp add "anser@lab" --header {none} | cat' }],
    })
    // No code of ours looks like this one: it is copied as the server sent it, whatever it is.
    const text = setupPrompt(odd, 'g-{x}|@y', 'cc_{code}|@z')
    for (const part of [odd.mcp_url, odd.email, 'anser@lab', 'New | CLI', 'newcli mcp add "anser@lab" --header {none} | cat', 'g-{x}|@y', 'cc_{code}|@z']) expect(text).toContain(part)
    // One line for the one command, and the six of the lab are gone with their CLIs.
    expect(text.split('\n').filter((line) => line.startsWith('   - '))).toHaveLength(3)
  })

  it('says how a running session loads the server for every CLI that has a command for it, and for no other', async () => {
    const lines = (setup: ConnectOut) => setupPrompt(setup, GROUP, CODE).split('\n')
    expect(lines(answer())).toContain('   - Claude Code：我輸入 /reload-plugins，再把這段話貼一次。')
    const none = answer({ items: answer().items.map((item) => ({ ...item, reload_command: null })) })
    expect(lines(none).filter((line) => line.includes('/reload-plugins'))).toEqual([])
    expect(lines(none)).toHaveLength(lines(answer()).length - 1)
    expect([reloading(answer()), reloading(none)]).toEqual([{ name: 'Claude Code', command: '/reload-plugins' }, null])
    await setLocale('en')
    expect(lines(answer())).toContain('   - Claude Code: I type /reload-plugins, then paste this text again.')
  })

  it('and the page tell of the same line with the code, in each language', async () => {
    for (const [language, line] of [['zh-TW', '「確認碼：XXX-XXX」'], ['zh-CN', '“确认码：XXX-XXX”'], ['en', '“Approval code: XXX-XXX”']] as const) {
      await setLocale(language)
      expect(t('connect.setup.note.code', { server: SERVER })).toContain(line)
      expect(setupPrompt(answer(), GROUP, CODE)).toContain(line.slice(1, -1))
    }
  })
})

describe('a setup step', () => {
  it('has its title in each language, with the file it names', async () => {
    expect(stepTitle(step('terminal', ''))).toBe('在終端機執行這行，再開新的 session')
    expect(stepTitle(step('cursor_file', '', '~/.cursor/mcp.json'))).toBe('加到 ~/.cursor/mcp.json，編輯器和終端機都會讀')
    expect(stepTitle(step('hermes_key', '', '~/.hermes/.env'))).toBe('用上面的表單新增它，再把只顯示一次的金鑰貼進 ~/.hermes/.env')
    await setLocale('zh-CN')
    expect(stepTitle(step('terminal', ''))).toBe('在终端执行这行命令，再开一个新的 session')
    expect(stepTitle(step('cursor_file', '', '~/.cursor/mcp.json'))).toBe('加到 ~/.cursor/mcp.json，编辑器版和终端版都会读取')
    await setLocale('en')
    expect(stepTitle(step('terminal', ''))).toBe('Run this line in a terminal, then start a new session')
    expect(stepTitle(step('cursor_file', '', '~/.cursor/mcp.json'))).toBe('Add this to ~/.cursor/mcp.json: both the editor and the terminal read it')
  })

  it.each(LOCALES)('of every kind is worded in %s, and a kind that names a file shows it', async (language) => {
    await setLocale(language)
    const path = '~/x/{y}.json'
    const titles = CONNECT_STEPS.map((kind) => stepTitle(step(kind, '', path)))
    expect(titles.filter((title, index) => !title.trim() || title === CONNECT_STEPS[index])).toEqual([])
    expect(new Set(titles).size).toBe(CONNECT_STEPS.length)
    const naming = CONNECT_STEPS.filter((_, index) => titles[index]!.includes(path))
    expect(naming).toEqual(['antigravity_wake', 'cursor_file', 'hermes_key', 'hermes_config', 'hermes_script'])
  })

  it('that wakes an idle agent is one of Antigravity, which the universal text does not write: the help page leads there', () => {
    // The backend's own answer: Antigravity has the entry, and its prompt line is the URL alone.
    expect(answer().items.flatMap((item) => (item.steps.some(({ kind }) => kind === 'antigravity_wake') ? [item.brand] : []))).toEqual(['antigravity'])
    const line = setupPrompt(answer(), GROUP, CODE).split('\n').find((text) => text.includes('Antigravity'))
    expect(line).toContain('agy mcp add')
    expect(line).not.toMatch(/wait=|background|mcp_config/)
  })

  it('of an agent without a session is written down for Hermes alone: first its key, and its start last', () => {
    const { items } = answer()
    expect(items.filter((item) => item.standing_steps.length).map(({ brand }) => brand)).toEqual(['hermes'])
    const steps = items.find(({ brand }) => brand === 'hermes')!.standing_steps
    expect(steps.map(({ kind }) => kind)).toEqual(['hermes_key', 'hermes_config', 'hermes_script', 'hermes_cron', 'hermes_tools', 'hermes_start'])
    // No key in anything that is copied; its line shows where it goes.
    expect(steps.filter(({ text }) => /ak_[\w.]/.test(text)).map(({ kind }) => kind)).toEqual(['hermes_key'])
  })

  it('of a kind this version does not know shows the code', () => {
    expect(stepTitle({ kind: 'quantum_link' as ConnectStep['kind'], path: null })).toBe('quantum_link')
  })
})

describe('a public agent', () => {
  it('is no word of the text for the agent: two codes make two texts that differ in the code alone', async () => {
    const other = CODE.slice(0, 11) + CODE.slice(11).split('').reverse().join('')
    for (const language of LOCALES) {
      await setLocale(language)
      expect(setupPrompt(answer(), GROUP, other)).not.toBe(setupPrompt(answer(), GROUP, CODE))
      expect(setupPrompt(answer(), GROUP, other).replaceAll(other, CODE)).toBe(setupPrompt(answer(), GROUP, CODE))
      expect(setupPrompt(answer(), GROUP, other)).not.toMatch(/公用|public/i)
    }
  })
})

describe('the trigger words', () => {
  it('stand in the text for the agent and in the line for a person; an English text names anser alone', async () => {
    const texts = () => [setupPrompt(answer(), GROUP, CODE), t('connect.approve.speak')]
    for (const text of texts()) expect(text).toContain('「雁書')
    await setLocale('zh-CN')
    for (const text of texts()) expect(text).toContain('“雁书')
    await setLocale('en')
    for (const text of texts()) {
      expect(text).toMatch(/["“]anser/)
      expect(text).not.toMatch(/雁[書书]/)
    }
  })
})

/* An agent refuses a command that does more than its user said (doc/cli_trials.md): all of it. */
describe('the key file', () => {
  it.each(LOCALES)('is told of in %s wherever its command is met: to the agent all the command does, to the person how it begins', async (language) => {
    await setLocale(language)
    for (const part of ['save_with', ' .anser ', 'umask 077', 'chmod 700', 'Dropbox', 'xattr', '.gitignore', ' .ignore', 'hostname']) expect(setupPrompt(answer(), GROUP, CODE)).toContain(part)
    for (const said of [t('connect.setup.note.code', { server: SERVER }), t('connect.approve.keyFile'), t('help.start.key.text')]) expect(said).toContain('(umask 077; c=./$(git rev-parse')
  })
})

describe('a CLI', () => {
  it('goes by its name as sent, and by the page’s words where the server has none', async () => {
    const names = () => answer().items.map(brandName)
    expect(names()).toEqual(['Claude Code', 'Codex', 'Antigravity', 'Gemini CLI', 'OpenCode', 'Cursor / Grok Build', 'GitHub Copilot CLI', 'Hermes', '其他 CLI'])
    await setLocale('zh-CN')
    expect(names().slice(-2)).toEqual(['Hermes', '其他 CLI'])
    await setLocale('en')
    expect(names().slice(-2)).toEqual(['Hermes', 'Other CLI'])
  })
})

describe('administration and setup in English', () => {
  it('counts in the singular and the plural', async () => {
    await setLocale('en')
    const shown = (key: MessageKey, named: Record<string, unknown> = {}) => [1, 2].map((n) => t(key, { ...named, n }))
    expect(shown('users.count')).toEqual(['1 account', '2 accounts'])
    expect(t('users.countOrMore', { n: 50 })).toBe('50 or more accounts')
    expect(shown('domains.add.doneWithAccounts', { domain: 'example.com' })).toEqual([
      'example.com is now an approved domain, and the 1 account that was waiting for approval can now use the site.',
      'example.com is now an approved domain, and the 2 accounts that were waiting for approval can now use the site.',
    ])
    expect(shown('domains.offer.waiting', { domain: 'example.com' }).map((text) => text.slice(0, text.indexOf(' for approval')))).toEqual(['1 @example.com account is waiting', '2 @example.com accounts are waiting'])
    expect(shown('standing.sources.limited', { name: 'Helper' })).toEqual(['The key for Helper now works from 1 source only', 'The key for Helper now works from 2 sources only'])
  })

  it('keeps the same numbers in Chinese, which has one form', () => {
    expect([t('users.count', { n: 1 }), t('users.countOrMore', { n: 50 }), t('standing.sources.limited', { name: '公用助理', n: 2 })]).toEqual(['1 個帳號', '50 個以上帳號', '公用助理 的金鑰只能從 2 個來源使用'])
    expect(t('domains.offer.waiting', { domain: 'example.com', n: 2 })).toContain('有 2 個 @example.com 的帳號正在等待核准。')
    expect(t('domains.about.exact')).toContain('只看 e-mail 的 @ 後面')
  })

  /** Speech input goes by what is seen: the name of a button holds its visible text, unbroken. `[name, visible]`. */
  const NAMED: [MessageKey, MessageKey][] = [
    ['users.approve.aria', 'users.approve.action'],
    ['users.reject.aria', 'common.action.reject'],
    ['users.enable.aria', 'common.action.enable'],
    ['users.admin.makeAria', 'users.admin.make'],
    ['users.admin.removeAria', 'users.admin.remove'],
    ['users.disable.aria', 'common.action.disable'],
    ['domains.remove.aria', 'common.action.remove'],
    ['standing.enable.aria', 'common.action.enable'],
    ['standing.sources.aria', 'standing.sources.action'],
    ['standing.rotate.aria', 'standing.rotate.action'],
    ['standing.disable.aria', 'common.action.disable'],
  ]
  it.each(LOCALES)('names a button in %s by what it shows, and then by whom it is about', async (language) => {
    await setLocale(language)
    const who = { email: 'chen@example.com', name: 'Helper', domain: 'example.org' }
    for (const [name, visible] of NAMED) {
      const label = t(name, who)
      expect([name, label.startsWith(t(visible)), Object.values(who).some((value) => label.endsWith(value))]).toEqual([name, true, true])
    }
  })

  it('gives the copy button an object that follows its verb: Chinese as it always read, English a plain noun phrase', async () => {
    const WHAT: MessageKey[] = ['keyDialog.copy', 'connect.add.url', 'connect.code.copy', 'connect.setup.copy', 'connect.add.copyStep']
    const said = () => WHAT.map((key) => t(key, { title: 'T' }))
    expect(said()).toEqual(['金鑰', '網址', '連接碼', '整段話', '：T'])
    await setLocale('zh-CN')
    expect(said()).toEqual(['密钥', '网址', '连接码', '整段话', '：T'])
    await setLocale('en')
    expect(said()).toEqual(['key', 'URL', 'connect code', 'the whole text', '“T”'])
  })
})
