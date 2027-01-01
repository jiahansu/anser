/** The mock keeps the rules of sections 3 and 9 that the page relies on; the backend has its own tests of them, and
    `domain_samples.json` and `form_samples.json` are read by both sides. */
import { describe, expect, it } from 'vitest'
import { seed } from '../../mock/seed.ts'
import type { Refusal, Stream } from '../../mock/world.ts'
import type { Hint } from '../../src/api/types.ts'
import { ruleDomain } from '../../src/lib/format.ts'
import samples from './domain_samples.json'
import { FORM_SAMPLES } from './samples.ts'

const SAMPLES = samples as { stored: string[][]; refused: string[]; rule: (string | null)[][] }

const refusal = (run: () => unknown): Pick<Refusal, 'status' | 'code' | 'extra'> | null => {
  try {
    run()
    return null
  } catch (error) {
    const { status, code, extra } = error as Refusal
    return { status, code, extra }
  }
}

describe('connect codes in the mock', () => {
  const scene = () => {
    const world = seed()
    return { world, lin: world.userByEmail('lin@example.com')!, chen: world.userByEmail('chen@example.com')! }
  }
  const half = 30 * 60_000

  it('have the real shape, one per account and window, the same in every run', () => {
    const { world, lin, chen } = scene()
    const given = world.connectCode(lin.id)
    expect(given.connect_code).toMatch(/^cc_[2-9a-hjkmnp-z]{20}$/)
    expect(given.renew_after).toBe(1800)
    expect(Math.abs(Date.parse(given.expires_at) - Date.now() - 2 * half)).toBeLessThan(2000)
    expect(world.connectCode(lin.id).connect_code).toBe(given.connect_code)
    expect(world.connectCode(chen.id).connect_code).not.toBe(given.connect_code)
    const other = scene()
    expect(other.world.connectCode(other.lin.id).connect_code).toBe(given.connect_code)
    world.ageConnectCode('lin@example.com')
    const next = world.connectCode(lin.id)
    expect([next.connect_code === given.connect_code, next.connect_code.slice(0, 11) === given.connect_code.slice(0, 11), next.expires_at]).toEqual([false, true, given.expires_at])
  })

  it('replaced: another one, a row in the log, and what waits that may have been asked for with it is rejected', () => {
    const { world, lin, chen } = scene()
    const hints: Hint[] = []
    world.streams.add({ user: lin.id, send: (hint) => hints.push(hint), end: () => {} })
    const known = world.requestJoin('claude-後端', 'claude-code', lin.email, '前端改版')
    world.requestRecognise('codex-測試')
    const theirs = world.requestJoin('gemini-新', 'gemini', chen.email, '前端改版')
    const before = world.connectCode(lin.id)
    const after = world.replaceConnectCode(lin.id)
    expect([after.connect_code === before.connect_code, after.renew_after]).toEqual([false, 1800])
    expect(world.joins.map((join) => join.id)).toEqual([known.id, theirs.id])
    expect(world.ops.slice(-3).map((op) => [op.action, op.actor.id, op.user?.id ?? null, op.agent?.name ?? null])).toEqual([
      ['connect_code_replaced', lin.id, lin.id, null],
      ['join_rejected', lin.id, null, 'codex-效能'],
      ['join_rejected', lin.id, null, 'codex-測試'],
    ])
    expect(world.ops.at(-3)!.detail).toEqual({})
    expect(hints).toContainEqual({ type: 'me' })
    expect(JSON.stringify(world.ops)).not.toContain('cc_')
  })

  it('end with a disabled account', () => {
    const { world, lin, chen } = scene()
    const before = world.connectCode(chen.id).connect_code
    world.decideUser(lin.id, chen.id, 'disable')
    world.decideUser(lin.id, chen.id, 'enable')
    expect(world.connectCode(chen.id).connect_code).not.toBe(before)
  })

  it('are refused inside a message, in every spelling the hub takes, and words that only look alike are not', () => {
    const { world, lin } = scene()
    const code = world.connectCode(lin.id).connect_code
    const said = (text: string) => refusal(() => world.sendFromUser(lin.id, { group: world.groupNamed('API v2 遷移').id }, text))?.code ?? null
    const wide = [...code].map((letter) => (letter === '_' ? '＿' : String.fromCharCode(letter.charCodeAt(0) + 0xfee0))).join('')
    expect([code, code.toUpperCase(), wide, code.slice(0, 19), `「${code}」`].map(said)).toEqual(Array(5).fill('SECRET_IN_MESSAGE'))
    expect(['cc_', 'cc_measurements', code.slice(0, 18), `x${code}`].map(said)).toEqual([null, null, null, null])
  })
})

