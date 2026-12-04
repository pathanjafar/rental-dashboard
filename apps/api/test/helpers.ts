import { randomUUID } from 'node:crypto'
import type { Role } from '@rental/shared'
import { toDbDate } from '@rental/shared'
import request from 'supertest'
import { API_PREFIX, createApp } from '../src/app'
import { setClockForTests } from '../src/lib/clock'
import { hashPassword } from '../src/lib/password'
import { prisma } from '../src/lib/prisma'
import { resetGenerationMemo } from '../src/modules/rent/obligations.core'
import { assertSafeTestDatabase } from './safety'

export const app = createApp()
export const api = () => request(app)
export const url = (path: string) => `${API_PREFIX}${path}`

/** Every test user signs in with this. Exists only inside the test database. */
export const TEST_PASSWORD = 'test-only-passphrase'

let passwordHash: Promise<string> | undefined
const testPasswordHash = () => (passwordHash ??= hashPassword(TEST_PASSWORD))

/** Empties every table and restores the real clock. Guarded so it can only touch a local *_test database. */
export async function resetDb(): Promise<void> {
  assertSafeTestDatabase(process.env.DATABASE_URL)
  setClockForTests(null)
  resetGenerationMemo()
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`
  const list = tables.map((t) => `"${t.tablename}"`).join(', ')
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`)
}

/**
 * Pins "now" so that the business date (Asia/Kolkata) is the given day.
 * 06:30 UTC is noon in India: safely in the middle of that calendar day.
 */
export function setToday(day: string): void {
  setClockForTests(() => new Date(`${day}T06:30:00.000Z`))
}

/** Pins "now" to an exact instant, for tests about the midnight boundary. */
export function setNow(iso: string): void {
  setClockForTests(() => new Date(iso))
}

let sequence = 0

export async function createUser(overrides: { role?: Role; email?: string; name?: string; isActive?: boolean } = {}) {
  sequence += 1
  const role = overrides.role ?? 'STAFF'
  return prisma.user.create({
    data: {
      name: overrides.name ?? `${role} ${sequence}`,
      email: overrides.email ?? `${role.toLowerCase()}${sequence}@test.local`,
      role,
      isActive: overrides.isActive ?? true,
      passwordHash: await testPasswordHash(),
    },
  })
}

export interface Session {
  accessToken: string
  /** `name=value` pair of the refresh cookie, ready for a Cookie header. */
  cookie: string
  /** The raw refresh token (the cookie's value). */
  refreshToken: string
}

