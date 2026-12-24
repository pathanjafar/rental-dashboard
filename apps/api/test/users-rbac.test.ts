import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { TEST_PASSWORD, api, bearer, createUser, loginAs, prisma, resetDb, url, type Session } from './helpers'

const NEW_USER = { name: 'Asha Verma', email: 'asha@test.local', role: 'STAFF', password: 'a-long-enough-password' }

let owner: Awaited<ReturnType<typeof createUser>>
let admin: Awaited<ReturnType<typeof createUser>>
let staff: Awaited<ReturnType<typeof createUser>>
let ownerSession: Session
let adminSession: Session
let staffSession: Session

const as = (session: Session) => ({ Authorization: bearer(session.accessToken) })
const me = async (session: Session) => (await api().get(url('/auth/me')).set(as(session))).body

beforeEach(async () => {
  await resetDb()
  owner = await createUser({ role: 'OWNER', email: 'owner@test.local' })
  admin = await createUser({ role: 'ADMIN', email: 'admin@test.local' })
  staff = await createUser({ role: 'STAFF', email: 'staff@test.local' })
  ownerSession = await loginAs(owner.email)
  adminSession = await loginAs(admin.email)
  staffSession = await loginAs(staff.email)
})

afterAll(async () => {
  await prisma.$disconnect()
})

describe('permission checks are enforced by the API', () => {
  // Every owner-only route, exercised once per non-owner role.
  const ownerOnlyRoutes: { method: 'get' | 'post' | 'patch' | 'put'; path: (id: string) => string; body?: object }[] = [
    { method: 'get', path: () => '/users' },
    { method: 'post', path: () => '/users', body: NEW_USER },
    { method: 'get', path: (id) => `/users/${id}` },
    { method: 'patch', path: (id) => `/users/${id}`, body: { name: 'Renamed' } },
    { method: 'post', path: (id) => `/users/${id}/reset-password`, body: { newPassword: 'another-long-password' } },
    { method: 'put', path: (id) => `/users/${id}/permissions`, body: { overrides: [] } },
    { method: 'put', path: (id) => `/users/${id}/property-access`, body: { propertyIds: [] } },
    { method: 'patch', path: () => '/settings', body: { defaultGraceDays: 5 } },
    { method: 'get', path: () => '/audit-logs' },
  ]

  for (const route of ownerOnlyRoutes) {
    const label = `${route.method.toUpperCase()} ${route.path(':id')}`

    it(`${label} → 401 without a token`, async () => {
      const res = await api()[route.method](url(route.path(staff.id))).send(route.body)
      expect(res.status).toBe(401)
    })

    it(`${label} → 403 for ADMIN and STAFF`, async () => {
      for (const session of [adminSession, staffSession]) {
        const res = await api()[route.method](url(route.path(staff.id))).set(as(session)).send(route.body)
        expect(res.status).toBe(403)
        expect(res.body.error.code).toBe('FORBIDDEN')
      }
    })

    it(`${label} → allowed for OWNER`, async () => {
      const res = await api()[route.method](url(route.path(staff.id))).set(as(ownerSession)).send(route.body)
      expect(res.status).toBeLessThan(300)
    })
  }

  it('a forbidden request changes nothing', async () => {
    await api().post(url('/users')).set(as(adminSession)).send(NEW_USER)
    await api().patch(url(`/users/${staff.id}`)).set(as(adminSession)).send({ role: 'ADMIN' })

    expect(await prisma.user.count()).toBe(3)
    expect((await prisma.user.findUniqueOrThrow({ where: { id: staff.id } })).role).toBe('STAFF')
    expect(await prisma.auditLog.count({ where: { action: { startsWith: 'user.' } } })).toBe(0)
  })

  it('a staff user cannot escalate themselves', async () => {
    const res = await api()
      .put(url(`/users/${staff.id}/permissions`))
      .set(as(staffSession))
      .send({ overrides: [{ permission: 'reports.view', granted: true }] })
    expect(res.status).toBe(403)
    expect(await prisma.userPermissionOverride.count()).toBe(0)
  })

  it('reports each role its own permissions', async () => {
    const [o, a, s] = await Promise.all([me(ownerSession), me(adminSession), me(staffSession)])

    expect(o.permissions).toEqual(expect.arrayContaining(['users.manage', 'settings.manage', 'audit.view', 'reports.view']))
    expect(a.permissions).toEqual(expect.arrayContaining(['properties.manage', 'payments.reverse', 'expenses.manage']))
    expect(a.permissions).not.toEqual(expect.arrayContaining(['users.manage']))
    expect(a.permissions).not.toContain('reports.view')
    expect(s.permissions).toEqual(expect.arrayContaining(['payments.record', 'expenses.record', 'tenants.create']))
    expect(s.permissions).not.toContain('payments.reverse')
    expect(s.permissions).not.toContain('properties.manage')

    expect(o.propertyScope).toBe('ALL')
    expect(a.propertyScope).toBe('ALL')
    expect(s.propertyScope).toEqual([])
  })
})