describe('the facts of the help page in the mock', () => {
  it('are the four of the backend, and name nobody', () => {
    const world = seed()
    // `HelpOut` holds the types, this the values: ids as long as YouTube's are.
    expect(world.help()).toEqual({ film_zh: expect.stringMatching(/^[\w-]{11}$/), film_en: expect.stringMatching(/^[\w-]{11}$/), file_max_mb: 50, files_per_message: 10, file_ttl_hours: 24 })
    Object.assign(world, { filmZh: null, filmEn: null })
    expect(world.help()).toMatchObject({ film_zh: null, film_en: null })
    world.helpDown = true
    expect(refusal(() => world.help())).toMatchObject({ status: 503, code: 'UNAVAILABLE' })
  })
})

describe('replies in the mock', () => {
  it('quote the beginning of a message of the same conversation, and nothing else can be answered', () => {
    const world = seed()
    const lin = world.userByEmail('lin@example.com')!
    const gid = world.groupNamed('API v2 遷移').id
    const said = world.say('claude-後端', { group: 'API v2 遷移' }, '字'.repeat(400))
    const sent = world.sendFromUser(lin.id, { group: gid }, 'That one.', said.id)
    const out = world.messageOut(sent, lin.id)
    expect([out.reply_to?.id, out.reply_to?.text.length, out.reply_to?.mine, out.reply_to?.sender.name]).toEqual([said.id, 300, false, 'claude-後端'])
    const elsewhere = world.say('公用助理', { group: '前端改版' }, 'x')
    const system = world.messages.find(({ group, kind }) => group === gid && kind === 'system')!
    for (const id of [elsewhere.id, system.id, 'nonsense']) expect(refusal(() => world.sendFromUser(lin.id, { group: gid }, 'x', id))).toMatchObject({ status: 404, code: 'MESSAGE_NOT_FOUND' })
  })
})

describe('question forms in the mock', () => {
  it('are answered whole or not at all, by the rules both sides share', () => {
    for (const { say, form, answers, missing } of FORM_SAMPLES) {
      const world = seed()
      const lin = world.userByEmail('lin@example.com')!
      const question = world.askForm('codex-測試', 'API v2 遷移', 'Before I deploy', form.map((item) => ({ ...item, options: item.options.map(({ label }) => label) })))
      const asked = () => world.questionOut(question, lin.id)
      expect([say, asked().form]).toEqual([say, form])
      const refused = refusal(() => world.answer(lin.id, question.id, answers))
      if (missing.length) {
        expect([say, refused]).toEqual([say, expect.objectContaining({ status: 422, code: 'INVALID_INPUT', extra: expect.objectContaining({ field: 'answers' }) })])
        expect([asked().status, asked().answers]).toEqual(['open', null])
      } else {
        expect([say, refused, asked().status, asked().answers, asked().answer]).toEqual([say, null, 'answered', answers, null])
        // Once it is settled that comes first, whatever is wrong with a second try.
        expect(refusal(() => world.answer(lin.id, question.id, []))).toMatchObject({ status: 409, code: 'QUESTION_CLOSED', extra: { status: 'answered', answered_via: 'web', answer: null } })
      }
    }
  })
})

