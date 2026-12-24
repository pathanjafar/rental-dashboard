import { generateKeyPairSync } from 'node:crypto'
import { extractSpreadsheetId } from '@rental/shared'
import { importSPKI, jwtVerify } from 'jose'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppError } from '../src/lib/errors'
import { GoogleSheetsClient, readServiceAccountKey, type Cell, type SheetsClient } from '../src/modules/google-sheets/sheets.client'
import { scheduledSync, setSheetsClientForTests } from '../src/modules/google-sheets/sheets.service'
import { api, as, createStaffTrio, pay, prisma, resetDb, setNow, setToday, standardTenancy, url, type Session } from './helpers'

const SHEET_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abc'
const SHEET_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=0`

/** Stands in for Google: remembers what was written to which tab. */
class FakeSheets implements SheetsClient {
  readonly serviceAccountEmail = 'rent-register@demo-project.iam.gserviceaccount.com'
  tabs = new Map<string, Cell[][]>([['Notes', [['my own tab']]]])
  failWith: AppError | null = null
  calls: string[] = []

  async describe(id: string) {
    this.calls.push(`describe:${id}`)
    if (this.failWith) throw this.failWith
    return { title: 'Rent books', tabs: [...this.tabs.keys()] }
  }
  async addTabs(_id: string, titles: string[]) {
    this.calls.push(`add:${titles.join(',')}`)
    for (const t of titles) this.tabs.set(t, [])
  }
  async replaceTabs(_id: string, tabs: { title: string; rows: Cell[][] }[]) {
    this.calls.push(`replace:${tabs.map((t) => t.title).join(',')}`)
    for (const t of tabs) this.tabs.set(t.title, t.rows)
  }
  tab(title: string): Cell[][] {
    return this.tabs.get(title) ?? []
  }
}

let fake: FakeSheets
let owner: Session
let admin: Session

beforeEach(async () => {
  await resetDb()
  setToday('2026-11-15')
  fake = new FakeSheets()
  setSheetsClientForTests(fake)
  const t = await createStaffTrio()
  owner = t.ownerSession
  admin = t.adminSession
})

afterEach(() => setSheetsClientForTests(undefined))

afterAll(async () => {
  await prisma.$disconnect()
})

const connect = (body: object = { spreadsheet: SHEET_URL, enabled: true }) => api().put(url('/integrations/google-sheets')).set(as(owner)).send(body)
const sync = () => api().post(url('/integrations/google-sheets/sync')).set(as(owner))
const status = async () => (await api().get(url('/integrations/google-sheets')).set(as(owner))).body

describe('connecting a sheet', () => {
  it('reports what to share the sheet with before anything is connected', async () => {
    expect(await status()).toMatchObject({
      available: true,
      serviceAccountEmail: 'rent-register@demo-project.iam.gserviceaccount.com',
      spreadsheetId: null,
      enabled: false,
      lastSyncedAt: null,
      intervalMinutes: 15,
    })
  })

  it('accepts the sheet link, checks it can be opened, and saves it', async () => {
    const res = await connect()
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ spreadsheetId: SHEET_ID, spreadsheetTitle: 'Rent books', enabled: true, spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit` })
    expect(fake.calls).toContain(`describe:${SHEET_ID}`)
    expect(await prisma.auditLog.count({ where: { action: 'integration.google_sheets_configured' } })).toBe(1)
  })

  it('explains what to do when the sheet is not shared with the app', async () => {
    fake.failWith = new AppError(400, 'SHEET_NOT_SHARED', 'not shared')
    const res = await connect()
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('SHEET_NOT_SHARED')
    expect((await status()).spreadsheetId).toBeNull()
  })

  it('rejects something that is not a sheet link', async () => {
    for (const spreadsheet of ['hello', 'https://example.com/sheet', '']) {
      expect((await connect({ spreadsheet, enabled: true })).status).toBe(400)
    }
  })

  it('is owner-only', async () => {
    expect((await api().get(url('/integrations/google-sheets')).set(as(admin))).status).toBe(403)
    expect((await api().put(url('/integrations/google-sheets')).set(as(admin)).send({ spreadsheet: SHEET_URL, enabled: true })).status).toBe(403)
    expect((await api().post(url('/integrations/google-sheets/sync')).set(as(admin))).status).toBe(403)
  })

  it('says so plainly when no Google key is installed on the server', async () => {
    setSheetsClientForTests(null)
    expect(await status()).toMatchObject({ available: false, serviceAccountEmail: null })
    const res = await connect()
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('GOOGLE_NOT_CONFIGURED')
  })

  it('can be disconnected', async () => {
    await connect()
    const res = await api().delete(url('/integrations/google-sheets')).set(as(owner))
    expect(res.body).toMatchObject({ spreadsheetId: null, enabled: false })
  })
})