describe('owner manages staff', () => {
  it('creates a user, never returns the password, and audits who did it', async () => {
    const res = await api().post(url('/users')).set(as(ownerSession)).send(NEW_USER)

    expect(res.status).toBe(201)
    expect(res.body.user).toMatchObject({ name: 'Asha Verma', email: 'asha@test.local', role: 'STAFF', isActive: true })
    expect(JSON.stringify(res.body)).not.toMatch(/password/i)

    const row = await prisma.user.findUniqueOrThrow({ where: { email: 'asha@test.local' } })
    expect(row.passwordHash).toMatch(/^\$argon2id\$/)
    expect(row.passwordHash).not.toContain(NEW_USER.password)

    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'user.created' } })
    expect(entry.actorId).toBe(owner.id)
    expect(entry.entityId).toBe(row.id)
    expect(JSON.stringify(entry)).not.toMatch(/argon2|passwordHash/)

    // The new user can sign in.
    expect((await api().post(url('/auth/login')).send({ email: NEW_USER.email, password: NEW_USER.password })).status).toBe(200)
  })

  it('stores the email lower-cased and refuses a duplicate in any casing', async () => {
    await api().post(url('/users')).set(as(ownerSession)).send({ ...NEW_USER, email: 'Asha@Test.Local' })
    expect(await prisma.user.count({ where: { email: 'asha@test.local' } })).toBe(1)

    const res = await api().post(url('/users')).set(as(ownerSession)).send({ ...NEW_USER, email: 'ASHA@test.local' })
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('EMAIL_IN_USE')
  })

  it('denies creating or promoting owners to admins and staff', async () => {
    for (const session of [adminSession, staffSession]) {
      expect((await api().post(url('/users')).set(as(session)).send({ ...NEW_USER, role: 'OWNER' })).status).toBe(403)
      expect((await api().patch(url(`/users/${staff.id}`)).set(as(session)).send({ role: 'OWNER' })).status).toBe(403)
    }
    expect(await prisma.user.count({ where: { role: 'OWNER' } })).toBe(1)
  })

  it('allows an owner to create a second owner without losing access or exposing a password', async () => {
    const res = await api().post(url('/users')).set(as(ownerSession)).send({ ...NEW_USER, role: 'OWNER' })
    expect(res.status).toBe(201)
    expect(res.body.user.role).toBe('OWNER')
    expect(JSON.stringify(res.body)).not.toMatch(/password/i)
    const second = await loginAs(NEW_USER.email, NEW_USER.password)
    expect((await me(second)).propertyScope).toBe('ALL')
    expect((await api().get(url('/users')).set(as(second))).status).toBe(200)
    expect((await api().get(url('/users')).set(as(ownerSession))).status).toBe(200)
    expect((await api().patch(url(`/users/${owner.id}`)).set(as(second)).send({ role: 'ADMIN' })).status).toBe(400)
    expect((await api().patch(url(`/users/${res.body.user.id}`)).set(as(ownerSession)).send({ isActive: false })).status).toBe(400)
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'user.created', entityId: res.body.user.id } })
    expect(entry.actorId).toBe(owner.id)
    expect(entry.after).toMatchObject({ role: 'OWNER' })
  })

  it('promotes active staff and admins, requires a fresh sign-in and records who granted access', async () => {
    for (const [target, session] of [[staff, staffSession], [admin, adminSession]] as const) {
      const res = await api().patch(url(`/users/${target.id}`)).set(as(ownerSession)).send({ role: 'OWNER' })
      expect(res.status).toBe(200)
      expect(res.body.user.role).toBe('OWNER')
      expect((await api().get(url('/users')).set(as(session))).status).toBe(401)
      expect((await api().post(url('/auth/refresh')).set('Cookie', session.cookie)).status).toBe(401)
      const fresh = await loginAs(target.email)
      expect((await me(fresh)).permissions).toContain('users.manage')
      expect((await me(fresh)).propertyScope).toBe('ALL')
      const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'user.updated', entityId: target.id } })
      expect(entry.actorId).toBe(owner.id)
      expect(entry.before).toMatchObject({ role: target.role })
      expect(entry.after).toMatchObject({ role: 'OWNER' })
    }
  })

  it('does not create a deactivated owner through a combined or inactive account update', async () => {
    const path = url(`/users/${staff.id}`)
    expect((await api().patch(path).set(as(ownerSession)).send({ role: 'OWNER', isActive: false })).status).toBe(400)
    await api().patch(path).set(as(ownerSession)).send({ isActive: false })
    expect((await api().patch(path).set(as(ownerSession)).send({ role: 'OWNER' })).status).toBe(400)
    expect(await prisma.user.findUniqueOrThrow({ where: { id: staff.id } })).toMatchObject({ role: 'STAFF', isActive: false })
  })

  it('refuses a weak password or an unknown role', async () => {
    for (const body of [
      { ...NEW_USER, role: 'SUPERUSER' },
      { ...NEW_USER, password: 'short' },
      { ...NEW_USER, email: 'nope' },
      { ...NEW_USER, name: '' },
    ]) {
      const res = await api().post(url('/users')).set(as(ownerSession)).send(body)
      expect(res.status).toBe(400)
      expect(res.body.error.code).toBe('VALIDATION_ERROR')
    }
    expect(await prisma.user.count()).toBe(3)
  })

  it('lists users with search, filters and pagination', async () => {
    for (let i = 1; i <= 5; i++) await createUser({ role: 'STAFF', name: `Helper ${i}`, email: `helper${i}@test.local` })

    const all = await api().get(url('/users')).set(as(ownerSession))
    expect(all.status).toBe(200)
    expect(all.body.meta).toEqual({ total: 8, page: 1, pageSize: 20, totalPages: 1 })

    const page2 = await api().get(url('/users?page=2&pageSize=3')).set(as(ownerSession))
    expect(page2.body.data).toHaveLength(3)
    expect(page2.body.meta).toEqual({ total: 8, page: 2, pageSize: 3, totalPages: 3 })

    const searched = await api().get(url('/users?search=HELPER')).set(as(ownerSession))
    expect(searched.body.meta.total).toBe(5)

    const admins = await api().get(url('/users?role=ADMIN')).set(as(ownerSession))
    expect(admins.body.data.map((u: { email: string }) => u.email)).toEqual(['admin@test.local'])

    const tooBig = await api().get(url('/users?pageSize=500')).set(as(ownerSession))
    expect(tooBig.status).toBe(400)

    expect(JSON.stringify(all.body)).not.toMatch(/password/i)
  })

  it('returns 404 for an unknown user and 400 for a malformed id', async () => {
    const unknown = await api().get(url('/users/0193a5b0-7c3e-7000-8000-000000000001')).set(as(ownerSession))
    expect(unknown.status).toBe(404)
    const malformed = await api().get(url('/users/not-a-uuid')).set(as(ownerSession))
    expect(malformed.status).toBe(400)
  })

  it('changing a role takes effect at once and ends the old sessions', async () => {
    const res = await api().patch(url(`/users/${staff.id}`)).set(as(ownerSession)).send({ role: 'ADMIN' })
    expect(res.status).toBe(200)
    expect(res.body.user.role).toBe('ADMIN')

    // The token issued while they were STAFF now carries ADMIN rights …
    expect((await me(staffSession)).permissions).toContain('properties.manage')
    // … and their refresh token has been revoked, forcing a fresh sign-in.
    expect((await api().post(url('/auth/refresh')).set('Cookie', staffSession.cookie)).status).toBe(401)

    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'user.updated' } })
    expect(entry.actorId).toBe(owner.id)
    expect((entry.before as { role: string }).role).toBe('STAFF')
    expect((entry.after as { role: string }).role).toBe('ADMIN')
  })

  it('deactivating a user locks them out immediately; reactivating lets them back in', async () => {
    const off = await api().patch(url(`/users/${staff.id}`)).set(as(ownerSession)).send({ isActive: false })
    expect(off.status).toBe(200)

    expect((await api().get(url('/auth/me')).set(as(staffSession))).status).toBe(401)
    expect((await api().post(url('/auth/refresh')).set('Cookie', staffSession.cookie)).status).toBe(401)
    expect((await api().post(url('/auth/login')).send({ email: staff.email, password: TEST_PASSWORD })).status).toBe(401)

    await api().patch(url(`/users/${staff.id}`)).set(as(ownerSession)).send({ isActive: true })
    expect((await api().post(url('/auth/login')).send({ email: staff.email, password: TEST_PASSWORD })).status).toBe(200)
  })

  it('protects the owner account from being demoted, disabled or locked out', async () => {
    const demote = await api().patch(url(`/users/${owner.id}`)).set(as(ownerSession)).send({ role: 'STAFF' })
    expect(demote.status).toBe(400)
    expect(demote.body.error.code).toBe('OWNER_PROTECTED')

    const disable = await api().patch(url(`/users/${owner.id}`)).set(as(ownerSession)).send({ isActive: false })
    expect(disable.status).toBe(400)

    const overrides = await api()
      .put(url(`/users/${owner.id}/permissions`))
      .set(as(ownerSession))
      .send({ overrides: [{ permission: 'payments.record', granted: false }] })
    expect(overrides.status).toBe(400)

    const reset = await api()
      .post(url(`/users/${owner.id}/reset-password`))
      .set(as(ownerSession))
      .send({ newPassword: 'some-other-password' })
    expect(reset.status).toBe(400)

    const row = await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })
    expect(row).toMatchObject({ role: 'OWNER', isActive: true })

    // Harmless edits to the owner's own profile are still fine.
    const rename = await api().patch(url(`/users/${owner.id}`)).set(as(ownerSession)).send({ name: 'New Name' })
    expect(rename.status).toBe(200)
  })

  it('resets a staff password and signs them out', async () => {
    const res = await api()
      .post(url(`/users/${staff.id}/reset-password`))
      .set(as(ownerSession))
      .send({ newPassword: 'reset-by-the-owner-1' })
    expect(res.status).toBe(204)

    expect((await api().post(url('/auth/login')).send({ email: staff.email, password: TEST_PASSWORD })).status).toBe(401)
    expect((await api().post(url('/auth/login')).send({ email: staff.email, password: 'reset-by-the-owner-1' })).status).toBe(200)
    expect((await api().post(url('/auth/refresh')).set('Cookie', staffSession.cookie)).status).toBe(401)

    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'user.password_reset' } })
    expect(entry.actorId).toBe(owner.id)
    expect(JSON.stringify(entry)).not.toContain('reset-by-the-owner-1')
  })
})

