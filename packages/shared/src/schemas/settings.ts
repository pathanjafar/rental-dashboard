import { z } from 'zod'
import { CURRENCY_CODES } from '../currency'
import { isValidTimeZone } from '../local-date'

export const settingsSchema = z.object({
  /** IANA timezone that decides what "today" is for due dates and overdue rent. */
  businessTimezone: z.string().refine(isValidTimeZone, { message: 'Unknown timezone' }),
  /** Display only: changing it does not convert any amount. */
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .pipe(z.enum(CURRENCY_CODES, { message: 'Choose one of the supported currencies' })),
  /** Pre-filled on new leases; each lease keeps its own value. */
  defaultGraceDays: z.number().int().min(0).max(60),
  /** How many days ahead rent obligations are generated. */
  generationHorizonDays: z.number().int().min(7).max(400),
})
export type Settings = z.infer<typeof settingsSchema>
export type SettingKey = keyof Settings

export const updateSettingsSchema = settingsSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Provide at least one setting to update' })
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>

export const auditLogQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
  entityType: z.string().trim().max(60).optional(),
  entityId: z.string().trim().max(60).optional(),
  actorId: z.uuid().optional(),
  action: z.string().trim().max(80).optional(),
  /** Inclusive ISO timestamps. */
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
})
export type AuditLogQuery = z.infer<typeof auditLogQuerySchema>

export interface AuditLogDto {
  id: string
  action: string
  entityType: string
  entityId: string | null
  actor: { id: string; name: string; email: string } | null
  before: unknown
  after: unknown
  ip: string | null
  requestId: string | null
  createdAt: string
}

// ───────────── Google Sheets mirror ─────────────

/** Accepts the sheet's full link or just its ID, and returns the ID. */
export function extractSpreadsheetId(input: string): string | null {
  const text = input.trim()
  const fromUrl = /\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/.exec(text)?.[1]
  if (fromUrl) return fromUrl
  return /^[A-Za-z0-9_-]{20,}$/.test(text) ? text : null
}

export const googleSheetsConfigSchema = z.object({
  spreadsheet: z
    .string()
    .trim()
    .max(300)
    .transform((v, ctx) => {
      const id = extractSpreadsheetId(v)
      if (!id) {
        ctx.addIssue({ code: 'custom', message: 'Paste the link of a Google Sheet (docs.google.com/spreadsheets/d/…)' })
        return z.NEVER
      }
      return id
    }),
  /** Mirror automatically every 15 minutes. */
  enabled: z.boolean(),
})
export type GoogleSheetsConfigInput = z.infer<typeof googleSheetsConfigSchema>

export interface GoogleSheetsStatusDto {
  /** A service account key is installed on the server. */
  available: boolean
  /** Share the sheet with this address as an Editor. Null when no key is installed. */
  serviceAccountEmail: string | null
  spreadsheetId: string | null
  spreadsheetUrl: string | null
  spreadsheetTitle: string | null
  enabled: boolean
  syncing: boolean
  lastSyncedAt: string | null
  lastError: string | null
  lastErrorAt: string | null
  /** Rows written to each tab in the last successful sync (header excluded). */
  rowCounts: Record<string, number> | null
  intervalMinutes: number
}

// ───────────────────────── Database backups ─────────────────────────

/** One stored database backup (a pg_dump custom-format file). */
export interface BackupFileDto {
  /** File name, e.g. "rental_2026-12-04_020000.dump". Used to download it. */
  name: string
  sizeBytes: number
  createdAt: string
}

export interface BackupStatusDto {
  /** Nightly backups are switched on (BACKUP_ENABLED on the server). */
  enabled: boolean
  /** Where backups are kept: this server's disk, or an S3-compatible bucket. */
  storage: 'local' | 's3'
  keepDays: number
  running: boolean
  lastRunAt: string | null
  lastSuccessAt: string | null
  lastError: string | null
  lastErrorAt: string | null
  /** Newest first. */
  files: BackupFileDto[]
}

/** Backup file names the server creates; anything else is refused. */
export const BACKUP_FILE_NAME = /^rental_\d{4}-\d{2}-\d{2}_\d{6}\.dump$/
