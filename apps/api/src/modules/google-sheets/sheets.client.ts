/**
 * A minimal Google Sheets client for a service account. Talks to Google's REST
 * API directly with fetch; the service account's token is a signed JWT exchanged
 * at Google's token endpoint (the standard "JWT bearer" flow).
 *
 * Credentials come from a server-side secret file or environment variable.
 * Only the account email is exposed to the owner.
 */
import { readFileSync } from 'node:fs'
import { SignJWT, importPKCS8 } from 'jose'
import { AppError } from '../../lib/errors'

export type Cell = string | number | null

export interface SheetsClient {
  /** The address the owner must share their spreadsheet with. */
  readonly serviceAccountEmail: string
  /** Title of the spreadsheet and the titles of its tabs. */
  describe(spreadsheetId: string): Promise<{ title: string; tabs: string[] }>
  addTabs(spreadsheetId: string, titles: string[]): Promise<void>
  /** Clears each tab completely and writes the given rows from A1. */
  replaceTabs(spreadsheetId: string, tabs: { title: string; rows: Cell[][] }[]): Promise<void>
}

interface ServiceAccountKey {
  client_email: string
  private_key: string
  token_uri?: string
}

const SCOPE = 'https://www.googleapis.com/auth/spreadsheets'
const API = 'https://sheets.googleapis.com/v4/spreadsheets'
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token'

export function readServiceAccountKey(path?: string, json?: string): ServiceAccountKey | null {
  if (!path && !json) return null
  let parsed: unknown
  try {
    // Keep existing file-based installations on their original account.
    parsed = JSON.parse(path ? readFileSync(path, 'utf8') : json!)
  } catch {
    // JSON parser errors may contain parts of the private key.
    const setting = path ? 'GOOGLE_SERVICE_ACCOUNT_KEY_FILE' : 'GOOGLE_SERVICE_ACCOUNT_JSON'
    throw new AppError(500, 'GOOGLE_KEY_UNREADABLE', 'Unable to read the Google service account. Check ' + setting)
  }
  const key = parsed as Partial<ServiceAccountKey> | null
  if (typeof key?.client_email !== 'string' || !key.client_email.trim() || typeof key.private_key !== 'string' || !key.private_key.trim()) {
    throw new AppError(500, 'GOOGLE_KEY_INVALID', 'A Google service account needs client_email and private_key')
  }
  return { client_email: key.client_email, private_key: key.private_key }
}

/** Quotes a tab title for A1 notation: 'Rent due'!A1 */
const a1 = (title: string): string => `'${title.replace(/'/g, "''")}'`

export class GoogleSheetsClient implements SheetsClient {
  readonly serviceAccountEmail: string
  private token: { value: string; expiresAt: number } | null = null

  constructor(
    private readonly key: ServiceAccountKey,
    private readonly http: typeof fetch = fetch,
  ) {
    this.serviceAccountEmail = key.client_email
  }

  /** An access token, reused until a minute before it expires. */
  async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt - 60_000 > Date.now()) return this.token.value
    const tokenUri = this.key.token_uri ?? DEFAULT_TOKEN_URI
    const assertion = await new SignJWT({ scope: SCOPE })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(this.key.client_email)
      .setAudience(tokenUri)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(await importPKCS8(this.key.private_key, 'RS256'))

    const res = await this.http(tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
    })
    if (!res.ok) {
      throw new AppError(502, 'GOOGLE_AUTH_FAILED', 'Google refused the service account key. Check that the key is current and the Sheets API is enabled for its project')
    }
    const body = (await res.json()) as { access_token: string; expires_in: number }
    this.token = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 }
    return body.access_token
  }

  private async call<T>(url: string, init: RequestInit = {}): Promise<T> {
    const res = await this.http(url, {
      ...init,
      headers: { Authorization: `Bearer ${await this.accessToken()}`, 'Content-Type': 'application/json', ...init.headers },
    })
    if (res.ok) return (await res.json()) as T
    if (res.status === 404) throw new AppError(400, 'SHEET_NOT_FOUND', 'No Google Sheet was found with that link or ID')
    if (res.status === 403) {
      throw new AppError(400, 'SHEET_NOT_SHARED', `The sheet is not shared with the app. In Google Sheets, click Share and add ${this.serviceAccountEmail} as an Editor`)
    }
    let detail = ''
    try {
      detail = ((await res.json()) as { error?: { message?: string } }).error?.message ?? ''
    } catch {
      /* not JSON */
    }
    throw new AppError(502, 'GOOGLE_SHEETS_ERROR', `Google Sheets returned an error (${res.status})${detail ? `: ${detail}` : ''}`)
  }

  async describe(spreadsheetId: string): Promise<{ title: string; tabs: string[] }> {
    const body = await this.call<{ properties: { title: string }; sheets: { properties: { title: string } }[] }>(
      `${API}/${encodeURIComponent(spreadsheetId)}?fields=properties.title,sheets.properties.title`,
    )
    return { title: body.properties.title, tabs: body.sheets.map((s) => s.properties.title) }
  }

  async addTabs(spreadsheetId: string, titles: string[]): Promise<void> {
    if (titles.length === 0) return
    await this.call(`${API}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
      method: 'POST',
      body: JSON.stringify({
        requests: titles.map((title) => ({ addSheet: { properties: { title, gridProperties: { frozenRowCount: 1 } } } })),
      }),
    })
  }

  async replaceTabs(spreadsheetId: string, tabs: { title: string; rows: Cell[][] }[]): Promise<void> {
    const id = encodeURIComponent(spreadsheetId)
    await this.call(`${API}/${id}/values:batchClear`, { method: 'POST', body: JSON.stringify({ ranges: tabs.map((t) => a1(t.title)) }) })
    await this.call(`${API}/${id}/values:batchUpdate`, {
      method: 'POST',
      // RAW: values are stored exactly as sent. Nothing a tenant typed can become a formula.
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data: tabs.map((t) => ({ range: `${a1(t.title)}!A1`, values: t.rows.map((row) => row.map((cell) => cell ?? '')) })),
      }),
    })
  }
}