describe('owner-granted permissions', () => {
  it('grants an admin access to reports, effective on their next request', async () => {
    expect((await me(adminSession)).permissions).not.toContain('reports.view')

    const res = await api()
      .put(url(`/users/${admin.id}/permissions`))
      .set(as(ownerSession))
      .send({ overrides: [{ permission: 'reports.view', granted: true }] })
    expect(res.status).toBe(200)
    expect(res.body.permissions).toContain('reports.view')
    expect(res.body.overrides).toEqual([{ permission: 'reports.view', granted: true }])

    expect((await me(adminSession)).permissions).toContain('reports.view')
  })

  it('can take a default permission away', async () => {
    await api()
      .put(url(`/users/${admin.id}/permissions`))
      .set(as(ownerSession))
      .send({ overrides: [{ permission: 'payments.reverse', granted: false }] })

    const permissions = (await me(adminSession)).permissions
    expect(permissions).not.toContain('payments.reverse')
    expect(permissions).toContain('payments.record')
  })

  it('replaces the whole list each time; an empty list restores the role defaults', async () => {
    const put = (overrides: object[]) =>
      api().put(url(`/users/${admin.id}/permissions`)).set(as(ownerSession)).send({ overrides })

    await put([{ permission: 'reports.view', granted: true }])
    await put([{ permission: 'analytics.view', granted: true }])
    let permissions = (await me(adminSession)).permissions
    expect(permissions).toContain('analytics.view')
    expect(permissions).not.toContain('reports.view')

    await put([])
    permissions = (await me(adminSession)).permissions
    expect(permissions).not.toContain('analytics.view')
    expect(await prisma.userPermissionOverride.count()).toBe(0)
  })

  it('refuses to grant an owner-only or unknown permission', async () => {
    for (const permission of ['users.manage', 'settings.manage', 'audit.view', 'made.up']) {
      const res = await api()
        .put(url(`/users/${admin.id}/permissions`))
        .set(as(ownerSession))
        .send({ overrides: [{ permission, granted: true }] })
      expect(res.status).toBe(400)
    }
    expect(await prisma.userPermissionOverride.count()).toBe(0)
  })

  it('ignores an owner-only override even if one is planted directly in the database', async () => {
    await prisma.userPermissionOverride.create({ data: { userId: admin.id, permission: 'users.manage', granted: true } })

    expect((await me(adminSession)).permissions).not.toContain('users.manage')
    expect((await api().get(url('/users')).set(as(adminSession))).status).toBe(403)
  })

  it('audits the change with before and after', async () => {
    await api()
      .put(url(`/users/${admin.id}/permissions`))
      .set(as(ownerSession))
      .send({ overrides: [{ permission: 'reports.view', granted: true }] })

    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'user.permissions_changed' } })
    expect(entry).toMatchObject({ actorId: owner.id, entityId: admin.id })
    expect(entry.before).toEqual({ overrides: [] })
    expect(entry.after).toEqual({ overrides: [{ permission: 'reports.view', granted: true }] })
  })
})

