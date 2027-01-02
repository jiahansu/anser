/** fetch wrapper: JSON in and out (a `Blob` goes as it is), the CSRF header, and one error type with a text to show. */
import { refusalText } from '../i18n/errors.ts'

/** `message`: the server's own sentence, empty when it sent none. What a person reads is `errorText()`. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  /** The error object as sent: the facts that the page words the code with. */
  readonly detail: Record<string, unknown>
  constructor(status: number, code: string, message: string, detail: Record<string, unknown> = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.detail = detail
  }
}

let onUnauthorized: () => void = () => {}
export function setUnauthorizedHandler(handler: () => void): void {
  onUnauthorized = handler
}
/** 403 ACCOUNT_*: an admin changed this account while it was in use. */
let onAccountChanged: () => void = () => {}
export function setAccountHandler(handler: () => void): void {
  onAccountChanged = handler
}
/** 404 GROUP_NOT_FOUND to something asked of a group: deleted, or not for this account (any more). `GET` of the group says which. */
let onGroupMissing: (gid: string) => void = () => {}
export function setGroupHandler(handler: (gid: string) => void): void {
  onGroupMissing = handler
}

export type Query = Record<string, string | number | null | undefined>

export function withQuery(path: string, query?: Query): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== null && value !== undefined && value !== '') params.set(key, String(value))
  }
  const text = params.toString()
  return text ? `${path}?${text}` : path
}

function parsed(text: string): unknown {
  try {
    return text ? JSON.parse(text) : undefined
  } catch {
    return undefined
  }
}

/** An answer that is no success, whoever wrote its body. */
export function refusal(status: number, body: string): ApiError {
  const error = (parsed(body) as { error?: { code?: string; message?: string } } | undefined)?.error
  return new ApiError(status, error?.code ?? `HTTP_${status}`, error?.message ?? '', { ...error })
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (method !== 'GET') headers['X-Anser'] = '1'
  const raw = body instanceof Blob
  // The browser names the type of a Blob itself.
  if (body !== undefined && !raw) headers['Content-Type'] = 'application/json'
  let response: Response
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      ...(body === undefined ? {} : { body: raw ? body : JSON.stringify(body) }),
    })
  } catch {
    throw new ApiError(0, 'NETWORK', '')
  }
  const text = await response.text()
  if (!response.ok) {
    const error = refusal(response.status, text)
    if (response.status === 401 && !path.startsWith('/auth/')) onUnauthorized()
    if (response.status === 403 && error.code.startsWith('ACCOUNT_')) onAccountChanged()
    const gid = error.code === 'GROUP_NOT_FOUND' && !(method === 'GET' && /^\/groups\/[^/?]+$/.test(path)) && /^\/groups\/([^/?]+)/.exec(path)?.[1]
    if (gid) onGroupMissing(decodeURIComponent(gid))
    throw error
  }
  return parsed(text) as T
}

export const http = {
  get: <T>(path: string, query?: Query) => request<T>('GET', withQuery(path, query)),
  post: <T = void>(path: string, body?: unknown) => request<T>('POST', path, body),
  patch: <T = void>(path: string, body: unknown) => request<T>('PATCH', path, body),
  put: <T = void>(path: string, body: unknown) => request<T>('PUT', path, body),
  delete: <T = void>(path: string, query?: Query) => request<T>('DELETE', withQuery(path, query)),
}

/** A failure in the page's language: a refusal by its code and facts, anything else as the general sentence. Read
    while rendering or in a `computed` it follows a change of language. */
export function errorText(error: unknown): string {
  return error instanceof ApiError ? refusalText(error.code, error.detail, error.message) : refusalText('')
}
