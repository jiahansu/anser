import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, http, setAccountHandler, setUnauthorizedHandler, withQuery } from '../../src/api/client.ts'
import { backoff, LiveConnection, SseParser, toHint } from '../../src/api/events.ts'
import { api, fileUrl } from '../../src/api/index.ts'
import type { Hint } from '../../src/api/types.ts'
import { fakeFetch, Reply } from './samples.ts'

afterEach(() => vi.useRealTimers())

describe('client', () => {
  it('sends the CSRF header with everything but GET', async () => {
    const { headers } = fakeFetch({ 'GET /me': () => ({}), 'POST /x': () => undefined })
    await http.get('/me')
    await http.post('/x', { a: 1 })
    expect(headers.map((h) => [h.get('X-Anser'), h.get('Content-Type')])).toEqual([
      [null, null],
      ['1', 'application/json'],
    ])
  })
  it('says what is answered in every way to send, and nothing of it otherwise', async () => {
    const bodies: unknown[] = []
    const take = (_: URL, body: unknown) => bodies.push(body) && {}
    fakeFetch({ 'POST /groups/g-1/messages': take, 'POST /groups/g-1/files': take, 'POST /agents/a-1/direct': take, 'POST /agents/a-1/direct/files': take })
    await api.sendToGroup('g-1', 'x')
    await api.sendToGroup('g-1', 'x', 'a-1', 'm-1')
    await api.sendFilesToGroup('g-1', ['f-1'], 'x', undefined, 'm-1')
    await api.sendDirect('a-1', 'x', 'm-1')
    await api.sendFilesDirect('a-1', ['f-1'], 'x', 'm-1')
    expect(bodies.map((body) => (body as { reply_to?: string }).reply_to ?? null)).toEqual([null, 'm-1', 'm-1', 'm-1', 'm-1'])
  })
  it('leaves empty filters out of the address', () => {
    expect(withQuery('/search', { q: 'a b', group: '', before: null, limit: 50 })).toBe('/search?q=a+b&limit=50')
    expect(withQuery('/search', {})).toBe('/search')
  })
  it('turns every failure into an ApiError with a text to show', async () => {
    const unauthorized = vi.fn()
    const account = vi.fn()
    setUnauthorizedHandler(unauthorized)
    setAccountHandler(account)
    fakeFetch({
      'GET /a': () => new Reply(409, { error: { code: 'QUESTION_CLOSED', message: '已回答', answer: 'yes' } }),
      'GET /b': () => new Reply(502, '<html>'),
      'GET /c': () => new Reply(401, { error: { code: 'AUTH_REQUIRED', message: 'x' } }),
      'GET /auth/options': () => new Reply(401, {}),
      'GET /d': () => new Reply(403, { error: { code: 'ACCOUNT_DISABLED', message: 'x' } }),
      'GET /e': () => new Reply(403, { error: { code: 'FORBIDDEN', message: 'x' } }),
    })
    const error = await http.get('/a').catch((reason: unknown) => reason as ApiError)
    expect(error).toMatchObject({ status: 409, code: 'QUESTION_CLOSED', message: '已回答', detail: { answer: 'yes' } })
    await expect(http.get('/b')).rejects.toMatchObject({ status: 502, code: 'HTTP_502' })
    await expect(http.get('/offline')).rejects.toMatchObject({ status: 0, code: 'NETWORK' })
    await http.get('/auth/options').catch(() => {})
    expect(unauthorized).not.toHaveBeenCalled()
    await http.get('/c').catch(() => {})
    await http.get('/e').catch(() => {})
    expect(account).not.toHaveBeenCalled()
    await http.get('/d').catch(() => {})
    expect([unauthorized.mock.calls.length, account.mock.calls.length]).toEqual([1, 1])
  })
})

