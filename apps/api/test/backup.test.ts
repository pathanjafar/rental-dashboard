import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { LocalDiskStorage } from '../src/lib/storage'
import { backupFileName, scheduledBackup, setBackupDepsForTests } from '../src/modules/backup/backup.service'
import { api, as, createStaffTrio, prisma, resetDb, setNow, url, type Session } from './helpers'

// pg_dump's custom format starts with "PGDMP"; the content does not matter here.
const DUMP = Buffer.concat([Buffer.from('PGDMP'), Buffer.alloc(64, 7)])

let dir: string | undefined
let store: LocalDiskStorage
let dumps: number
let failWith: string | null
let owner: Session
let admin: Session
let staff: Session

beforeEach(async () => {
  await resetDb()
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = await mkdtemp(path.join(tmpdir(), 'rental-backup-test-'))
  store = new LocalDiskStorage(dir!)
  dumps = 0
  failWith = null
  setBackupDepsForTests({
    storage: store,
    enabled: true,
    dumper: async () => {
      dumps++
      if (failWith) throw new Error(failWith)
      return DUMP
    },
  })
  const t = await createStaffTrio()
  owner = t.ownerSession
  admin = t.adminSession
  staff = t.staffSession
})

afterAll(async () => {
  setBackupDepsForTests({})
  if (dir) await rm(dir, { recursive: true, force: true })
})

const status = async () => (await api().get(url('/backups')).set(as(owner))).body

describe('database backups', () => {
  it('names files by UTC time so they sort in order', () => {
    expect(backupFileName(new Date('2026-12-04T20:30:05Z'))).toBe('rental_2026-12-04_203005.dump')
  })

  it('lets the owner make a backup now and download it', async () => {
    setNow('2026-12-04T10:00:00Z')
    const res = await api().post(url('/backups')).set(as(owner))
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ enabled: true, storage: 'local', keepDays: 30, running: false, lastError: null, lastSuccessAt: '2026-12-04T10:00:00.000Z' })
    expect(res.body.files).toEqual([{ name: 'rental_2026-12-04_100000.dump', sizeBytes: DUMP.length, createdAt: '2026-12-04T10:00:00.000Z' }])

    const file = await api().get(url('/backups/rental_2026-12-04_100000.dump')).set(as(owner)).responseType('blob')
    expect(file.status).toBe(200)
    expect(file.headers['content-disposition']).toBe('attachment; filename="rental_2026-12-04_100000.dump"')
    expect(Buffer.compare(file.body, DUMP)).toBe(0)

    const actions = (await prisma.auditLog.findMany({ where: { action: { startsWith: 'backup.' } }, orderBy: { createdAt: 'asc' } })).map((a) => a.action)
    expect(actions).toEqual(['backup.created', 'backup.downloaded'])
  })

  it('is for the owner only', async () => {
    for (const session of [admin, staff]) {
      expect((await api().get(url('/backups')).set(as(session))).status).toBe(403)
      expect((await api().post(url('/backups')).set(as(session))).status).toBe(403)
    }
    await api().post(url('/backups')).set(as(owner))
    const name = (await status()).files[0].name
    expect((await api().get(url(`/backups/${name}`)).set(as(admin))).status).toBe(403)
    expect((await api().get(url('/backups'))).status).toBe(401)
  })

  it('refuses file names it did not create', async () => {
    for (const name of ['..%2F..%2F.env', 'other.dump', 'rental_2026-12-04_1000.dump']) {
      expect((await api().get(url(`/backups/${name}`)).set(as(owner))).status).toBe(400)
    }
    expect((await api().get(url('/backups/rental_2026-12-04_100000.dump')).set(as(owner))).status).toBe(404)
  })

  it('keeps 30 days of backups and always keeps the newest', async () => {
    for (const day of ['2026-10-01', '2026-11-01', '2026-11-20', '2026-12-04']) {
      setNow(`${day}T21:00:00Z`)
      expect((await api().post(url('/backups')).set(as(owner))).status).toBe(201)
    }
    // On 4 Dec, 1 Oct and 1 Nov are more than 30 days old.
    expect((await status()).files.map((f: { name: string }) => f.name)).toEqual(['rental_2026-12-04_210000.dump', 'rental_2026-11-20_210000.dump'])

    // A failed run removes nothing, however old the existing backups are.
    setNow('2027-06-01T21:00:00Z')
    failWith = 'connection refused'
    expect((await api().post(url('/backups')).set(as(owner))).status).toBe(502)
    expect((await status()).files).toHaveLength(2)

    // The next good run replaces them.
    failWith = null
    expect((await api().post(url('/backups')).set(as(owner))).status).toBe(201)
    expect((await status()).files.map((f: { name: string }) => f.name)).toEqual(['rental_2027-06-01_210000.dump'])
  })

  it('records a failure for the owner to see, without storing anything', async () => {
    setNow('2026-12-04T10:00:00Z')
    failWith = 'pg_dump failed (exit 1): connection refused'
    const res = await api().post(url('/backups')).set(as(owner))
    expect(res.status).toBe(502)
    expect(res.body.error.code).toBe('BACKUP_FAILED')
    const s = await status()
    expect(s).toMatchObject({ lastSuccessAt: null, lastError: 'pg_dump failed (exit 1): connection refused', lastErrorAt: '2026-12-04T10:00:00.000Z', files: [] })
  })

  it('runs one backup at a time', async () => {
    let release!: () => void
    setBackupDepsForTests({ storage: store, enabled: true, dumper: () => new Promise((resolve) => (release = () => resolve(DUMP))) })
    const first = api().post(url('/backups')).set(as(owner)).then((r) => r)
    await new Promise((r) => setTimeout(r, 200))
    const second = await api().post(url('/backups')).set(as(owner))
    expect(second.status).toBe(409)
    expect(second.body.error.code).toBe('BACKUP_IN_PROGRESS')
    release()
    expect((await first).status).toBe(201)
  })
})