describe('mirroring the books', () => {
  it('writes every tab with a header row, amounts as numbers and dates as text', async () => {
    const { lease } = await standardTenancy(owner, { depositAmount: '20000' })
    await pay(owner, { leaseId: lease.id, amount: '12500.50', paymentDate: '2026-11-10', method: 'CASH', reference: '=HYPERLINK("x")' })
    await connect()

    const res = await sync()
    expect(res.status).toBe(200)
    expect(res.body.lastSyncedAt).toEqual(expect.any(String))
    expect(res.body.lastError).toBeNull()
    expect(res.body.syncing).toBe(false)
    expect(res.body.rowCounts).toEqual({ Properties: 1, Units: 1, Tenants: 1, Leases: 1, 'Rent due': 5, Payments: 1, Expenses: 0, Deposits: 0 })

    // The app's tabs were created; the owner's own tab was left alone.
    expect(fake.calls).toContain('add:Summary,Properties,Units,Tenants,Leases,Rent due,Payments,Expenses,Deposits')
    expect(fake.tab('Notes')).toEqual([['my own tab']])

    const payments = fake.tab('Payments')
    expect(payments[0]).toEqual(['Received on', 'Receipt', 'Tenant', 'Property', 'Unit', 'Amount (INR)', 'Method', 'Reference', 'Status', 'Reversal reason', 'Entered by'])
    expect(payments[1]).toEqual(['2026-11-10', 'RCPT-000001', 'Ravi Kumar', 'Green Residency', 'Flat 101', 12500.5, 'Cash', '=HYPERLINK("x")', 'Posted', null, 'Olivia Owner'])

    const due = fake.tab('Rent due')
    expect(due[1]).toEqual(['2026-09-05', 'Ravi Kumar', 'Green Residency', 'Flat 101', '2026-09-01', '2026-09-30', 10000, 10000, 0, 'Paid late', '2026-11-10', 63])
    expect(due[2]?.[9]).toBe('Partially paid') // 12,500.50 clears September, then part of October
    expect(due[3]?.[9]).toBe('Overdue')

    const summary = new Map(fake.tab('Summary').map((r) => [r[0], r[1]]))
    expect(summary.get('Currency')).toBe('Indian rupee (INR)')
    expect(summary.get('Rent collected, all time')).toBe(12500.5)
    expect(summary.get('Outstanding rent (due, unpaid)')).toBe(17499.5)
  })

  it('never sends tenant ID numbers', async () => {
    await api().post(url('/tenants')).set(as(owner)).send({ fullName: 'Asha', phone: '9000000099', idType: 'Aadhaar', idNumber: '1234-5678-9012' })
    await connect()
    await sync()
    expect(JSON.stringify([...fake.tabs.values()])).not.toContain('1234-5678-9012')
  })

  it('a second sync replaces the rows rather than adding to them', async () => {
    const { lease } = await standardTenancy(owner)
    await connect()
    await sync()
    await pay(owner, { leaseId: lease.id, amount: '500', paymentDate: '2026-11-12' })
    const second = await sync()
    expect(second.body.rowCounts.Payments).toBe(1)
    expect(fake.tab('Payments')).toHaveLength(2)
    expect(fake.calls.filter((c) => c.startsWith('add:'))).toHaveLength(2)
    expect(fake.calls.at(-1)?.startsWith('replace:')).toBe(true)
  })

  it('uses the business currency in headers and the summary', async () => {
    await api().patch(url('/settings')).set(as(owner)).send({ currency: 'AED' })
    await standardTenancy(owner)
    await connect()
    await sync()
    expect(fake.tab('Units')[0]).toContain('Default rent (AED)')
    expect(new Map(fake.tab('Summary').map((r) => [r[0], r[1]])).get('Currency')).toBe('UAE dirham (AED)')
  })

  it('records a failure for the owner to see', async () => {
    await connect()
    fake.failWith = new AppError(400, 'SHEET_NOT_SHARED', 'Share the sheet with the app')
    expect((await sync()).status).toBe(400)
    expect(await status()).toMatchObject({ lastError: 'Share the sheet with the app', syncing: false })
  })

  it('cannot sync before a sheet is connected', async () => {
    const res = await sync()
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('SHEET_NOT_CONNECTED')
  })
})