describe('routes', () => {
  it('sends the picture of a group as it is: its bytes, no JSON around them, and with the CSRF header', async () => {
    const bodies: unknown[] = []
    const { calls, headers } = fakeFetch({ 'PUT /groups/g-1/picture': (_url, body) => void bodies.push(body) })
    const image = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })
    await api.setGroupPicture('g-1', image)
    expect([calls, bodies]).toEqual([['PUT /groups/g-1/picture'], [image]])
    // The browser takes the type from the Blob.
    expect([headers[0]!.get('X-Anser'), headers[0]!.get('Content-Type')]).toEqual(['1', null])
  })
  it('approves a request with the code that was tapped, and never without one', async () => {
    const bodies: unknown[] = []
    const { calls } = fakeFetch({ 'POST /joins/j-1/approve': (_url, body) => void bodies.push(body), 'POST /joins/j-1/reject': (_url, body) => void bodies.push(body) })
    await api.approveJoin('j-1', 'K7P-42M')
    await api.rejectJoin('j-1')
    expect([calls, bodies]).toEqual([['POST /joins/j-1/approve', 'POST /joins/j-1/reject'], [{ code: 'K7P-42M' }, undefined]])
  })
  it('passes on that a wrong code rejected the request', async () => {
    fakeFetch({ 'POST /joins/j-1/approve': () => new Reply(409, { error: { code: 'WRONG_CODE', message: '已拒絕' } }) })
    await expect(api.approveJoin('j-1', 'R4W-9XD')).rejects.toMatchObject({ status: 409, code: 'WRONG_CODE' })
  })
  it('lists, adds and removes an approved domain, and passes the refusals on as they come', async () => {
    const listed = { id: 'd-1', domain: 'example.org', added_by: { id: 'u-1', name: 'lin', email: 'lin@example.com' }, created_at: '2026-01-01T00:00:00Z' }
    const bodies: unknown[] = []
    const { calls, headers } = fakeFetch({
      'GET /admin/domains': () => ({ items: [listed], next: null }),
      'POST /admin/domains': (_url, body) => {
        bodies.push(body)
        const { domain } = body as { domain: string }
        if (domain === 'example.org') return new Reply(409, { error: { code: 'DOMAIN_EXISTS', message: '已經有了' } })
        if (!domain.includes('.')) return new Reply(422, { error: { code: 'INVALID_INPUT', message: '不是網域', field: 'domain' } })
        return new Reply(201, { domain: { ...listed, id: 'd-2', domain }, approved: 2 })
      },
      'DELETE /admin/domains/d-1': () => undefined,
      'DELETE /admin/domains/d%2F9': () => new Reply(404, { error: { code: 'DOMAIN_NOT_FOUND', message: '找不到' } }),
    })
    expect(await api.domains()).toEqual({ items: [listed], next: null })
    expect(await api.addDomain('tw.example.org')).toMatchObject({ domain: { id: 'd-2', domain: 'tw.example.org' }, approved: 2 })
    await expect(api.addDomain('example.org')).rejects.toMatchObject({ status: 409, code: 'DOMAIN_EXISTS', message: '已經有了' })
    await expect(api.addDomain('nothing')).rejects.toMatchObject({ status: 422, code: 'INVALID_INPUT', message: '不是網域', detail: { field: 'domain' } })
    expect(await api.removeDomain('d-1')).toBeUndefined()
    await expect(api.removeDomain('d/9')).rejects.toMatchObject({ status: 404, code: 'DOMAIN_NOT_FOUND' })
    expect(calls).toEqual(['GET /admin/domains', 'POST /admin/domains', 'POST /admin/domains', 'POST /admin/domains', 'DELETE /admin/domains/d-1', 'DELETE /admin/domains/d%2F9'])
    expect(bodies).toEqual([{ domain: 'tw.example.org' }, { domain: 'example.org' }, { domain: 'nothing' }])
    expect(headers.map((h) => h.get('X-Anser'))).toEqual([null, '1', '1', '1', '1', '1'])
  })
  it('downloads a file by a link and deletes it by a call', async () => {
    const { calls, headers } = fakeFetch({ 'DELETE /files/f-23456789': () => undefined })
    expect(fileUrl('f-23456789')).toBe('/api/files/f-23456789')
    expect(fileUrl('../me')).toBe('/api/files/..%2Fme')
    await api.deleteFile('f-23456789')
    expect([calls, headers[0]!.get('X-Anser')]).toEqual([['DELETE /files/f-23456789'], '1'])
  })
})