describe('nightly schedule', () => {
  // Business timezone is Asia/Kolkata (UTC+5:30): 02:00 there is 20:30 UTC the day before.
  it('runs once a day, from 02:00 business time', async () => {
    setNow('2026-12-03T20:00:00Z') // 01:30 on 4 Dec in India: too early
    expect(await scheduledBackup()).toBe(false)

    setNow('2026-12-03T20:35:00Z') // 02:05
    expect(await scheduledBackup()).toBe(true)
    setNow('2026-12-04T12:00:00Z') // later the same day
    expect(await scheduledBackup()).toBe(false)

    setNow('2026-12-04T20:40:00Z') // 02:10 on 5 Dec
    expect(await scheduledBackup()).toBe(true)
    expect(dumps).toBe(2)
    expect((await status()).files).toHaveLength(2)
  })

  it('catches up when the server was asleep at 02:00', async () => {
    setNow('2026-12-04T05:00:00Z') // 10:30 in India, no backup yet today
    expect(await scheduledBackup()).toBe(true)
  })

  it('waits an hour before retrying a failure', async () => {
    failWith = 'timeout'
    setNow('2026-12-04T05:00:00Z')
    expect(await scheduledBackup()).toBe(false)
    failWith = null
    setNow('2026-12-04T05:30:00Z')
    expect(await scheduledBackup()).toBe(false)
    expect(dumps).toBe(1)
    setNow('2026-12-04T06:01:00Z')
    expect(await scheduledBackup()).toBe(true)
  })

  it('does nothing when backups are switched off', async () => {
    setBackupDepsForTests({ storage: store, enabled: false, dumper: async () => DUMP })
    setNow('2026-12-04T05:00:00Z')
    expect(await scheduledBackup()).toBe(false)
    expect((await status()).enabled).toBe(false)
  })
})