describe('staff property assignment', () => {
  const makeProperty = (name: string) =>
    prisma.property.create({ data: { name, type: 'RESIDENTIAL', addressLine1: '1 Test Street' } })

  it('assigns properties to a staff user and reflects it in their session', async () => {
    const [a, b] = await Promise.all([makeProperty('Alpha'), makeProperty('Beta')])

    const res = await api()
      .put(url(`/users/${staff.id}/property-access`))
      .set(as(ownerSession))
      .send({ propertyIds: [a.id, b.id] })
    expect(res.status).toBe(200)
    expect([...res.body.propertyIds].sort()).toEqual([a.id, b.id].sort())

    expect([...(await me(staffSession)).propertyScope].sort()).toEqual([a.id, b.id].sort())

    // Replacing the list removes what is no longer in it.
    await api().put(url(`/users/${staff.id}/property-access`)).set(as(ownerSession)).send({ propertyIds: [b.id] })
    expect((await me(staffSession)).propertyScope).toEqual([b.id])

    const entry = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'user.property_access_changed' },
      orderBy: { createdAt: 'desc' },
    })
    expect(entry.actorId).toBe(owner.id)
    expect(entry.after).toEqual({ propertyIds: [b.id] })
  })

  it('only applies to staff — owner and admin always see everything', async () => {
    const property = await makeProperty('Alpha')
    const res = await api()
      .put(url(`/users/${admin.id}/property-access`))
      .set(as(ownerSession))
      .send({ propertyIds: [property.id] })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('NOT_STAFF')
  })

  it('rejects unknown or archived properties', async () => {
    const archived = await prisma.property.create({
      data: { name: 'Gone', type: 'SHOP', addressLine1: 'x', deletedAt: new Date() },
    })
    const ghost = '0193a5b0-7c3e-7000-8000-000000000001'

    const res = await api()
      .put(url(`/users/${staff.id}/property-access`))
      .set(as(ownerSession))
      .send({ propertyIds: [archived.id, ghost] })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('UNKNOWN_PROPERTY')
    expect([...res.body.error.details.missing].sort()).toEqual([archived.id, ghost].sort())
    expect(await prisma.userPropertyAccess.count()).toBe(0)
  })
})

