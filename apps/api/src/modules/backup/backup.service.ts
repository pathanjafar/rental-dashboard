import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { BACKUP_FILE_NAME, type BackupFileDto, type BackupStatusDto } from '@rental/shared'
import { env } from '../../config/env'
import { now } from '../../lib/clock'
import { parseDatabaseUrl } from '../../lib/database'
import { AppError, badRequest, notFound } from '../../lib/errors'
import type { RequestMeta } from '../../lib/http'
import { logger } from '../../lib/logger'
import { prisma } from '../../lib/prisma'
import { StorageNotFoundError, storage as defaultStorage, type StorageProvider } from '../../lib/storage'
import { recordAudit } from '../audit/audit.service'
import { getSettings } from '../settings/settings.service'

const PREFIX = 'backups/'
const STATE_KEY = 'backup'
/** Local hour (business timezone) from which the nightly backup may run. */
const NIGHTLY_HOUR = 2
/** After a failure, wait this long before the timer tries again. */
const RETRY_AFTER_MINUTES = 60
const DUMP_TIMEOUT_MS = 10 * 60 * 1000
/** Enough for any realistic database of this app; stops a runaway process filling memory. */
const MAX_DUMP_BYTES = 1024 * 1024 * 1024
/** Extensions the migrations create; the lease-overlap rule needs btree_gist. */
const REQUIRED_EXTENSIONS = ['btree_gist']

interface BackupState {
  lastRunAt: string | null
  lastSuccessAt: string | null
  lastError: string | null
  lastErrorAt: string | null
}

const EMPTY: BackupState = { lastRunAt: null, lastSuccessAt: null, lastError: null, lastErrorAt: null }

// ───────────────────────── Seams for tests ─────────────────────────

export type Dumper = () => Promise<Buffer>

let dumperOverride: Dumper | undefined
let storageOverride: StorageProvider | undefined
let enabledOverride: boolean | undefined

/** Tests replace pg_dump, the store, or the on/off switch. `undefined` restores the real one. */
export function setBackupDepsForTests(deps: { dumper?: Dumper; storage?: StorageProvider; enabled?: boolean }): void {
  dumperOverride = deps.dumper
  storageOverride = deps.storage
  enabledOverride = deps.enabled
}

const store = (): StorageProvider => storageOverride ?? defaultStorage
const dumper = (): Dumper => dumperOverride ?? pgDump
const isEnabled = (): boolean => enabledOverride ?? env.BACKUP_ENABLED

// ───────────────────────── pg_dump ─────────────────────────

/**
 * Dumps the app's schema in pg_dump's custom format (compressed; restore with
 * pg_restore). Connection details go to pg_dump through PG* environment
 * variables, so the password never appears in a process listing.
 */
export async function pgDump(): Promise<Buffer> {
  const target = parseDatabaseUrl(env.DATABASE_URL)
  const extensions = await extensionsToDump(target.schema)
  const childEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    PGHOST: target.host,
    PGPORT: String(target.port),
    PGUSER: target.user,
    PGPASSWORD: target.password,
    PGDATABASE: target.database,
    PGCONNECT_TIMEOUT: '20',
    PGSSLMODE: env.DATABASE_SSL === 'disable' ? 'prefer' : env.DATABASE_SSL === 'require' ? 'require' : 'verify-full',
  }

  let certDir: string | undefined
  if (env.DATABASE_SSL === 'verify' && env.DATABASE_CA_CERT) {
    certDir = await mkdtemp(path.join(tmpdir(), 'rental-ca-'))
    childEnv.PGSSLROOTCERT = path.join(certDir, 'ca.pem')
    await writeFile(childEnv.PGSSLROOTCERT, env.DATABASE_CA_CERT, { mode: 0o600 })
  }

  try {
    return await new Promise<Buffer>((resolve, reject) => {
      const args = ['--format=custom', '--no-owner', '--no-privileges', `--schema=${target.schema}`, ...extensions.map((e) => `--extension=${e}`)]
      const child = spawn(env.PG_DUMP_PATH, args, {
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: DUMP_TIMEOUT_MS,
        windowsHide: true,
      })
      const chunks: Buffer[] = []
      let size = 0
      let stderr = ''
      child.stdout.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_DUMP_BYTES) child.kill()
        else chunks.push(chunk)
      })
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < 4000) stderr += chunk.toString('utf8')
      })
      child.on('error', (err: NodeJS.ErrnoException) => {
        reject(err.code === 'ENOENT' ? new AppError(500, 'PG_DUMP_MISSING', `pg_dump was not found on the server (PG_DUMP_PATH=${env.PG_DUMP_PATH})`) : err)
      })
      child.on('close', (code, signal) => {
        if (code === 0) return resolve(Buffer.concat(chunks))
        if (size > MAX_DUMP_BYTES) return reject(new Error('pg_dump output exceeded the size limit'))
        const detail = stderr.trim().split('\n').slice(-3).join(' ').replaceAll(target.password || '\u0000', '***')
        reject(new Error(`pg_dump failed (${signal ?? `exit ${code}`}): ${detail || 'no details'}`))
      })
    })
  } finally {
    if (certDir) await rm(certDir, { recursive: true, force: true })
  }
}

/**
 * `pg_dump --schema` leaves extensions out, and without btree_gist a restore
 * loses the rule that stops two leases overlapping on one unit. So name them:
 * every extension installed in the app's schema, plus the ones it needs.
 */
async function extensionsToDump(schema: string): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ extname: string }[]>`
    SELECT e.extname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
    WHERE n.nspname = ${schema} OR e.extname = ANY(${REQUIRED_EXTENSIONS})`
  return rows.map((r) => r.extname).sort()
}

