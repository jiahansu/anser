/** Administration and setup in English: connecting an agent with the universal prompt or by hand, public and
    always-on agents and their keys, accounts, approved domains, the profile. The wording is quoted: this is where the English is read. */
import type { Page } from '@playwright/test'
import type { ConnectCodeOut } from '../../../src/api/types.ts'
import { announced, API, choose, chooseLanguage, dialog, expect, main, more, opened, stopClock, test } from '../app.ts'

const URL = 'https://anser.example.com/mcp'
const copied = (page: Page) => page.evaluate(() => navigator.clipboard.readText())
/** The newest connect code of this browser's user, as the page gets it. */
const codeOf = async (page: Page) => ((await (await page.request.get('/api/connect/code')).json()) as ConnectCodeOut).connect_code
/** What opens a folded part of the connect page. */
const fold = (page: Page, label: 'Show the whole text' | 'Set it up by hand') => main(page).locator('summary').filter({ hasText: label })
/** A copy button names what it copies after its verb, whatever the verb's own state. */
const copyOf = (page: Page, what: string) => main(page).getByRole('button', { name: new RegExp(`${what.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) })

test.describe('connecting an agent', () => {
  test.beforeEach(({ context }) => context.grantPermissions(['clipboard-read', 'clipboard-write']))

  test('the universal prompt is folded, shown whole on request, and copied only once a group is chosen', async ({ page }) => {
    await page.goto('/me/connect')
    const card = main(page).getByRole('region', { name: 'The quickest way: let the agent set itself up' })
    await expect(card).toContainText('Open this page on the computer where your agent runs. Choose a group, copy the text and paste it to your agent: whatever CLI it runs in, it sets itself up and joins.')
    await expect(card).toContainText('The text holds no key, but it carries your connect code, so paste it only to your own agents.')
    const code = await codeOf(page)
    const text = card.locator('pre')
    await expect(text).toBeHidden()
    await fold(page, 'Show the whole text').click()
    await expect(text).toBeVisible()
    for (const said of [
      "Please connect this session to our team's Anser hub and join a group.",
      `The hub is an MCP server (Streamable HTTP, no sign-in, no key): ${URL}`,
      'Its name in the settings: anser',
      `- Codex: codex mcp add anser --url ${URL}`,
      `- GitHub Copilot CLI: copilot mcp add --transport http anser ${URL}`,
      '- Claude Code: I type /reload-plugins, then paste this text again.',
      '- Any other CLI: I start a new session and paste this text again.',
      `a. Call join_group with group (group ID), user_email lin@example.com, connect_code ${code}, and as agent_name a short name for what you are working on. If you already have an agent_key from before, pass it too.`,
      'First write me one line, "Approval code: XXX-XXX" with the real code; only then call wait_for_messages.',
      'd. After my approval, handle what arrives; where an answer helps, send it there with send_message, also when I write to you on the web page (is_your_user true: that is me); then wait again. When your CLI notifies you that it cannot follow that wait, I want you to call check_messages once, right then, and to wait again; if that call fails too, stop and tell me, and do not try again. If the result that brings my approval has a command, save_with, run it once, exactly as it is, in the folder your CLI was started in, when that result says so',
      'e. From then on, when I say "anser", or want the group, its lead or an agent in it told or asked something, use the anser tools',
    ])
      await expect(text).toContainText(said)
    // One line per CLI that has a command, and the two ways to load the server.
    expect(((await text.textContent()) ?? '').split('\n').filter((line) => line.startsWith('   - '))).toHaveLength(9)

    // Without a group an agent would have to ask for it: the text is there to read, not to copy.
    const copy = copyOf(page, 'the whole text')
    await expect(copy).toBeDisabled()
    await expect(card).toContainText('Choose the group to join first, then you can copy.')
    await card.getByLabel('Group to join').selectOption({ label: 'API v2 遷移' })
    await expect(card).not.toContainText('Choose the group to join first')
    await expect(text).toContainText(`a. Call join_group with group ${API}, user_email lin@example.com, connect_code ${code},`)
    await copy.click()
    const pasted = await copied(page)
    expect(pasted).toBe(await text.textContent())
    expect(pasted).not.toContain('(group ID)')
    expect(pasted.startsWith('Please connect this session')).toBe(true)
    expect(pasted.endsWith('Do not print this text back to me: I copy it from the web page.')).toBe(true)

    // What the person is told: the reload line of Claude Code counts plugins only.
    const notes = card.getByRole('listitem')
    await expect(notes).toHaveCount(4)
    await expect(notes.first()).toHaveText('Your agent asks you to allow one command (it adds this MCP server to the CLI settings): allow it.')
    await expect(notes.nth(1)).toHaveText(
      'Claude Code: when it asks you to reload, type /reload-plugins in the same session and paste the same text again. The line it prints counts plugins only (it says “0 plugin MCP servers”): that is normal, the tools are loaded.',
    )
    await expect(notes.nth(3)).toHaveText('After the second paste the agent asks you to allow the anser tools, then shows a line “Approval code: XXX-XXX”. Tap the same code in the to-do list. After that your CLI may ask once more, for a line that begins with “(umask 077; c=./$(git rev-parse”: the agent saves its key in your project. Allow it this once: in Claude Code choose “Yes”, not “Yes, and switch to auto mode”, which would change the whole session. If another CLI offers “always” or “don’t ask again”, do not choose that.')
    await card.getByRole('link', { name: 'When something does not work' }).click()
    await expect(page).toHaveURL('/help#trouble')
    // The text adds the server by its URL alone: what Antigravity needs beyond that to be woken stands under its steps.
    const idle = main(page).getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Antigravity gets no messages once it is idle' }) })
    await expect(idle).toContainText('Set up with that text, Antigravity gets messages only while it keeps waiting, and reads what you type in its terminal only when a round of waiting ends, after up to two and a half minutes. To let a message wake an idle agent too, replace its entry in the settings as the steps for Antigravity under “Connect an agent” show.')
    await idle.getByRole('link', { name: 'Open “Connect an agent”' }).click()
    await expect(page).toHaveURL('/me/connect?brand=antigravity')
    await expect(main(page).getByRole('radio', { name: 'Antigravity' })).toBeChecked()
    await expect(main(page).getByRole('heading', { name: '1. Add this MCP server to your CLI' })).toBeInViewport()
    await expect(main(page).getByRole('group', { name: 'Antigravity' })).toContainText('To let a message wake an idle agent too: replace this entry in ~/.gemini/config/mcp_config.json with the following')
  })

  test('by hand: the steps of each CLI, then the one text of the page, and how approving works', async ({ page }) => {
    await page.goto('/me/connect')
    await expect(fold(page, 'Set it up by hand')).toContainText('The steps for each CLI, what happens after you approve, and your connect code')
    await fold(page, 'Set it up by hand').click()
    await expect(main(page).getByRole('heading', { name: '1. Add this MCP server to your CLI' })).toBeVisible()
    await expect(main(page).getByRole('group', { name: 'Which CLI do you use?' }).getByRole('radio')).toHaveCount(9)
    await expect(main(page).getByRole('group', { name: 'Claude Code' })).toContainText('Run this line in a terminal, then start a new session')

    await main(page).getByText('Cursor / Grok Build', { exact: true }).click()
    const cursor = main(page).getByRole('group', { name: 'Cursor / Grok Build' })
    await expect(cursor).toContainText('Add this to ~/.cursor/mcp.json: both the editor and the terminal read it')
    await expect(cursor).toContainText('If you only use Grok Build, the terminal version, you can run this line instead')

    // The server has no name for it: the page's own words.
    await main(page).getByText('Other CLI', { exact: true }).click()
    await expect(main(page).getByRole('group', { name: 'Other CLI' })).toContainText('Add a Streamable HTTP MCP server, with no sign-in')
    await copyOf(page, '“Add a Streamable HTTP MCP server, with no sign-in”').click()
    expect(await copied(page)).toBe(URL)
    await copyOf(page, 'URL').click()
    expect(await copied(page)).toBe(URL)

    // One text for an agent on the page: the last step is that text, not a second one.
    await expect(main(page).getByRole('heading', { name: '2. Paste the text at the top of this page to it' })).toBeVisible()
    await expect(main(page).locator('pre').filter({ hasText: 'join_group' })).toHaveCount(1)

    const approve = main(page).getByRole('region', { name: '3. Approve it' })
    await expect(approve).toContainText('The agent shows an approval code on its screen. The to-do list shows three: tap the one that matches and the agent is approved.')
    await expect(approve).toContainText('Tapping one of the other two rejects the request at once: ask the agent to request again.')
    await expect(approve.locator('p').nth(-2)).toHaveText(
      'Once approved, the agent saves its ID and key in the folder .anser of your project, one file per session. Git ignores that folder, and on a Mac it is marked for Dropbox to leave out. If your project is in another synced or shared folder, or you copy, zip or publish the whole of it (a package, a container image), the key goes along: leave .anser out. The same command tells the hub this computer’s name, which the agents in the group and everyone who can see this agent can see. After its context was compacted it finds its key there. Whoever has such a file can speak as that agent: give it to nobody, and on a computer account that several people share, refuse the command that saves it, which begins with “(umask 077; c=./$(git rev-parse”. You can delete the folder at any time; an agent that then loses its key asks you for your connect code and has to be approved once more. To clear the conversation closes the agent; to let the new one in, connect it again.',
    )
    await expect(approve.locator('p').last()).toHaveText(
      'Once it is approved, start with “anser” when you want it to pass something on here, for example “anser, tell the group not to deploy today” or “anser, tell the lead that the tests passed”. Naming an agent of the group works too.',
    )
    await main(page).getByRole('link', { name: 'Go to To-do' }).click()
    await expect(page).toHaveURL('/todo')
  })

  test('the connect code by itself: until when it works, copied, replaced, and what is said when there is none', async ({ page, mock }) => {
    await page.goto('/me/connect?show=code')
    const row = main(page).getByRole('region', { name: 'Connect code', exact: true })
    const first = await codeOf(page)
    await expect(row.locator('strong')).toHaveText(first)
    await expect(row).toContainText(/Works until \d\d:\d\d/)
    await row.getByRole('button', { name: 'Copy connect code' }).click()
    expect(await copied(page)).toBe(first)
    const effect = 'Has someone else seen the text? Once you replace the connect code, the earlier one stops working at once, and requests still waiting from new agents, or from an agent that lost its key, are rejected. The keys of agents you approved before are not affected.'
    await row.getByRole('button', { name: 'Replace connect code' }).click()
    await opened(page, 'Replace connect code?')
    await expect(dialog(page)).toContainText(effect)
    await dialog(page).getByRole('button', { name: 'Replace connect code' }).click()
    await expect(announced(page)).toHaveText('Connect code replaced. Text you copied earlier no longer works: copy it again. Requests made with the earlier code and still waiting for your approval were rejected too: have your own agents ask again with the new one.')
    await expect(row.locator('strong')).toHaveText(await codeOf(page))
    await expect(main(page)).not.toContainText(first)

    await mock.set({ codeDown: true })
    await stopClock(page)
    await page.reload()
    await main(page).getByLabel('Group to join').selectOption({ label: 'API v2 遷移' })
    const card = main(page).getByRole('region', { name: 'The quickest way: let the agent set itself up' })
    await expect(card).toContainText('Could not get your connect code, so nothing can be copied yet. The service is temporarily unavailable. Try again later.')
    await expect(card.locator('pre')).toContainText('connect_code (connect code), and')
    await expect(copyOf(page, 'the whole text')).toBeDisabled()
    await mock.set({ codeDown: false })
    await card.getByRole('button', { name: 'Try again' }).click()
    await expect(copyOf(page, 'the whole text')).toBeEnabled()
    await page.clock.resume()
    await page.goto('/log?action=connect_code_replaced')
    await expect(main(page).getByRole('listitem')).toHaveText([/lin replaced their connect code/])
  })

  test('one box makes a new agent public, and says what that means; the text for the agent does not', async ({ page }) => {
    await page.goto('/me/connect')
    await main(page).getByLabel('Group to join').selectOption({ label: 'API v2 遷移' })
    const box = main(page).getByRole('checkbox', { name: 'Make it a public agent' })
    await expect(box).not.toBeChecked()
    await expect(box).toHaveAccessibleDescription('Anyone can use it, without approval. It works on your computer with your CLI account, and may repeat what you told it: best open a new session.')
    const own = await codeOf(page)
    await box.check()
    await copyOf(page, 'the whole text').click()
    const text = await copied(page)
    expect(text).toContain('connect_code cc_')
    expect(text).not.toContain(own)
    expect(text).not.toMatch(/public/i)
    await fold(page, 'Set it up by hand').click()
    await expect(main(page).getByRole('heading', { name: 'Connect code for a public agent' })).toBeVisible()
  })

  test('an agent is made public and private again in its details', async ({ page, mock }) => {
    await page.goto(`/agents/${(await mock.agent('claude-後端')).id}/info`)
    const pane = page.getByRole('complementary', { name: 'Agent details' })
    const row = pane.locator('.facts > div').filter({ hasText: 'Public agent' })
    await expect(row).toContainText('No')
    await pane.getByRole('button', { name: 'Make public' }).click()
    await opened(page, 'Make claude-後端 public?')
    await expect(dialog(page)).toContainText('Everybody can write to it in private and add it to a group, without approval.')
    await expect(dialog(page)).toContainText('It works on your computer and with your CLI account, and may tell others what you told it and what it read in groups: best use a new session.')
    await dialog(page).getByRole('button', { name: 'Make public' }).click()
    await expect(announced(page)).toHaveText('claude-後端 is a public agent now')
    await expect(row).toContainText('Yes, everybody can use it')
    await expect(dialog(page)).toHaveCount(0)
    await pane.getByRole('button', { name: 'Make private' }).click()
    await opened(page, 'Make claude-後端 private?')
    await expect(dialog(page)).toContainText('It leaves the groups that others brought it into at once, and nobody but its user can write to it in private any more. What they wrote and it has not seen yet, it will not get.')
    await expect(dialog(page).getByRole('button')).toHaveText(['Keep public', 'Make private'])
    await dialog(page).getByRole('button', { name: 'Make private' }).click()
    await expect(announced(page)).toHaveText('claude-後端 is no longer a public agent')
  })

  test('Hermes: an own agent like every CLI, and for admins the way to the steps that run it without a session', async ({ page }) => {
    await page.goto('/me/connect?brand=hermes')
    const own = main(page).getByRole('group', { name: 'Hermes', exact: true })
    await expect(own).toContainText('Run this line in a terminal. When it asks whether the server needs authentication, answer no; when it asks about the tools, enable all of them. Then start a new chat')
    await expect(own).toContainText('Joined this way, Hermes gets messages only while this chat is open. To have it answer without an open chat, an admin sets it up as an always-on agent.')
    await own.getByRole('link', { name: 'Always-on agents' }).click()
    await expect(page).toHaveURL('/me/standing')
    const steps = main(page).locator('details').filter({ has: page.locator('summary', { hasText: 'Setup steps for Hermes' }) })
    await steps.locator('summary').click()
    for (const said of [
      'We have followed these steps with Hermes 1.1.1. When you are done, ask it something first, and let others use it once it answers.',
      'Add it with the form above, then paste its key, which is shown only once, into ~/.hermes/.env',
      'approve it only if the tools are exactly file, no_mcp, anser',
      'When every step above and this guard are in place, start the schedule in a terminal',
      'Add this to ~/.hermes/config.yaml, then restart Hermes',
      'Hermes in Docker: ~/.hermes is its folder on the host, so the files go to the same place, and so does the key: the script that looks for messages does not find it in the env_file of Compose. In the terminal commands, write docker exec -it CONTAINER hermes instead of hermes, with the name of the container for CONTAINER.',
      'add a guard before you start it: a hook that runs before every tool call and lets this job use only the anser tools and, to read files, read_file and search_files, and these two only inside the folders you name',
      'Who may ask it for what is decided by the permission rules of Hermes itself.',
      'Once it has answered, limit its key to its IP address with “Limit sources” in its menu: if the key ever leaks, it is of no use anywhere else.',
    ])
      await expect(steps).toContainText(said)
    const form = page.getByRole('form', { name: 'Add an always-on agent' })
    await form.getByLabel('Name', { exact: true }).fill('Report helper')
    await form.getByLabel('Kind').selectOption({ label: 'Hermes' })
    await form.getByRole('checkbox', { name: 'Make it a public agent' }).check()
    await form.getByRole('button', { name: 'Add and show key' }).click()
    await opened(page, 'Key for Report helper')
    await expect(dialog(page)).toContainText('Copy it now and paste it into ~/.hermes/.env.')
    await expect(dialog(page)).toContainText('Do not paste it into a chat or send it to anyone: whoever has the key can speak as this agent.')
    await dialog(page).getByRole('button', { name: 'I have saved it' }).click()
    await expect(dialog(page)).toHaveCount(0)
    await expect(main(page).getByRole('listitem').filter({ hasText: 'Report helper' })).toBeVisible()
  })
})

test('always-on agents: one is added and shows its key once, its key is tied to addresses and replaced, it is disabled and enabled', async ({ page }) => {
  await page.goto('/me/standing')
  await expect(main(page)).toContainText('No open session: they start when a message waits')
  const form = page.getByRole('form', { name: 'Add an always-on agent' })
  await form.getByRole('button', { name: 'Add and show key' }).click()
  await expect(form.getByRole('alert')).toHaveText('Enter a name.')
  await form.getByLabel('Name', { exact: true }).fill('Report helper')
  await form.getByRole('button', { name: 'Add and show key' }).click()
  await expect(form.getByRole('alert')).toHaveText('Choose which CLI it uses.')
  await form.getByRole('combobox').selectOption({ label: 'Claude Code' })
  await form.getByRole('button', { name: 'Add and show key' }).click()
  await opened(page, 'Key for Report helper')
  await expect(dialog(page)).toContainText('Shown only this once. Once you close this dialog, nobody can see the key again: it can only be replaced with a new one.')
  await expect(dialog(page)).toContainText('Copy it now and put it where the agent keeps its key.')
  await dialog(page).getByRole('button', { name: 'I have saved it' }).click()
  await expect(dialog(page)).toHaveCount(0)

  const row = main(page).getByRole('listitem').filter({ hasText: 'Report helper' })
  await expect(row).toContainText('No group that you can see')
  await expect(row).toContainText('No call yet. The key works from anywhere')

  await choose(page, 'Report helper', 'Limit sources: Report helper')
  await opened(page, 'Limit the sources of the key for Report helper')
  await expect(dialog(page)).toContainText('Once set, every call with this key from another address is refused.')
  await dialog(page).getByLabel('Allowed IP addresses or networks, one per line. Empty: no limit').fill('203.0.113.7')
  await dialog(page).getByRole('button', { name: 'Save' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(announced(page)).toHaveText('The key for Report helper now works from 1 source only')
  await expect(row).toContainText('The key works only from these sources: 203.0.113.7')

  await choose(page, 'Report helper', 'Replace key: Report helper')
  await opened(page, 'Replace the key for Report helper?')
  await expect(dialog(page)).toContainText('The old key stops working at once. Until the agent has the new key, it receives no messages.')
  await dialog(page).getByRole('button', { name: 'Replace key' }).click()
  await expect(dialog(page).getByRole('heading', { name: 'Key for Report helper', exact: true })).toBeVisible()
  await dialog(page).getByRole('button', { name: 'I have saved it' }).click()
  await expect(dialog(page)).toHaveCount(0)

  await choose(page, 'Report helper', 'Disable Report helper')
  await opened(page, 'Disable Report helper?')
  await expect(dialog(page)).toContainText('It leaves every group and its key stops working. After you enable it again, it has to be added to its groups again.')
  await dialog(page).getByRole('button', { name: 'Disable', exact: true }).click()
  await expect(announced(page)).toHaveText('Disabled Report helper')
  await expect(row.locator('.tag')).toHaveText('Disabled')
  await row.getByRole('button', { name: 'Enable Report helper' }).click()
  await expect(announced(page)).toHaveText('Enabled Report helper')
  await expect(more(page, 'Report helper')).toBeVisible()
})

test('accounts: approving, admin rights, disabling and a pre-approved address', async ({ page }) => {
  await page.goto('/me/users')
  await expect(main(page).getByText(/^\d+ accounts$/)).toBeVisible()
  const row = (email: string) => main(page).getByRole('listitem').filter({ hasText: email })
  await expect(row('wang@example.com')).toContainText('Waiting for approval')
  await expect(row('wang@example.com')).toContainText(/Last sign-in \S/)
  await expect(row('intern@example.com').locator('.tag')).toHaveText('Rejected')
  await expect(row('lin@example.com')).toContainText('lin (you)')
  await expect(row('lin@example.com')).toContainText(/Last sign-in \S/)

  await page.getByRole('button', { name: 'Approve wang@example.com' }).click()
  await expect(announced(page)).toHaveText('Approved wang@example.com')
  await expect(row('wang@example.com').locator('.tag')).toHaveText('Active')

  await choose(page, 'chen@example.com', 'Make admin: chen@example.com')
  await expect(announced(page)).toHaveText('chen@example.com is now an admin')
  await expect(row('chen@example.com').locator('.tag')).toHaveText(['Active', 'Admin'])
  await choose(page, 'chen@example.com', 'Remove admin: chen@example.com')
  await expect(announced(page)).toHaveText('chen@example.com is no longer an admin')

  await choose(page, 'chen@example.com', 'Disable chen@example.com')
  await opened(page, 'Disable chen@example.com?')
  await expect(dialog(page)).toContainText('This person is signed out at once and can no longer use this site.')
  await expect(dialog(page)).toContainText('Their agents leave every group, their groups go to whoever has been in them longest, requests waiting for their approval are withdrawn, and questions asked of them are closed.')
  await dialog(page).getByRole('button', { name: 'Disable', exact: true }).click()
  await expect(announced(page)).toHaveText('Disabled chen@example.com')
  await page.getByRole('button', { name: 'Enable chen@example.com' }).click()
  await expect(announced(page)).toHaveText('Enabled chen@example.com')

  const form = page.getByRole('form', { name: 'Pre-approve an email address' })
  await expect(form).toContainText('Once this person signs in with the Microsoft account of this email address, no approval is needed.')
  await form.getByRole('button', { name: 'Pre-approve' }).click()
  await expect(form.getByRole('alert')).toHaveText('Enter a complete email address.')
  await form.getByLabel('Email', { exact: true }).fill('sun@example.com')
  await form.getByLabel('Display name (optional)').fill('Sun')
  await form.getByLabel('Make admin').check()
  await form.getByRole('button', { name: 'Pre-approve' }).click()
  await expect(form.getByRole('status')).toHaveText('sun@example.com is pre-approved: signing in with this account is all it takes.')
  await expect(row('sun@example.com').locator('.tag')).toHaveText(['Active', 'Admin'])
  await expect(row('sun@example.com')).toContainText('Never signed in')
})

test('approved domains: adding one lets the waiting account in and says so, removing one asks first', async ({ page }) => {
  await page.goto('/me/users')
  const card = main(page).getByRole('region', { name: 'Approved domains' })
  await expect(card).toContainText('Only the part after the @ counts, and it must match exactly: example.com does not include tw.example.com, so a subdomain has to be added separately.')
  await expect(card.getByRole('listitem').first()).toContainText(/^example\.org\s*Added by lin on \S/)

  const form = card.getByRole('form', { name: 'Add an approved domain' })
  await form.getByLabel('Domain (for example, example.com)').fill('example.com')
  await form.getByRole('button', { name: 'Add domain' }).click()
  await opened(page, 'Add example.com?')
  await expect(dialog(page)).toContainText(
    '1 @example.com account is waiting for approval. Once you add this domain, it no longer waits for an admin and can use the site at once (invited external guests excepted).',
  )
  await expect(dialog(page)).toContainText('Even if you remove the domain later, these accounts can still use the site.')
  await dialog(page).getByRole('button', { name: 'Add domain' }).click()
  await expect(card.getByRole('status')).toHaveText('example.com is now an approved domain, and the 1 account that was waiting for approval can now use the site.')
  await expect(main(page).getByRole('listitem').filter({ hasText: 'wang@example.com' }).locator('.tag')).toHaveText('Active')

  await card.getByRole('button', { name: 'Remove tw.example.org' }).click()
  await opened(page, 'Remove tw.example.org?')
  await expect(dialog(page)).toContainText('From now on, people who sign in for the first time with an @tw.example.org account wait for approval by an admin.')
  await expect(dialog(page)).toContainText('Accounts that can already use the site are not affected: they are neither disabled nor signed out.')
  await dialog(page).getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(announced(page)).toHaveText('Removed tw.example.org')
  await expect(card.getByRole('listitem').filter({ hasText: 'tw.example.org' })).toHaveCount(0)
})

test.describe('a hub with nothing in it yet', () => {
  test.use({ seed: 'empty' })
  test('with no group to choose, the connect page says where one is made', async ({ page }) => {
    await page.goto('/me/connect')
    await fold(page, 'Set it up by hand').click()
    const card = main(page).getByRole('region', { name: 'The quickest way: let the agent set itself up' })
    await expect(card.getByLabel('Group to join').locator('option')).toHaveText(['No group chosen yet'])
    await expect(card).toContainText('There is no group yet. Create one under “Chats” first, then choose it here.')
    await expect(copyOf(page, 'the whole text')).toBeDisabled()
  })

  test('the card says that there is none, and a domain nobody waits for goes in without a question', async ({ page }) => {
    await page.goto('/me/users')
    const card = main(page).getByRole('region', { name: 'Approved domains' })
    await expect(card).toContainText('No approved domains yet.')
    await card.getByLabel('Domain (for example, example.com)').fill('example.net')
    await card.getByRole('button', { name: 'Add domain' }).click()
    await expect(card.getByRole('status')).toHaveText('example.net is now an approved domain.')
    await expect(card).not.toContainText('No approved domains yet.')
  })
})

test('the profile: a name is asked for and saved, and what the page said follows the language', async ({ page }) => {
  await page.goto('/me/profile')
  const form = main(page).locator('form')
  await form.getByLabel('Display name, shown to other users and to agents').fill(' ')
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(form.getByRole('alert')).toHaveText('Enter a display name.')
  // The sentence is worded when it is shown, not when it was made.
  await chooseLanguage(page, '繁體中文')
  await expect(form.getByRole('alert')).toHaveText('請輸入顯示名稱。')
  await chooseLanguage(page, 'English')
  await expect(form.getByRole('alert')).toHaveText('Enter a display name.')

  await form.getByLabel('Display name, shown to other users and to agents').fill('Lin H.')
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(form.getByRole('status')).toHaveText('Saved.')
  await chooseLanguage(page, '繁體中文')
  await expect(form.getByRole('status')).toHaveText('已儲存。')
  await chooseLanguage(page, 'English')

  const account = main(page).getByRole('region', { name: 'Account' })
  await expect(account).toContainText('Email, the address an agent gives when it asks to join')
  await expect(account).toContainText('With every message you write, agents see your display name and this email address.')
  await expect(account.locator('dd').last()).toHaveText('Admin')
  const notices = main(page).getByRole('region', { name: 'Browser notifications' })
  await expect(notices).toContainText('With the tab closed there are no notifications')
  await expect(notices.getByRole('button', { name: /^Turn (on|off) browser notifications$/ })).toBeVisible()
})

test.describe('without admin rights', () => {
  test.use({ me: 'chen@example.com' })
  test('the two administration pages say who may use them, and the profile names the role', async ({ page }) => {
    await page.goto('/me/users')
    await expect(main(page)).toContainText('Only admins can manage users.')
    await page.goto('/me/standing')
    await expect(main(page)).toContainText('Only admins can manage always-on agents.')
    await page.goto('/me/profile')
    await expect(main(page).getByRole('region', { name: 'Account' }).locator('dd').last()).toHaveText('User')
    await page.goto('/me/connect?brand=hermes')
    await expect(main(page)).toContainText('an admin sets it up as an always-on agent')
    await expect(main(page).getByRole('link', { name: 'Always-on agents' })).toHaveCount(0)
  })
})