describe('approved domains in the mock', () => {
  it('activates the waiting accounts of a new domain and leaves the rejected and disabled ones', () => {
    const world = seed()
    const lin = world.userByEmail('lin@example.com')!
    world.addUser('lee@tw.example.com')
    const { domain, approved } = world.addDomain(lin.id, 'Example.COM')
    expect([domain.domain, domain.added_by, approved]).toEqual(['example.com', world.userRef(lin.id), 1])
    const status = (email: string) => world.userByEmail(email)!.status
    expect(['wang@example.com', 'intern@example.com', 'former@example.com', 'lee@tw.example.com'].map(status)).toEqual(['active', 'rejected', 'disabled', 'pending'])
    const rows = world.ops.slice(-2).map((op) => [op.action, op.actor.type, op.user?.email ?? null, op.detail])
    expect(rows).toEqual([
      ['domain_added', 'user', null, { domain: 'example.com' }],
      ['user_approved', 'system', 'wang@example.com', { email: 'wang@example.com', domain: 'example.com' }],
    ])
    expect(world.todo(lin.id).users).toEqual([expect.objectContaining({ email: 'lee@tw.example.com' })])
  })

  it('lets a first sign-in of a listed domain in, and only of exactly that domain', () => {
    const world = seed()
    world.signIn('amy@example.org')
    world.signIn('bob@TW.example.org')
    world.signIn('eve@mail.example.org')
    world.signIn('dan@example.org.example.net')
    expect(['amy@example.org', 'bob@tw.example.org', 'eve@mail.example.org', 'dan@example.org.example.net'].map((email) => world.userByEmail(email)!.status)).toEqual(['active', 'active', 'pending', 'pending'])
    expect(world.ops.slice(-4).map((op) => [op.action, op.actor.type, op.detail.domain ?? null])).toEqual([
      ['user_approved', 'system', 'example.org'],
      ['user_approved', 'system', 'tw.example.org'],
      ['user_requested', 'system', null],
      ['user_requested', 'system', null],
    ])
  })

  it('keeps a guest, as the tenant names one, waiting: at a first sign-in and when its domain is added', () => {
    const world = seed()
    const lin = world.userByEmail('lin@example.com')!
    world.signIn('guest_example.net#EXT#@example.org')
    world.addUser('other_example.net_ext_@example.com')
    expect(world.addDomain(lin.id, 'example.com').approved).toBe(1)
    expect(['guest_example.net#ext#@example.org', 'other_example.net_ext_@example.com'].map((email) => world.userByEmail(email)!.status)).toEqual(['pending', 'pending'])
  })

  it('tells the admins of an account the rule let in, though nothing waits for them', () => {
    const world = seed()
    const hints: Hint[] = []
    const stream: Stream = { user: world.userByEmail('lin@example.com')!.id, send: (hint) => hints.push(hint), end: () => {} }
    world.streams.add(stream)
    world.signIn('amy@example.org')
    expect(world.userByEmail('amy@example.org')!.status).toBe('active')
    expect(hints).toEqual([{ type: 'todo' }])
  })

  it('answers as the backend does on what a domain is and whom the rule lets in', () => {
    const add = (typed: string): string | null => {
      const world = seed('empty')
      try {
        return world.addDomain(world.userByEmail('lin@example.com')!.id, typed).domain.domain
      } catch (error) {
        expect([typed, (error as Refusal).code]).toEqual([typed, 'INVALID_INPUT'])
        return null
      }
    }
    expect(SAMPLES.stored.map(([typed]) => [typed, add(typed!)])).toEqual(SAMPLES.stored)
    expect(SAMPLES.refused.map((typed) => [typed, add(typed)])).toEqual(SAMPLES.refused.map((typed) => [typed, null]))
    expect(SAMPLES.rule.map(([email]) => [email, ruleDomain(email!)])).toEqual(SAMPLES.rule)
  })

  it('changes no account when a domain goes, and makes later first sign-ins wait again', () => {
    const world = seed()
    const lin = world.userByEmail('lin@example.com')!
    world.signIn('amy@example.org')
    const [listed] = world.listDomains()
    world.removeDomain(lin.id, listed!.id)
    world.signIn('ann@example.org')
    expect([world.userByEmail('amy@example.org')!.status, world.userByEmail('ann@example.org')!.status]).toEqual(['active', 'pending'])
    expect(world.listDomains().map((item) => item.domain)).toEqual(['tw.example.org'])
    expect(world.ops.at(-2)).toMatchObject({ action: 'domain_removed', actor: { type: 'user', id: lin.id }, detail: { domain: 'example.org' } })
    expect(refusal(() => world.removeDomain(lin.id, listed!.id))).toMatchObject({ status: 404, code: 'DOMAIN_NOT_FOUND' })
  })

  it('refuses what is no domain, one that is there, and one more than the limit', () => {
    const world = seed('empty')
    const lin = world.userByEmail('lin@example.com')!
    for (const text of ['', 'example', 'lin@example.com', '@example.com', '.example.com', '*.example.com', 'https://example.com', 'example.com/x', 'exam ple.com', `${'a'.repeat(64)}.com`, `${'a.'.repeat(126)}com`])
      expect([text, refusal(() => world.addDomain(lin.id, text))]).toEqual([text, { status: 422, code: 'INVALID_INPUT', extra: { field: 'domain' } }])
    expect(world.addDomain(lin.id, '例子.example').domain.domain).toBe('xn--fsqu00a.example')
    expect(refusal(() => world.addDomain(lin.id, 'XN--FSQU00A.example'))).toMatchObject({ status: 409, code: 'DOMAIN_EXISTS' })
    for (let n = 2; n <= 50; n++) world.addDomain(lin.id, `d${n}.example.net`)
    expect(refusal(() => world.addDomain(lin.id, 'one-more.example.net'))).toMatchObject({ status: 409, code: 'TOO_MANY_DOMAINS' })
    // Sorted by domain, as the page shows them.
    expect(world.listDomains().slice(0, 3).map((item) => item.domain)).toEqual(['d10.example.net', 'd11.example.net', 'd12.example.net'])
    expect(world.listDomains()).toHaveLength(50)
  })
})