describe('settings', () => {
  it('any signed-in user can read them; defaults apply until changed', async () => {
    const res = await api().get(url('/settings')).set(as(staffSession))
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      businessTimezone: 'Asia/Kolkata',
      currency: 'INR',
      defaultGraceDays: 0,
      generationHorizonDays: 60,
    })
    expect((await api().get(url('/settings'))).status).toBe(401)
  })

  it('the owner updates them, and the change is audited with before and after', async () => {
    const res = await api().patch(url('/settings')).set(as(ownerSession)).send({ defaultGraceDays: 3, currency: 'inr' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ defaultGraceDays: 3, currency: 'INR', businessTimezone: 'Asia/Kolkata' })

    expect((await api().get(url('/settings')).set(as(staffSession))).body.defaultGraceDays).toBe(3)

    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'settings.updated' } })
    expect(entry.actorId).toBe(owner.id)
    expect((entry.before as { defaultGraceDays: number }).defaultGraceDays).toBe(0)
    expect((entry.after as { defaultGraceDays: number }).defaultGraceDays).toBe(3)
  })

  it('rejects invalid values', async () => {
    for (const body of [{ businessTimezone: 'Nowhere/City' }, { defaultGraceDays: -1 }, { defaultGraceDays: 2.5 }, {}]) {
      const res = await api().patch(url('/settings')).set(as(ownerSession)).send(body)
      expect(res.status).toBe(400)
    }
  })
})

