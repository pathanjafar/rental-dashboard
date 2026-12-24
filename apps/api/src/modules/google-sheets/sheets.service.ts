import type { GoogleSheetsConfigInput, GoogleSheetsStatusDto } from '@rental/shared'
import { env } from '../../config/env'
import type { AuthContext } from '../../lib/auth-context'
import { getToday, now } from '../../lib/clock'
import { AppError, badRequest } from '../../lib/errors'
import type { RequestMeta } from '../../lib/http'
import { logger } from '../../lib/logger'
import { prisma } from '../../lib/prisma'
import { recordAudit } from '../audit/audit.service'
import { ensureObligationsGenerated } from '../rent/obligations.core'
import { getSettings } from '../settings/settings.service'
import { GoogleSheetsClient, readServiceAccountKey, type SheetsClient } from './sheets.client'
import { TAB_TITLES, buildTabs } from './sheets.tables'

export const SYNC_INTERVAL_MINUTES = 15
const STATE_KEY = 'googleSheets'

/** Kept in the settings table under its own key; not part of the general settings. */
interface SheetState {
  spreadsheetId: string | null
  spreadsheetTitle: string | null
  enabled: boolean
  lastSyncedAt: string | null
  lastError: string | null
  lastErrorAt: string | null
  rowCounts: Record<string, number> | null
}

const EMPTY: SheetState = { spreadsheetId: null, spreadsheetTitle: null, enabled: false, lastSyncedAt: null, lastError: null, lastErrorAt: null, rowCounts: null }

// ───────────────────────── Client ─────────────────────────

let clientOverride: SheetsClient | null | undefined
let cachedClient: SheetsClient | null | undefined

/** Tests supply a fake client; `undefined` restores the real one. */
export function setSheetsClientForTests(client: SheetsClient | null | undefined): void {
  clientOverride = client
}

function client(): SheetsClient | null {
  if (clientOverride !== undefined) return clientOverride
  if (cachedClient === undefined) {
    const key = readServiceAccountKey(env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE, env.GOOGLE_SERVICE_ACCOUNT_JSON)
    cachedClient = key ? new GoogleSheetsClient(key) : null
  }
  return cachedClient
}

function requireClient(): SheetsClient {
  const c = client()
  if (!c) {
    throw new AppError(409, 'GOOGLE_NOT_CONFIGURED', 'Google Sheets is not set up on the server yet. Add a service account key (see docs/GOOGLE_SHEETS.md)')
  }
  return c
}

// ───────────────────────── State ─────────────────────────

async function readState(): Promise<SheetState> {
  const row = await prisma.setting.findUnique({ where: { key: STATE_KEY } })
  return { ...EMPTY, ...((row?.value as Partial<SheetState> | undefined) ?? {}) }
}

async function writeState(patch: Partial<SheetState>, actorId: string | null): Promise<SheetState> {
  const next = { ...(await readState()), ...patch }
  const value = JSON.parse(JSON.stringify(next))
  await prisma.setting.upsert({ where: { key: STATE_KEY }, create: { key: STATE_KEY, value, updatedById: actorId }, update: { value, updatedById: actorId } })
  return next
}

let syncing = false

function toDto(state: SheetState): GoogleSheetsStatusDto {
  let email: string | null = null
  try {
    email = client()?.serviceAccountEmail ?? null
  } catch {
    email = null
  }
  return {
    available: email !== null,
    serviceAccountEmail: email,
    spreadsheetId: state.spreadsheetId,
    spreadsheetUrl: state.spreadsheetId ? `https://docs.google.com/spreadsheets/d/${state.spreadsheetId}/edit` : null,
    spreadsheetTitle: state.spreadsheetTitle,
    enabled: state.enabled,
    syncing,
    lastSyncedAt: state.lastSyncedAt,
    lastError: state.lastError,
    lastErrorAt: state.lastErrorAt,
    rowCounts: state.rowCounts,
    intervalMinutes: SYNC_INTERVAL_MINUTES,
  }
}

export async function getStatus(): Promise<GoogleSheetsStatusDto> {
  return toDto(await readState())
}

