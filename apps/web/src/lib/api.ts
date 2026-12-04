import type { ApiErrorBody, AuthTokensDto } from '@rental/shared'

const BASE = '/api/v1'

/** A failed API call, carrying the server's own code and message. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly requestId?: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/**
 * The access token lives only in this variable — never in localStorage, where any
 * script on the page could read it. A page reload gets a fresh one through the
 * httpOnly refresh cookie.
 */
let accessToken: string | null = null
let onSessionLost: (() => void) | null = null

export const setAccessToken = (token: string | null): void => {
  accessToken = token
}
export const setSessionLostHandler = (handler: (() => void) | null): void => {
  onSessionLost = handler
}

type Query = Record<string, string | number | boolean | null | undefined>

export function buildUrl(path: string, query?: Query): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value))
  }
  const qs = params.toString()
  return `${BASE}${path}${qs ? `?${qs}` : ''}`
}

async function toError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as ApiErrorBody
    return new ApiError(res.status, body.error.code, body.error.message, body.error.details, body.error.requestId)
  } catch {
    return new ApiError(res.status, 'UNKNOWN', res.status >= 500 ? 'The server had a problem. Try again in a moment' : `Request failed (${res.status})`)
  }
}

let refreshing: Promise<AuthTokensDto | null> | null = null

/**
 * Trades the refresh cookie for a new access token. A refresh token works only
 * once, so every caller that needs one while a refresh is under way shares the
 * same request instead of starting another.
 */
export function refreshSession(): Promise<AuthTokensDto | null> {
  refreshing ??= (async () => {
    try {
      const res = await fetch(`${BASE}/auth/refresh`, { method: 'POST', credentials: 'include' })
      if (!res.ok) return null
      const session = (await res.json()) as AuthTokensDto
      accessToken = session.accessToken
      return session
    } catch {
      return null
    } finally {
      refreshing = null
    }
  })()
  return refreshing
}

interface Options {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  body?: unknown
  query?: Query
  headers?: Record<string, string>
  /** multipart upload; `body` is ignored */
  form?: FormData
}

async function send(path: string, options: Options): Promise<Response> {
  const headers: Record<string, string> = { ...options.headers }
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  let body: BodyInit | undefined
  if (options.form) body = options.form
  else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  try {
    return await fetch(buildUrl(path, options.query), { method: options.method ?? 'GET', headers, credentials: 'include', ...(body !== undefined ? { body } : {}) })
  } catch {
    throw new ApiError(0, 'NETWORK', 'Could not reach the server. Check your connection and try again')
  }
}

/** Sends a request; if the access token has expired, renews it once and retries. */
async function request(path: string, options: Options): Promise<Response> {
  let res = await send(path, options)
  if (res.status === 401 && !path.startsWith('/auth/login')) {
    const renewed = await refreshSession()
    if (renewed) res = await send(path, options)
    else onSessionLost?.()
  }
  if (!res.ok) throw await toError(res)
  return res
}

export async function api<T>(path: string, options: Options = {}): Promise<T> {
  const res = await request(path, options)
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

/** Fetches a file with the caller's credentials and hands it to the browser as a download. */
export async function download(path: string, query?: Query): Promise<void> {
  const res = await request(path, query ? { query } : {})
  const blob = await res.blob()
  const disposition = res.headers.get('content-disposition') ?? ''
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1]
  const plain = /filename="([^"]+)"/i.exec(disposition)?.[1]
  const name = utf8 ? decodeURIComponent(utf8) : (plain ?? 'download')

  const href = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = href
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(href), 10_000)
}

/** One key per user action: a retried or double-clicked submit cannot create two payments. */
export const newIdempotencyKey = (): string => crypto.randomUUID()

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message
  if (err instanceof Error) return err.message
  return 'Something went wrong'
}

/** Field-level messages from a 400 VALIDATION_ERROR, keyed by field path. */
export function fieldErrors(err: unknown): Record<string, string> {
  if (!(err instanceof ApiError) || err.code !== 'VALIDATION_ERROR' || !Array.isArray(err.details)) return {}
  const out: Record<string, string> = {}
  for (const item of err.details as { path: string; message: string }[]) {
    if (!(item.path in out)) out[item.path] = item.message
  }
  return out
}
