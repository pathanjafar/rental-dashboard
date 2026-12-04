import type { ApiErrorBody, AuthTokensDto } from '@rental/shared'
import Constants from 'expo-constants'
import { File, Paths } from 'expo-file-system'
import * as SecureStore from 'expo-secure-store'

/**
 * Where the API lives. Set EXPO_PUBLIC_API_URL when starting Expo, e.g.
 *   EXPO_PUBLIC_API_URL=http://192.168.1.20:4100/api/v1 pnpm start
 * The fallback in app.json (10.0.2.2) is how the Android emulator reaches the host machine.
 */
export const API_URL: string =
  process.env.EXPO_PUBLIC_API_URL ?? (Constants.expoConfig?.extra as { apiUrl?: string } | undefined)?.apiUrl ?? 'http://localhost:4100/api/v1'

const REFRESH_KEY = 'rental.refreshToken'

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/** Access token in memory only; the refresh token in the device keystore (Keychain / Keystore). */
let accessToken: string | null = null
let onSessionLost: (() => void) | null = null

export const setSessionLostHandler = (handler: (() => void) | null) => {
  onSessionLost = handler
}

export async function storeSession(session: AuthTokensDto): Promise<void> {
  accessToken = session.accessToken
  if (session.refreshToken) await SecureStore.setItemAsync(REFRESH_KEY, session.refreshToken)
}

export async function clearSession(): Promise<void> {
  accessToken = null
  await SecureStore.deleteItemAsync(REFRESH_KEY)
}

let refreshing: Promise<AuthTokensDto | null> | null = null

/** A refresh token works once, so concurrent callers share one refresh. */
export function refreshSession(): Promise<AuthTokensDto | null> {
  refreshing ??= (async () => {
    try {
      const refreshToken = await SecureStore.getItemAsync(REFRESH_KEY)
      if (!refreshToken) return null
      const res = await fetch(`${API_URL}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      })
      if (!res.ok) {
        if (res.status === 401) await clearSession()
        return null
      }
      const session = (await res.json()) as AuthTokensDto
      await storeSession(session)
      return session
    } catch {
      return null
    } finally {
      refreshing = null
    }
  })()
  return refreshing
}

type Query = Record<string, string | number | boolean | null | undefined>

function url(path: string, query?: Query): string {
  const parts = Object.entries(query ?? {})
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
  return `${API_URL}${path}${parts.length ? `?${parts.join('&')}` : ''}`
}

interface Options {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  body?: unknown
  query?: Query
  headers?: Record<string, string>
}

async function send(path: string, options: Options): Promise<Response> {
  const headers: Record<string, string> = { ...options.headers }
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  try {
    return await fetch(url(path, options.query), {
      method: options.method ?? 'GET',
      headers,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    })
  } catch {
    throw new ApiError(0, 'NETWORK', 'Could not reach the server. Check your connection and try again')
  }
}

export async function api<T>(path: string, options: Options = {}): Promise<T> {
  let res = await send(path, options)
  if (res.status === 401 && !path.startsWith('/auth/login')) {
    if (await refreshSession()) res = await send(path, options)
    else onSessionLost?.()
  }
  if (!res.ok) {
    let body: ApiErrorBody | null = null
    try {
      body = (await res.json()) as ApiErrorBody
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, body?.error.code ?? 'UNKNOWN', body?.error.message ?? `Request failed (${res.status})`, body?.error.details)
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

/** Downloads a report into the cache with the caller's credentials and returns its file URI. */
export async function downloadToCache(path: string, fileName: string, query?: Query): Promise<string> {
  if (!accessToken) await refreshSession()
  const destination = new File(Paths.cache, fileName)
  if (destination.exists) destination.delete()
  const task = File.createDownloadTask(url(path, query), destination, { headers: { Authorization: `Bearer ${accessToken ?? ''}` } })
  const file = await task.downloadAsync()
  if (!file) throw new ApiError(0, 'DOWNLOAD_FAILED', 'The file could not be downloaded')
  return file.uri
}

/** One key per user action: a retried or double-tapped save cannot create two payments. */
export function newIdempotencyKey(): string {
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong'
}