/** Connects a spreadsheet. Checks the app can actually open it before saving. */
export async function configure(input: GoogleSheetsConfigInput, auth: AuthContext, meta: RequestMeta): Promise<GoogleSheetsStatusDto> {
  const sheets = requireClient()
  const before = await readState()
  const { title } = await sheets.describe(input.spreadsheet)
  const changedSheet = before.spreadsheetId !== input.spreadsheet
  const state = await writeState(
    {
      spreadsheetId: input.spreadsheet,
      spreadsheetTitle: title,
      enabled: input.enabled,
      ...(changedSheet ? { lastSyncedAt: null, rowCounts: null, lastError: null, lastErrorAt: null } : {}),
    },
    auth.userId,
  )
  await recordAudit(prisma, {
    actorId: auth.userId,
    action: 'integration.google_sheets_configured',
    entityType: 'settings',
    before: { spreadsheetId: before.spreadsheetId, enabled: before.enabled },
    after: { spreadsheetId: state.spreadsheetId, spreadsheetTitle: title, enabled: state.enabled },
    meta,
  })
  return toDto(state)
}

export async function disconnect(auth: AuthContext, meta: RequestMeta): Promise<GoogleSheetsStatusDto> {
  const before = await readState()
  const state = await writeState({ ...EMPTY }, auth.userId)
  await recordAudit(prisma, {
    actorId: auth.userId,
    action: 'integration.google_sheets_disconnected',
    entityType: 'settings',
    before: { spreadsheetId: before.spreadsheetId },
    meta,
  })
  return toDto(state)
}

// ───────────────────────── Sync ─────────────────────────

/**
 * Rewrites the app's tabs in the sheet with the current books. One-way: nothing
 * is ever read back from the sheet. Only the app's own tabs are touched.
 */
export async function syncNow(actorId: string | null): Promise<GoogleSheetsStatusDto> {
  const sheets = requireClient()
  const state = await readState()
  if (!state.spreadsheetId) throw badRequest('SHEET_NOT_CONNECTED', 'Connect a Google Sheet first')
  if (syncing) throw new AppError(409, 'SYNC_IN_PROGRESS', 'A sync is already running')

  syncing = true
  const startedAt = now()
  try {
    await ensureObligationsGenerated()
    const [today, settings] = await Promise.all([getToday(), getSettings()])
    const tabs = await buildTabs(today, settings.currency, startedAt)

    const { title, tabs: existing } = await sheets.describe(state.spreadsheetId)
    await sheets.addTabs(state.spreadsheetId, TAB_TITLES.filter((t) => !existing.includes(t)))
    await sheets.replaceTabs(state.spreadsheetId, tabs)

    const rowCounts = Object.fromEntries(tabs.filter((t) => t.title !== 'Summary').map((t) => [t.title, t.rows.length - 1]))
    const next = await writeState({ spreadsheetTitle: title, lastSyncedAt: startedAt.toISOString(), lastError: null, lastErrorAt: null, rowCounts }, actorId)
    if (actorId) {
      await recordAudit(prisma, { actorId, action: 'integration.google_sheets_synced', entityType: 'settings', after: { rowCounts } })
    }
    // The work is done; report it as finished rather than waiting for `finally`.
    syncing = false
    return toDto(next)
  } catch (err) {
    const message = err instanceof AppError ? err.message : 'The sync failed unexpectedly. Try again in a few minutes'
    if (!(err instanceof AppError)) logger.error({ err }, 'google sheets sync failed')
    await writeState({ lastError: message, lastErrorAt: now().toISOString() }, actorId)
    throw err
  } finally {
    syncing = false
  }
}

/** Called by the server's timer. Quietly does nothing unless a sheet is connected and auto-sync is on. */
export async function scheduledSync(): Promise<boolean> {
  if (!client()) return false
  const state = await readState()
  if (!state.enabled || !state.spreadsheetId || syncing) return false
  const due = !state.lastSyncedAt || Date.parse(state.lastSyncedAt) <= now().getTime() - (SYNC_INTERVAL_MINUTES - 1) * 60_000
  if (!due) return false
  try {
    await syncNow(null)
    return true
  } catch {
    return false // already recorded in the state for the owner to see
  }
}