describe('automatic sync', () => {
  it('runs only when switched on and the interval has passed', async () => {
    setNow('2026-11-15T06:00:00Z')
    await connect({ spreadsheet: SHEET_URL, enabled: false })
    expect(await scheduledSync()).toBe(false)

    await connect({ spreadsheet: SHEET_URL, enabled: true })
    expect(await scheduledSync()).toBe(true) // never synced yet
    setNow('2026-11-15T06:05:00Z')
    expect(await scheduledSync()).toBe(false) // only 5 minutes later
    setNow('2026-11-15T06:15:00Z')
    expect(await scheduledSync()).toBe(true)
  })
})

describe('Google Sheets credentials', () => {
  it('keeps Sheets disabled when neither credential source is configured', () => {
    expect(readServiceAccountKey()).toBeNull()
  })

  it('reads the email and multiline key from a server secret', () => {
    const key = { client_email: 'svc@proj.iam.gserviceaccount.com', private_key: 'line1\nline2\n' }
    expect(readServiceAccountKey(undefined, JSON.stringify({ ...key, project_id: 'proj' }))).toEqual(key)
  })

  it('does not expose malformed credentials or fall back from an explicitly selected file', () => {
    const invalid = 'sensitive-value'
    expect(() => readServiceAccountKey(undefined, invalid)).toThrow(/Check GOOGLE_SERVICE_ACCOUNT_JSON$/)
    expect(() => readServiceAccountKey(undefined, invalid)).not.toThrow(invalid)
    expect(() => readServiceAccountKey(undefined, 'null')).toThrow(/client_email/)
    expect(() => readServiceAccountKey('missing-credentials.json', '{}')).toThrow(/GOOGLE_SERVICE_ACCOUNT_KEY_FILE/)
  })
})

describe('the real Google client', () => {
  it('signs a service-account token request that Google can verify', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const requests: { url: string; body: string; auth?: string }[] = []
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const target = String(input)
      requests.push({ url: target, body: String(init?.body ?? ''), auth: (init?.headers as Record<string, string> | undefined)?.Authorization })
      if (target.endsWith('/token')) return new Response(JSON.stringify({ access_token: 'ya29.test', expires_in: 3600 }), { status: 200 })
      return new Response(JSON.stringify({ properties: { title: 'Rent books' }, sheets: [{ properties: { title: 'Sheet1' } }] }), { status: 200 })
    }) as typeof fetch

    const client = new GoogleSheetsClient({ client_email: 'svc@proj.iam.gserviceaccount.com', private_key: pem }, fakeFetch)
    expect(await client.describe(SHEET_ID)).toEqual({ title: 'Rent books', tabs: ['Sheet1'] })
    await client.describe(SHEET_ID) // token reused, not requested again

    const tokenRequests = requests.filter((r) => r.url === 'https://oauth2.googleapis.com/token')
    expect(tokenRequests).toHaveLength(1)
    const form = new URLSearchParams(tokenRequests[0]!.body)
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
    const { payload, protectedHeader } = await jwtVerify(form.get('assertion')!, await importSPKI(publicKey.export({ type: 'spki', format: 'pem' }).toString(), 'RS256'), {
      issuer: 'svc@proj.iam.gserviceaccount.com',
      audience: 'https://oauth2.googleapis.com/token',
    })
    expect(protectedHeader.alg).toBe('RS256')
    expect(payload.scope).toBe('https://www.googleapis.com/auth/spreadsheets')
    expect(requests.filter((r) => r.url.includes('sheets.googleapis.com')).every((r) => r.auth === 'Bearer ya29.test')).toBe(true)
  })

  it('turns a 403 from Google into "share the sheet with …"', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const fakeFetch = (async (input: string | URL | Request) =>
      String(input).endsWith('/token') ? new Response(JSON.stringify({ access_token: 't', expires_in: 3600 })) : new Response('{}', { status: 403 })) as typeof fetch
    const client = new GoogleSheetsClient({ client_email: 'svc@proj.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }, fakeFetch)
    await expect(client.describe(SHEET_ID)).rejects.toMatchObject({ code: 'SHEET_NOT_SHARED', message: expect.stringContaining('svc@proj.iam.gserviceaccount.com') })
  })

  it('reads the ID out of a sheet link', () => {
    expect(extractSpreadsheetId(SHEET_URL)).toBe(SHEET_ID)
    expect(extractSpreadsheetId(SHEET_ID)).toBe(SHEET_ID)
    expect(extractSpreadsheetId('https://docs.google.com/document/d/abc')).toBeNull()
  })
})