export async function loginAs(email: string, password = TEST_PASSWORD): Promise<Session> {
  const res = await api().post(url('/auth/login')).send({ email, password })
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`)
  const cookie = refreshCookieOf(res)
  if (!cookie) throw new Error('login did not set a refresh cookie')
  return { accessToken: res.body.accessToken, cookie, refreshToken: cookie.slice(cookie.indexOf('=') + 1) }
}

export const bearer = (token: string) => `Bearer ${token}`
export const as = (session: Session) => ({ Authorization: bearer(session.accessToken) })

/** The `name=value` part of the refresh cookie set by a response, if any. */
export function refreshCookieOf(res: { headers: Record<string, unknown> }): string | undefined {
  return rawRefreshCookie(res)?.split(';')[0]
}

/** The full Set-Cookie line, including its attributes. */
export function rawRefreshCookie(res: { headers: Record<string, unknown> }): string | undefined {
  const header = res.headers['set-cookie']
  const cookies = Array.isArray(header) ? (header as string[]) : typeof header === 'string' ? [header] : []
  return cookies.find((c) => c.startsWith('rental_rt='))
}

/** A property with one unit and one tenant, inserted directly — the minimum needed to create a lease. */
export async function createTenancyFixture() {
  const property = await prisma.property.create({
    data: { name: 'Green Residency', type: 'APARTMENT', addressLine1: '12 MG Road' },
  })
  const unit = await prisma.unit.create({
    data: { propertyId: property.id, name: 'Flat 101', unitNumber: '101', defaultRent: '10000.00' },
  })
  const tenant = await prisma.tenant.create({ data: { fullName: 'Ravi Kumar', phone: '9876543210' } })
  return { property, unit, tenant }
}

export const date = toDbDate

// ───────────────────────── API-level builders ─────────────────────────

/** Sends a request and fails loudly, with the response body, if the status is not the expected one. */
async function expectStatus<T>(pending: PromiseLike<{ status: number; body: T }>, status: number, what: string): Promise<T> {
  const res = await pending
  if (res.status !== status) throw new Error(`${what}: expected ${status}, got ${res.status} ${JSON.stringify(res.body)}`)
  return res.body
}

/** An owner, an admin and a staff user, each signed in. */
export async function createStaffTrio() {
  const owner = await createUser({ role: 'OWNER', email: 'owner@test.local', name: 'Olivia Owner' })
  const admin = await createUser({ role: 'ADMIN', email: 'admin@test.local', name: 'Adam Admin' })
  const staff = await createUser({ role: 'STAFF', email: 'staff@test.local', name: 'Sam Staff' })
  return {
    owner,
    admin,
    staff,
    ownerSession: await loginAs(owner.email),
    adminSession: await loginAs(admin.email),
    staffSession: await loginAs(staff.email),
  }
}

export function mkProperty(session: Session, overrides: Record<string, unknown> = {}) {
  return expectStatus<any>(
    api().post(url('/properties')).set(as(session)).send({ name: 'Green Residency', type: 'APARTMENT', addressLine1: '12 MG Road', city: 'Pune', ...overrides }),
    201,
    'create property',
  )
}

export function mkUnit(session: Session, propertyId: string, overrides: Record<string, unknown> = {}) {
  return expectStatus<any>(
    api().post(url(`/properties/${propertyId}/units`)).set(as(session)).send({ name: 'Flat 101', unitNumber: '101', defaultRent: '10000', ...overrides }),
    201,
    'create unit',
  )
}

export function mkTenant(session: Session, overrides: Record<string, unknown> = {}) {
  return expectStatus<any>(
    api().post(url('/tenants')).set(as(session)).send({ fullName: 'Ravi Kumar', phone: '9876543210', ...overrides }),
    201,
    'create tenant',
  )
}

export function mkLease(session: Session, tenantId: string, unitId: string, overrides: Record<string, unknown> = {}) {
  return expectStatus<any>(
    api()
      .post(url('/leases'))
      .set(as(session))
      .send({ tenantId, unitId, startDate: '2026-09-01', rentAmount: '10000', frequency: 'MONTHLY', firstDueDate: '2026-09-05', graceDays: 3, ...overrides }),
    201,
    'create lease',
  )
}

/** Records a payment with a fresh idempotency key and returns the raw response. */
export function pay(session: Session, body: Record<string, unknown>, key: string = randomUUID()) {
  return api().post(url('/payments')).set(as(session)).set('Idempotency-Key', key).send({ method: 'UPI', ...body })
}

/** A lease's obligations, oldest first. */
export async function obligationsOf(session: Session, leaseId: string): Promise<any[]> {
  const body = await expectStatus<any>(api().get(url(`/obligations?leaseId=${leaseId}&pageSize=100`)).set(as(session)), 200, 'list obligations')
  return body.data
}

/** One property, one unit, one tenant and an active monthly lease from 1 Sep 2026 at ₹10,000, due on the 5th, 3 days grace. */
export async function standardTenancy(session: Session, leaseOverrides: Record<string, unknown> = {}) {
  const property = await mkProperty(session)
  const unit = await mkUnit(session, property.id)
  const tenant = await mkTenant(session)
  const lease = await mkLease(session, tenant.id, unit.id, leaseOverrides)
  return { property, unit, tenant, lease }
}

export { prisma }