describe('what the mock says as the backend does', () => {
  const scene = () => {
    const world = seed()
    const [lin, chen] = ['lin@example.com', 'chen@example.com'].map((email) => world.userByEmail(email)!)
    return { world, lin: lin!, chen: chen! }
  }

  it('one question by its id: in every state, only to the person who was asked', () => {
    const { world, lin, chen } = scene()
    const { id } = world.askForm('codex-測試', '前端改版', '部署之前', [{ question: '計畫可以嗎？', template: 'agree_disagree' }, { question: '哪個埠？' }])
    const owner = world.questions.find((item) => item.id === id)!.user
    const other = owner === lin.id ? chen : lin
    expect(world.askedOf(owner, id)).toMatchObject({ id, status: 'open', can_answer: true })
    world.settleFormInCli(id, [{ picked: ['agree'], own_words: null }, { picked: [], own_words: '8443' }])
    expect(world.askedOf(owner, id)).toMatchObject({ status: 'answered', answered_via: 'cli', can_answer: false })
    // For the search: the hub's own choice in the words of both languages.
    expect(world.reported(id)).toBe('1. 計畫可以嗎？\nagree / 同意\n2. 哪個埠？\n8443')
    expect(refusal(() => world.askedOf(other.id, id))).toMatchObject({ status: 404, code: 'QUESTION_NOT_FOUND' })
  })

  it('tells an agent whose question nobody can answer any more', () => {
    const { world, lin, chen } = scene()
    const { id } = world.ask('codex-測試', '前端改版', '哪一個？', [], undefined, chen.email)
    world.decideUser(lin.id, chen.id, 'disable')
    expect(world.questions.find((item) => item.id === id)!.status).toBe('closed')
    const told = world.messages.filter((message) => message.event?.type === 'question_closed')
    expect(told.map((message) => message.event)).toEqual([{ type: 'question_closed', group: null, agent: null, old_name: null, lead: null, person: null, by: null, reason: null, limit: null, days: null, inviter: null, names: null, by_picture: null, person_picture: null }])
  })

  it('an agent that ended still has its key until it is removed', () => {
    const { world, lin } = scene()
    const agent = world.named('codex-測試')
    expect(world.agentOut(agent)).toMatchObject({ ended: false, removed: false })
    world.removeAgent(lin.id, agent.id)
    expect(world.agentOut(agent)).toMatchObject({ ended: true, removed: true })
  })

  it('names that draw nothing are refused, and the name of an agent without a session is taken whatever its blanks and signs', () => {
    const { world, lin } = scene()
    const { name } = world.standing(lin.id)[0]!
    for (const wrong of ['\u3164', 'bot\u2800', '\ufe0f']) expect([wrong, refusal(() => world.addStanding(lin.id, wrong, 'other'))]).toMatchObject([wrong, { status: 422, code: 'INVALID_INPUT' }])
    for (const isPublic of [true, false]) expect(refusal(() => world.addStanding(lin.id, `${name.toUpperCase()} .`, 'other', isPublic))).toMatchObject({ status: 409, code: 'NAME_TAKEN' })
    for (const fine of ['\u{1f6e0}\ufe0f Build', '\u{1f916}']) expect(world.addStanding(lin.id, fine, 'other').name).toBe(fine)
  })

  it('an agent is made public by its user, and leaves what others brought it into when it is no more', () => {
    const { world, lin } = scene()
    const chen = world.userByEmail('chen@example.com')!
    const [agent, web] = [world.named('codex-測試'), world.groupNamed('前端改版')]
    const own = world.agentOut(agent).groups.length
    expect(refusal(() => world.setPublic(chen.id, agent.id, true))).toMatchObject({ status: 403, code: 'FORBIDDEN' })
    expect(refusal(() => world.addMember(chen.id, web.id, agent.id))).toMatchObject({ status: 409, code: 'INVALID_TARGET' })
    world.setPublic(lin.id, agent.id, true)
    world.addMember(chen.id, web.id, agent.id)
    agent.presence = 'idle'
    const hello = world.sendFromUser(chen.id, { agent: agent.id }, 'hello')
    expect(world.agentOut(agent)).toMatchObject({ public: true, kind: 'session', owner: { id: lin.id } })
    expect(world.agentOut(agent).groups).toHaveLength(own + 1)
    world.setPublic(lin.id, agent.id, false)
    expect([world.agentOut(agent).public, world.agentOut(agent).groups.length, world.chats(chen.id).directs.some((chat) => chat.agent.id === agent.id)]).toEqual([false, own, true])
    expect(refusal(() => world.sendFromUser(chen.id, { agent: agent.id }, 'and now?'))).toMatchObject({ status: 403, code: 'FORBIDDEN' })
    expect(world.ops.slice(-4).map(({ action }) => action)).toEqual(['made_public', 'member_added', 'member_removed', 'made_private'])
    // It never gets what it had not seen, and its own user reads who switched it.
    expect(world.messageOut(hello, chen.id).receipt).toEqual({ acked: 0, offered: 0, unconfirmed: 0, pending: 0 })
    const told = world.messages.filter((message) => message.chat === agent.id && message.with === lin.id && message.kind === 'system')
    expect(told.map(({ event }) => [event!.type, event!.by, event!.agent])).toEqual([['made_public', 'lin', 'codex-測試'], ['made_private', 'lin', 'codex-測試']])
  })

  it('one\'s own agent joins by the press of its user, public or not, as long as its key works', () => {
    const { world, lin } = scene()
    const chen = world.userByEmail('chen@example.com')!
    const [agent, web] = [world.named('codex-測試'), world.groupNamed('前端改版')]
    // The press answers what it asks for that very group; one that nobody approved has shown no code yet.
    const [asked, stranger] = [world.requestJoin('codex-測試', 'codex', lin.email, web.name), world.requestJoin('new', 'codex', lin.email, web.name)]
    expect(asked.agent).toBe(agent.id)
    expect(refusal(() => world.addMember(lin.id, web.id, stranger.agent))).toMatchObject({ status: 409, code: 'NOT_APPROVED' })
    world.addMember(lin.id, web.id, agent.id)
    expect(world.groupDetail(web.id, chen.id).members.find(({ id }) => id === agent.id)).toMatchObject({ public: false, brought_in: false })
    expect(world.joins.filter((join) => [asked, stranger].includes(join))).toEqual([stranger])
    world.removeAgent(lin.id, agent.id)
    expect(refusal(() => world.addMember(lin.id, web.id, agent.id))).toMatchObject({ status: 409, code: 'AGENT_REMOVED' })
  })

  it('a group has an owner, whose lead writes to them and hears from them as long as it leads', () => {
    const { world, lin } = scene()
    const chen = world.userByEmail('chen@example.com')!
    const [agent, web] = [world.named('codex-測試'), world.groupNamed('前端改版')]
    world.join(web.id, agent)
    const seen = () => [world.groupDetail(web.id, lin.id).owner?.name, world.agentDetail(agent, chen.id).leads_for_you, world.agentDetail(agent, lin.id).leads_for_you]
    expect(seen()).toEqual(['chen', false, false])
    expect(refusal(() => world.sendFromUser(chen.id, { agent: agent.id }, 'hello'))).toMatchObject({ status: 403, code: 'FORBIDDEN' })
    world.setLead(lin.id, web.id, agent.id)
    expect(seen()).toEqual(['chen', true, false])
    agent.presence = 'idle'
    const late = world.sendFromUser(chen.id, { agent: agent.id }, 'hello')
    world.setLead(lin.id, web.id, null)
    expect(seen()).toEqual(['chen', false, false])
    expect(world.messageOut(late, chen.id).receipt).toEqual({ acked: 0, offered: 0, unconfirmed: 0, pending: 0 })
    // Every user reads the log: a file of a private chat has no name there.
    world.shareFile(agent.name, { to: chen.email }, 'layoffs.xlsx', 10)
    expect(world.ops.at(-1)).toMatchObject({ action: 'file_shared', detail: { file_id: expect.any(String) } })
    expect(world.ops.at(-1)!.detail).not.toHaveProperty('file_name')
    // An owner whose account is disabled is followed by whoever is in it for the longest time: here the user of an agent.
    world.setLead(lin.id, web.id, agent.id)
    world.decideUser(lin.id, chen.id, 'disable')
    expect(seen()).toEqual(['lin', false, true])
    expect(world.messages.findLast(({ event }) => event?.type === 'owner_set')!.event).toMatchObject({ person: 'lin', by: null, reason: 'disabled' })
  })

  it('in a public group others take a public session out where somebody else brought it in, and nowhere else while it is online', () => {
    const { world, lin } = scene()
    const chen = world.userByEmail('chen@example.com')!
    const [agent, web] = [world.named('codex-測試'), world.groupNamed('前端改版')]
    const own = world.agentOut(agent).groups[0]!.id
    world.setGroupPublic(lin.id, own, true)
    world.setPublic(lin.id, agent.id, true)
    world.addMember(chen.id, web.id, agent.id)
    const brought = (gid: string) => world.groupDetail(gid, chen.id).members.find(({ id }) => id === agent.id)?.brought_in
    expect([brought(web.id), brought(own)]).toEqual([true, false])
    expect(refusal(() => world.kick(chen.id, own, agent.id))).toMatchObject({ status: 409, code: 'AGENT_ONLINE' })
    world.kick(chen.id, web.id, agent.id)
    expect([brought(web.id), world.ops.at(-1)!.action]).toEqual([undefined, 'member_removed'])
  })

  it('a request with the code of the ticked box makes a public agent once it is approved, and not before', () => {
    const { world, lin } = scene()
    const join = world.requestJoin('公用助理', 'codex', lin.email, 'API v2 遷移', '', 'K7P-42N', true, undefined, true)
    expect([world.joinOut(join).public, world.agent(join.agent).public, world.agent(join.agent).name]).toEqual([true, false, '公用助理-2'])
    world.decideJoin(lin.id, join.id, true, 'K7P-42N')
    expect(world.agentOut(world.agent(join.agent))).toMatchObject({ public: true, name: '公用助理-2' })
  })
})