// ───────────────────────── State ─────────────────────────

async function readState(): Promise<BackupState> {
  const row = await prisma.setting.findUnique({ where: { key: STATE_KEY } })
  return { ...EMPTY, ...((row?.value as Partial<BackupState> | undefined) ?? {}) }
}

async function writeState(patch: Partial<BackupState>, actorId: string | null): Promise<BackupState> {
  const next = { ...(await readState()), ...patch }
  const value = JSON.parse(JSON.stringify(next))
  await prisma.setting.upsert({ where: { key: STATE_KEY }, create: { key: STATE_KEY, value, updatedById: actorId }, update: { value, updatedById: actorId } })
  return next
}

let running = false

// ───────────────────────── Files ─────────────────────────

const pad = (n: number, width = 2) => String(n).padStart(width, '0')

/** rental_YYYY-MM-DD_HHmmss.dump, in UTC so names sort by time. */
export function backupFileName(at: Date): string {
  return `rental_${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}_${pad(at.getUTCHours())}${pad(at.getUTCMinutes())}${pad(at.getUTCSeconds())}.dump`
}

function createdAtOf(name: string): Date | null {
  const m = /^rental_(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})\.dump$/.exec(name)
  return m ? new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!)) : null
}

async function listBackups(): Promise<BackupFileDto[]> {
  const objects = await store().list(PREFIX)
  const files: BackupFileDto[] = []
  for (const o of objects) {
    const name = o.key.slice(PREFIX.length)
    const createdAt = createdAtOf(name)
    if (BACKUP_FILE_NAME.test(name) && createdAt) files.push({ name, sizeBytes: o.size, createdAt: createdAt.toISOString() })
  }
  return files.sort((a, b) => b.name.localeCompare(a.name))
}

/** Removes backups older than BACKUP_KEEP_DAYS. The newest one is always kept. */
async function prune(): Promise<number> {
  const cutoff = now().getTime() - env.BACKUP_KEEP_DAYS * 24 * 60 * 60 * 1000
  const [, ...older] = await listBackups()
  let removed = 0
  for (const file of older) {
    if (Date.parse(file.createdAt) < cutoff) {
      await store().remove(PREFIX + file.name)
      removed++
    }
  }
  return removed
}

// ───────────────────────── Public ─────────────────────────

export async function getStatus(): Promise<BackupStatusDto> {
  const [state, files] = await Promise.all([readState(), listBackups()])
  return { enabled: isEnabled(), storage: store().kind, keepDays: env.BACKUP_KEEP_DAYS, running, ...state, files }
}

/** Dumps the database, stores the file, removes expired ones. */
export async function runBackup(actorId: string | null, meta?: RequestMeta): Promise<BackupStatusDto> {
  if (running) throw new AppError(409, 'BACKUP_IN_PROGRESS', 'A backup is already running')
  running = true
  const startedAt = now()
  await writeState({ lastRunAt: startedAt.toISOString() }, actorId)
  try {
    const data = await dumper()()
    if (data.length === 0) throw new Error('pg_dump produced an empty file')
    const name = backupFileName(startedAt)
    await store().put(PREFIX + name, data, 'application/octet-stream')
    const removed = await prune()
    await writeState({ lastSuccessAt: now().toISOString(), lastError: null, lastErrorAt: null }, actorId)
    await recordAudit(prisma, { actorId, action: 'backup.created', entityType: 'settings', after: { name, sizeBytes: data.length, removed }, meta })
    logger.info({ name, sizeBytes: data.length, removed }, 'database backup stored')
    running = false
    return await getStatus()
  } catch (err) {
    const message = err instanceof Error ? err.message : 'The backup failed'
    logger.error({ err }, 'database backup failed')
    await writeState({ lastError: message.slice(0, 500), lastErrorAt: now().toISOString() }, actorId)
    throw err instanceof AppError ? err : new AppError(502, 'BACKUP_FAILED', message.slice(0, 500))
  } finally {
    running = false
  }
}

/** The hour of the day (0–23) in a timezone. */
function hourIn(timeZone: string, at: Date): number {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(at))
}

const dateIn = (timeZone: string, at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)

/**
 * Called by the server's timer. Runs once per business day, from 02:00 local
 * time (or at the first tick after that, if the server was asleep). A failure
 * is retried after an hour.
 */
export async function scheduledBackup(): Promise<boolean> {
  if (!isEnabled() || running) return false
  const at = now()
  const { businessTimezone } = await getSettings()
  if (hourIn(businessTimezone, at) < NIGHTLY_HOUR) return false

  const state = await readState()
  if (state.lastSuccessAt && dateIn(businessTimezone, new Date(state.lastSuccessAt)) === dateIn(businessTimezone, at)) return false
  if (state.lastErrorAt && at.getTime() - Date.parse(state.lastErrorAt) < RETRY_AFTER_MINUTES * 60_000) return false

  try {
    await runBackup(null)
    return true
  } catch {
    return false // recorded in the state for the owner to see
  }
}

/** One backup file, for the owner to keep a copy somewhere else. */
export async function readBackup(name: string, actorId: string, meta: RequestMeta): Promise<Buffer> {
  if (!BACKUP_FILE_NAME.test(name)) throw badRequest('INVALID_BACKUP_NAME', 'Unknown backup file')
  try {
    const data = await store().read(PREFIX + name)
    await recordAudit(prisma, { actorId, action: 'backup.downloaded', entityType: 'settings', after: { name }, meta })
    return data
  } catch (err) {
    if (err instanceof StorageNotFoundError) throw notFound('Backup')
    throw err
  }
}