describe('server-sent events', () => {
  it('parses frames cut anywhere, with any line ending', () => {
    const text = ': hi\n\nevent: message\ndata: {"id":"1"}\n\nevent: todo\r\ndata: {}\r\n\r\ndata: a\ndata: b\n\n'
    for (const size of [1, 2, 7, text.length]) {
      const parser = new SseParser()
      const frames = []
      for (let i = 0; i < text.length; i += size) frames.push(...parser.push(text.slice(i, i + size)))
      expect(frames).toEqual([
        { event: 'message', data: '{"id":"1"}' },
        { event: 'todo', data: '{}' },
        { event: 'message', data: 'a\nb' },
      ])
    }
  })
  it('accepts known hints only and survives bad data', () => {
    expect(toHint({ event: 'group', data: '{"group_id":"g-1"}' })).toEqual({ type: 'group', group_id: 'g-1' })
    expect(toHint({ event: 'todo', data: 'oops' })).toEqual({ type: 'todo' })
    expect(toHint({ event: 'surprise', data: '{}' })).toBeNull()
  })
  it('backs off up to 30 s with jitter', () => {
    expect([0, 1, 10].map((n) => backoff(n, () => 1))).toEqual([1000, 2000, 30_000])
    expect(backoff(10, () => 0)).toBe(15_000)
  })
})

describe('live connection', () => {
  function connection(responses: ((signal: AbortSignal) => Response)[]) {
    const log: string[] = []
    let calls = 0
    globalThis.fetch = async (_url, init) => responses[Math.min(calls++, responses.length - 1)]!(init!.signal!)
    const live = new LiveConnection({
      onHint: (hint: Hint) => log.push(`hint ${hint.type}`),
      onOpen: () => log.push('open'),
      onState: (up) => log.push(up ? 'up' : 'down'),
      onUnauthorized: () => log.push('unauthorized'),
      onCrowded: () => log.push('crowded'),
      silenceMs: 5000,
    })
    return { live, log, calls: () => calls }
  }
  /** As in a browser: aborting the request breaks the body. */
  const stream = (text: string, close: boolean) => (signal: AbortSignal) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(text))
          if (close) controller.close()
          else signal.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')))
        },
      }),
    )

  it('reports hints, reconnects after an end and asks for a catch-up each time', async () => {
    vi.useFakeTimers()
    const { live, log } = connection([stream('event: chats\ndata: {}\n\n', true), stream(': hi\n\n', false)])
    live.start()
    await vi.advanceTimersByTimeAsync(10)
    // The server ended the stream (it does when the account changes): the next try closes the gap, nothing is told.
    expect(log).toEqual(['up', 'open', 'hint chats'])
    await vi.advanceTimersByTimeAsync(1000)
    expect(log.slice(3)).toEqual(['up', 'open'])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(log).not.toContain('down')
    live.stop()
  })
  it('tells of a gap only when the stream stays away, and once', async () => {
    vi.useFakeTimers()
    let dropped = 0
    // The refusal's body is never read: it has to be let go, or the browser keeps the request open for it.
    const away = () => new Response(new ReadableStream({ cancel: () => void dropped++ }), { status: 503 })
    const { live, log } = connection([stream(': hi\n\n', true), away, away, stream(': hi\n\n', false)])
    live.start()
    await vi.advanceTimersByTimeAsync(2400)
    expect(log).toEqual(['up', 'open'])
    await vi.advanceTimersByTimeAsync(200)
    expect(log).toEqual(['up', 'open', 'down'])
    await vi.advanceTimersByTimeAsync(4500)
    expect(log).toEqual(['up', 'open', 'down', 'up', 'open'])
    expect(dropped).toBe(2)
    live.stop()
  })
  it('gives up a silent stream and opens a new one', async () => {
    vi.useFakeTimers()
    const { live, log, calls } = connection([stream(': hi\n\n', false)])
    live.start()
    await vi.advanceTimersByTimeAsync(10)
    await vi.advanceTimersByTimeAsync(6100)
    expect(log).toEqual(['up', 'open', 'up', 'open'])
    live.stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls()).toBe(2)
  })
  it('says so when the server has no room for one more stream, and gets in when a tab closes', async () => {
    vi.useFakeTimers()
    const { live, log } = connection([() => new Response(null, { status: 429 }), stream(': hi\n\n', false)])
    live.start()
    await vi.advanceTimersByTimeAsync(10)
    expect(log).toEqual(['crowded', 'down'])
    await vi.advanceTimersByTimeAsync(1000)
    expect(log.slice(2)).toEqual(['up', 'open'])
    live.stop()
  })
  it('stops for good on 401', async () => {
    vi.useFakeTimers()
    const { live, log, calls } = connection([() => new Response(null, { status: 401 })])
    live.start()
    await vi.advanceTimersByTimeAsync(60_000)
    expect([log, calls()]).toEqual([['unauthorized'], 1])
  })
})