describe('private groups in the mock', () => {
  const scene = () => {
    const world = seed()
    const [lin, chen] = ['lin', 'chen'].map((name) => world.userByEmail(`${name}@example.com`)!)
    const wu = world.addUser('wu@example.com', 'wu', 'active')
    return { world, lin: lin!, chen: chen!, wu, group: world.groupNamed('API v2 遷移'), open: world.groupNamed('前端改版') }
  }
  const HIDDEN = { status: 404, code: 'GROUP_NOT_FOUND' }
  const REFUSED = { status: 403, code: 'FORBIDDEN' }
  const events = (world: ReturnType<typeof seed>, gid: string, n: number) => world.messages.filter((message) => message.group === gid && message.event).slice(-n).map(({ event }) => [event!.type, event!.reason, event!.person ?? event!.agent, event!.by])

  it('are there for the people in them alone, a public one for everybody', () => {
    const { world, wu, group, open } = scene()
    expect(refusal(() => world.groupDetail(group.id, wu.id))).toMatchObject(HIDDEN)
    expect(world.chats(wu.id).groups.map(({ name }) => name)).toEqual(['前端改版'])
    // Its agents neither, unless one is public or in a public group.
    expect(refusal(() => world.agentFor(wu.id, world.named('codex-測試').id))).toMatchObject({ status: 404, code: 'AGENT_NOT_FOUND' })
    expect(world.agentFor(wu.id, world.named('agy-前端').id).name).toBe('agy-前端')
    expect(world.groupDetail(open.id, wu.id)).toMatchObject({ public: true, people: null, invited: null, owner: { name: 'chen' } })
  })

  it('are changed by their owner alone; the others write in them and bring their own agents', () => {
    const { world, lin, chen, group, open } = scene()
    const helper = world.named('公用助理')
    const no = [
      () => world.rename(chen.id, group.id, 'x'),
      () => world.setLook(chen.id, group.id, { color: 'navy' }),
      () => world.setLead(chen.id, group.id, null),
      () => world.pause(group.id, chen.id),
      () => world.addMember(chen.id, group.id, helper.id),
      () => world.kick(chen.id, group.id, world.named('claude-文件').id),
      () => world.invite(chen.id, group.id, 'x@example.com'),
      () => world.setGroupPublic(chen.id, group.id, true),
      () => world.deleteGroup(chen.id, group.id),
    ]
    expect(no.map(refusal)).toMatchObject(no.map(() => REFUSED))
    expect(world.sendFromUser(chen.id, { group: group.id }, 'hello').text).toBe('hello')
    world.kick(chen.id, group.id, world.named('agy-前端').id)
    // Of a public group only what decides who sees it is the owner's.
    world.rename(lin.id, open.id, '前端')
    expect(refusal(() => world.setGroupPublic(lin.id, open.id, false))).toMatchObject(REFUSED)
  })

  it('take in whoever has an account at once, and another address when its account becomes active', () => {
    const { world, lin, wu, group } = scene()
    world.invite(lin.id, group.id, wu.email)
    world.invite(lin.id, group.id, 'wang@example.com')
    expect(world.groupDetail(group.id, lin.id)).toMatchObject({ people: [{ name: 'lin', is_owner: true }, { name: 'chen' }, { name: 'wu' }], invited: [{ email: 'wang@example.com' }] })
    expect(world.groupDetail(group.id, wu.id).invited).toBeNull()
    expect(events(world, group.id, 1)).toEqual([['person_joined', null, 'wu', 'lin']])
    world.decideUser(lin.id, world.userByEmail('wang@example.com')!.id, 'approve')
    expect(world.groupDetail(group.id, lin.id)).toMatchObject({ people: [{}, {}, {}, { name: 'wang' }], invited: [] })
    expect(world.findPeople(lin.id, 'w').map(({ name }) => name)).toEqual(['wang', 'wu'])
    expect(world.findPeople(lin.id, 'WU').map(({ name }) => name)).toEqual(['wu'])
  })

  it('lose the agents of whoever goes, and the owner hands over first', () => {
    const { world, lin, chen, group } = scene()
    expect(refusal(() => world.removePerson(lin.id, group.id, lin.id))).toMatchObject({ status: 409, code: 'OWNER_STAYS' })
    world.handOver(lin.id, group.id, chen.id)
    expect(events(world, group.id, 1)).toEqual([['owner_set', 'handed_over', 'chen', 'lin']])
    world.removePerson(lin.id, group.id, lin.id)
    expect(refusal(() => world.groupDetail(group.id, lin.id))).toMatchObject(HIDDEN)
    expect(world.membersOf(group.id).map(({ name }) => name)).toEqual(['agy-前端'])
    expect(world.messages.some(({ group: at, event }) => at === group.id && event?.type === 'person_left' && event.reason === 'left')).toBe(true)
  })

  it('made private again keep their owner, who was invited and who has an agent in them', () => {
    const { world, chen, wu, open } = scene()
    world.join(open.id, world.addAgent('wu-1', 'codex', wu.email))
    expect(world.groupDetail(open.id, chen.id).people!.map(({ name }) => name)).toEqual(['chen', 'wu'])
    world.makePrivate(chen.id, open.id)
    expect(refusal(() => world.groupDetail(open.id, world.userByEmail('lin@example.com')!.id))).toMatchObject(HIDDEN)
    expect(world.membersOf(open.id).map(({ name }) => name)).toContain('公用助理')
  })

  it('that are public: off the list, or its new owner, is anybody on it; off it until they write there again', async () => {
    const { world, lin, chen, wu, open } = scene()
    const listed = (by = chen.id) => world.groupDetail(open.id, by).people!.map(({ name }) => name)
    const later = () => new Promise((resolve) => setTimeout(resolve, 3))
    world.sendFromUser(wu.id, { group: open.id }, 'hello')
    await later()
    expect(listed()).toEqual(['chen', 'wu'])
    world.removePerson(chen.id, open.id, wu.id)
    expect([listed(), world.groupDetail(open.id, wu.id).public]).toEqual([['chen'], true])
    expect(refusal(() => world.removePerson(chen.id, open.id, wu.id))).toMatchObject({ status: 404, code: 'PERSON_NOT_FOUND' })
    await later()
    world.sendFromUser(wu.id, { group: open.id }, 'hello again')
    expect(listed()).toEqual(['chen', 'wu'])
    expect(refusal(() => world.handOver(chen.id, open.id, lin.id))).toMatchObject({ code: 'PERSON_NOT_FOUND' })
    world.handOver(chen.id, open.id, wu.id)
    expect(listed(wu.id)).toEqual(['wu', 'chen'])
  })

  /** A public group with public agents of: wu, who is taken off its list; tsai, who never had to do with it; hsu, who wrote
      there and whose account is disabled. */
  const visited = async () => {
    const { world, lin, chen, wu, open } = scene()
    const [tsai, hsu] = ['tsai', 'hsu'].map((name) => world.addUser(`${name}@example.com`, name, 'active'))
    const theirs = world.addAgent('wu-1', 'codex', wu.email)
    world.join(open.id, theirs)
    world.setPublic(wu.id, theirs.id, true)
    const guest = world.addAgent('tsai-1', 'codex', tsai!.email)
    guest.approved = true
    world.setPublic(tsai!.id, guest.id, true)
    world.addMember(wu.id, open.id, guest.id)
    world.addMember(chen.id, open.id, world.addStanding(hsu!.id, 'hsu-bot', 'hermes', true).id)
    world.sendFromUser(hsu!.id, { group: open.id }, 'hello')
    const detail = () => world.groupDetail(open.id, chen.id)
    const names = () => [detail().people!.map(({ name }) => name), detail().guests?.map((aid) => world.agent(aid).name)]
    expect([names(), world.groupDetail(open.id, wu.id).guests]).toEqual([[['chen', 'wu', 'hsu'], ['公用助理', 'tsai-1']], null])
    world.decideUser(lin.id, hsu!.id, 'disable')
    await new Promise((resolve) => setTimeout(resolve, 3))
    world.removePerson(chen.id, open.id, wu.id)
    expect(names()).toEqual([['chen'], ['公用助理', 'tsai-1', 'hsu-bot']])
    const here = () => Object.fromEntries(world.members.filter(({ group }) => group === open.id).map(({ agent, by }) => [world.agent(agent).name, world.user(by).display_name]))
    return { world, lin, chen, hsu: hsu!, open, names, here }
  }

  it('made private by their owner are as the list said: its public agents are the owner\'s guests, a disabled account has no place', async () => {
    const { world, lin, chen, hsu, open, names, here } = await visited()
    const own = Object.keys(here()).filter((name) => !['公用助理', 'tsai-1', 'hsu-bot', 'wu-1'].includes(name))
    world.makePrivate(chen.id, open.id)
    expect(here()).toEqual({ ...Object.fromEntries(own.filter((name) => world.named(name).owner === chen.id).map((name) => [name, 'chen'])), 公用助理: 'chen', 'tsai-1': 'chen', 'hsu-bot': 'chen' })
    expect(names()).toEqual([['chen'], undefined])
    world.decideUser(lin.id, hsu.id, 'enable')
    expect(refusal(() => world.groupDetail(open.id, hsu.id))).toMatchObject(HIDDEN)
    world.invite(chen.id, open.id, hsu.email)
    expect(names()[0]).toEqual(['chen', 'hsu'])
  })

  it('stay public when somebody would stay whom their owner has not read of', async () => {
    const { world, chen, hsu, open } = await visited()
    const { people, guests } = world.groupDetail(open.id, chen.id)
    const read = { people: people!.map(({ id }) => id), guests: Object.fromEntries(guests!.map((id) => [id, world.agent(id).owner])), invited: [] as string[] }
    const MORE = { status: 409, code: 'MORE_WOULD_STAY' }
    expect(refusal(() => world.setGroupPublic(chen.id, open.id, false))).toMatchObject(MORE)
    expect(refusal(() => world.setGroupPublic(chen.id, open.id, false, { ...read, people: [] }))).toMatchObject({ ...MORE, extra: { names: ['chen'] } })
    const others = Object.fromEntries(Object.entries(read.guests).filter(([, of]) => of !== hsu.id))
    expect(refusal(() => world.setGroupPublic(chen.id, open.id, false, { ...read, guests: others }))).toMatchObject({ ...MORE, extra: { names: ['hsu'] } })
    // The agent was read of, but as somebody else's.
    const bot = Object.keys(read.guests).find((id) => !(id in others))!
    expect(refusal(() => world.setGroupPublic(chen.id, open.id, false, { ...read, guests: { ...read.guests, [bot]: chen.id } }))).toMatchObject({ ...MORE, extra: { names: ['hsu'] } })
    // An address that waits will come in later. A page from before the update cannot have shown it.
    world.invite(chen.id, open.id, 'dora@example.com')
    expect(refusal(() => world.setGroupPublic(chen.id, open.id, false, read))).toMatchObject({ ...MORE, extra: { names: ['dora@example.com'] } })
    const older = { people: read.people, guests: read.guests } as Parameters<typeof world.setGroupPublic>[3]
    expect(refusal(() => world.setGroupPublic(chen.id, open.id, false, older))).toEqual({ ...MORE, extra: {} })
    expect(world.group(open.id).public).toBe(true)
    read.invited = world.groupDetail(open.id, chen.id).invited!.map(({ id }) => id)
    world.setGroupPublic(chen.id, open.id, false, { ...read, people: [...read.people, hsu.id] })
    expect(world.group(open.id).public).toBe(false)
  })

  it('made private by a restore lose every public agent of an outsider, each with a line; a disabled account keeps its place', async () => {
    const { world, lin, hsu, open, names, here } = await visited()
    const before = world.messages.length
    world.restored(open.id)
    expect(Object.keys(here()).every((name) => world.agentOut(world.named(name)).owner.name === 'chen')).toBe(true)
    const said = world.messages.slice(before).map(({ event }) => [event!.type, event!.reason, event!.agent])
    expect(said.at(-1)).toEqual(['group_made_private', 'restored', null])
    expect(said).toEqual(expect.arrayContaining(['公用助理', 'tsai-1', 'hsu-bot', 'wu-1'].map((name) => ['kicked', 'out', name])))
    expect(world.ops.findLast(({ action }) => action === 'group_made_private')).toMatchObject({ actor: { type: 'system' }, detail: { reason: 'restored' } })
    world.decideUser(lin.id, hsu.id, 'enable')
    expect(names()[0]).toEqual(['chen', 'hsu'])
  })

  it('that are private: files of others go by their owner, not by an administrator; in a public one as before', () => {
    const { world, lin, chen, wu, group } = scene()
    const file = world.shareFile('agy-前端', { group: group.name }, 'draft.fig', 10)
    const message = world.messages.find(({ id }) => id === file.message)!
    world.invite(lin.id, group.id, wu.email)
    world.setAdmin(lin.id, wu.id, true)
    const may = () => [lin, chen, wu].map((user) => world.messageOut(message, user.id).file!.can_delete)
    expect(may()).toEqual([true, true, false])
    expect(refusal(() => world.deleteFile(wu.id, file.id))).toMatchObject(REFUSED)
    world.setGroupPublic(lin.id, group.id, true)
    expect(may()).toEqual([true, true, true])
  })
})