describe('audit log', () => {
  it('lists entries newest first with the actor, and filters by action', async () => {
    await api().post(url('/users')).set(as(ownerSession)).send(NEW_USER)
    await api().patch(url('/settings')).set(as(ownerSession)).send({ defaultGraceDays: 2 })

    const all = await api().get(url('/audit-logs')).set(as(ownerSession))
    expect(all.status).toBe(200)
    expect(all.body.data[0].action).toBe('settings.updated')
    expect(all.body.data[0].actor).toMatchObject({ id: owner.id, email: owner.email })
    expect(all.body.meta.total).toBeGreaterThanOrEqual(5) // 3 logins + 2 changes

    const filtered = await api().get(url('/audit-logs?action=user.created')).set(as(ownerSession))
    expect(filtered.body.meta.total).toBe(1)
    expect(filtered.body.data[0].entityType).toBe('user')
    expect(filtered.body.data[0].requestId).toEqual(expect.any(String))
  })

  it('never contains a password or a password hash', async () => {
    await api().post(url('/users')).set(as(ownerSession)).send(NEW_USER)
    await api().post(url(`/users/${staff.id}/reset-password`)).set(as(ownerSession)).send({ newPassword: 'reset-by-the-owner-1' })
    await api().post(url('/auth/login')).send({ email: owner.email, password: 'a-wrong-guess-123' })

    const dump = JSON.stringify(await prisma.auditLog.findMany())
    expect(dump).not.toContain(NEW_USER.password)
    expect(dump).not.toContain('reset-by-the-owner-1')
    expect(dump).not.toContain('a-wrong-guess-123')
    expect(dump).not.toMatch(/argon2/)
  })
})
