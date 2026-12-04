import { createHash } from 'node:crypto'
import { SignJWT } from 'jose'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import {
  TEST_PASSWORD,
  api,
  bearer,
  createUser,
  loginAs,
  prisma,
  rawRefreshCookie,
  refreshCookieOf,
  resetDb,
  url,
} from './helpers'

const OWNER_EMAIL = 'owner@test.local'

beforeEach(async () => {
  await resetDb()
  await createUser({ role: 'OWNER', email: OWNER_EMAIL, name: 'Olivia Owner' })
})

afterAll(async () => {
  await prisma.$disconnect()
})

describe('POST /auth/login', () => {
  it('signs a web user in: access token in the body, refresh token only in an httpOnly cookie', async () => {
    const res = await api().post(url('/auth/login')).send({ email: OWNER_EMAIL, password: TEST_PASSWORD })

    expect(res.status).toBe(200)
    expect(res.body.accessToken).toEqual(expect.any(String))
    expect(res.body.expiresIn).toBe(15 * 60)
    expect(res.body.user).toMatchObject({ email: OWNER_EMAIL, role: 'OWNER', name: 'Olivia Owner', isActive: true })
    expect(res.body.permissions).toContain('users.manage')
    expect(res.body.propertyScope).toBe('ALL')
    expect(res.body).not.toHaveProperty('refreshToken')

    const cookie = rawRefreshCookie(res)
    expect(cookie).toBeDefined()
    expect(cookie).toMatch(/HttpOnly/i)
    expect(cookie).toMatch(/SameSite=Strict/i)
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/i)
  })

  it('gives a mobile client its refresh token in the body and sets no cookie', async () => {
    const res = await api()
      .post(url('/auth/login'))
      .send({ email: OWNER_EMAIL, password: TEST_PASSWORD, client: 'mobile' })

    expect(res.status).toBe(200)
    expect(res.body.refreshToken).toEqual(expect.any(String))
    expect(rawRefreshCookie(res)).toBeUndefined()
  })

  it('never returns the password hash', async () => {
    const res = await api().post(url('/auth/login')).send({ email: OWNER_EMAIL, password: TEST_PASSWORD })
    const body = JSON.stringify(res.body)
    expect(body).not.toMatch(/passwordHash|password_hash|argon2/i)
  })

  it('treats the email as case-insensitive', async () => {
    const res = await api().post(url('/auth/login')).send({ email: 'OWNER@Test.Local', password: TEST_PASSWORD })
    expect(res.status).toBe(200)
  })

  it('records the login time and an audit entry', async () => {
    await loginAs(OWNER_EMAIL)
    const user = await prisma.user.findUniqueOrThrow({ where: { email: OWNER_EMAIL } })
    expect(user.lastLoginAt).toBeInstanceOf(Date)
    const entry = await prisma.auditLog.findFirst({ where: { action: 'auth.login' } })
    expect(entry).toMatchObject({ actorId: user.id, entityType: 'user', entityId: user.id })
  })

  it('gives the same answer for a wrong password, an unknown email and a disabled account', async () => {
    await createUser({ role: 'STAFF', email: 'disabled@test.local', isActive: false })

    const wrongPassword = await api().post(url('/auth/login')).send({ email: OWNER_EMAIL, password: 'not-the-password' })
    const unknownEmail = await api().post(url('/auth/login')).send({ email: 'nobody@test.local', password: TEST_PASSWORD })
    const disabled = await api().post(url('/auth/login')).send({ email: 'disabled@test.local', password: TEST_PASSWORD })

    for (const res of [wrongPassword, unknownEmail, disabled]) {
      expect(res.status).toBe(401)
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS')
      expect(res.body.error.message).toBe(wrongPassword.body.error.message)
      expect(rawRefreshCookie(res)).toBeUndefined()
    }

    const failures = await prisma.auditLog.findMany({ where: { action: 'auth.login_failed' }, orderBy: { createdAt: 'asc' } })
    expect(failures.map((f) => (f.after as { reason: string }).reason)).toEqual([
      'wrong_password',
      'unknown_email',
      'account_inactive',
    ])
    // The attempted password must never be written anywhere.
    expect(JSON.stringify(failures)).not.toContain('not-the-password')
  })

  it('rejects malformed input with field-level details', async () => {
    const res = await api().post(url('/auth/login')).send({ email: 'not-an-email' })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('VALIDATION_ERROR')
    const paths = res.body.error.details.map((d: { path: string }) => d.path)
    expect(paths).toEqual(expect.arrayContaining(['email', 'password']))
    expect(res.body.error.requestId).toEqual(expect.any(String))
  })

  it('rejects a body that is not valid JSON', async () => {
    const res = await api().post(url('/auth/login')).set('Content-Type', 'application/json').send('{"email":')
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('MALFORMED_REQUEST')
  })
})

describe('access tokens', () => {
  it('GET /auth/me returns the signed-in user', async () => {
    const { accessToken } = await loginAs(OWNER_EMAIL)
    const res = await api().get(url('/auth/me')).set('Authorization', bearer(accessToken))
    expect(res.status).toBe(200)
    expect(res.body.user.email).toBe(OWNER_EMAIL)
    expect(res.body).not.toHaveProperty('accessToken')
  })

  it('requires a token', async () => {
    const res = await api().get(url('/auth/me'))
    expect(res.status).toBe(401)
    expect(res.body.error.code).toBe('AUTH_REQUIRED')
  })

  it('rejects garbage and tampered tokens', async () => {
    const { accessToken } = await loginAs(OWNER_EMAIL)
    const [header, payload, signature] = accessToken.split('.')
    const forgedPayload = Buffer.from(JSON.stringify({ sub: 'someone-else', role: 'OWNER' })).toString('base64url')

    for (const token of ['garbage', `${header}.${forgedPayload}.${signature}`, `${header}.${payload}.AAAA`]) {
      const res = await api().get(url('/auth/me')).set('Authorization', bearer(token))
      expect(res.status).toBe(401)
      expect(res.body.error.code).toBe('INVALID_TOKEN')
    }
  })

  it('rejects a token signed with a different key', async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email: OWNER_EMAIL } })
    const forged = await new SignJWT({ role: 'OWNER' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user.id)
      .setIssuer('rental-api')
      .setAudience('rental-app')
      .setIssuedAt()
      .setExpirationTime('15m')
      .sign(new TextEncoder().encode('an-attacker-chosen-secret-of-sufficient-length'))

    const res = await api().get(url('/auth/me')).set('Authorization', bearer(forged))
    expect(res.status).toBe(401)
    expect(res.body.error.code).toBe('INVALID_TOKEN')
  })

  it('rejects an unsigned ("alg: none") token', async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email: OWNER_EMAIL } })
    const enc = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')
    const now = Math.floor(Date.now() / 1000)
    const unsigned = `${enc({ alg: 'none', typ: 'JWT' })}.${enc({ sub: user.id, role: 'OWNER', iss: 'rental-api', aud: 'rental-app', exp: now + 600 })}.`

    const res = await api().get(url('/auth/me')).set('Authorization', bearer(unsigned))
    expect(res.status).toBe(401)
  })

  it('rejects an expired token', async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email: OWNER_EMAIL } })
    const now = Math.floor(Date.now() / 1000)
    const expired = await new SignJWT({ role: 'OWNER' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user.id)
      .setIssuer('rental-api')
      .setAudience('rental-app')
      .setIssuedAt(now - 3600)
      .setExpirationTime(now - 1800)
      .sign(new TextEncoder().encode(process.env.JWT_ACCESS_SECRET))

    const res = await api().get(url('/auth/me')).set('Authorization', bearer(expired))
    expect(res.status).toBe(401)
    expect(res.body.error.code).toBe('TOKEN_EXPIRED')
  })

  it('stops working the moment the account is deactivated', async () => {
    const staff = await createUser({ role: 'STAFF', email: 'staff@test.local' })
    const { accessToken } = await loginAs('staff@test.local')
    expect((await api().get(url('/auth/me')).set('Authorization', bearer(accessToken))).status).toBe(200)

    await prisma.user.update({ where: { id: staff.id }, data: { isActive: false } })

    const res = await api().get(url('/auth/me')).set('Authorization', bearer(accessToken))
    expect(res.status).toBe(401)
    expect(res.body.error.code).toBe('ACCOUNT_UNAVAILABLE')
  })
})

describe('POST /auth/refresh', () => {
  it('stores only a hash of the refresh token', async () => {
    const { refreshToken } = await loginAs(OWNER_EMAIL)
    const rows = await prisma.refreshToken.findMany()
    expect(rows).toHaveLength(1)
    expect(rows[0]!.tokenHash).not.toBe(refreshToken)
    expect(rows[0]!.tokenHash).toBe(createHash('sha256').update(refreshToken).digest('hex'))
  })

  it('rotates: issues a new access token and a new cookie, and retires the old one', async () => {
    const session = await loginAs(OWNER_EMAIL)

    const res = await api().post(url('/auth/refresh')).set('Cookie', session.cookie)
    expect(res.status).toBe(200)
    expect(res.body.accessToken).toEqual(expect.any(String))
    expect(res.body).not.toHaveProperty('refreshToken')

    const newCookie = refreshCookieOf(res)
    expect(newCookie).toBeDefined()
    expect(newCookie).not.toBe(session.cookie)

    const me = await api().get(url('/auth/me')).set('Authorization', bearer(res.body.accessToken))
    expect(me.status).toBe(200)

    const rows = await prisma.refreshToken.findMany({ orderBy: { createdAt: 'asc' } })
    expect(rows).toHaveLength(2)
    expect(rows[0]!.revokedAt).toBeInstanceOf(Date)
    expect(rows[0]!.replacedById).toBe(rows[1]!.id)
    expect(rows[1]!.revokedAt).toBeNull()
    expect(rows[1]!.familyId).toBe(rows[0]!.familyId)
  })

  it('a mobile client refreshes through the body and gets the new token in the body', async () => {
    const login = await api()
      .post(url('/auth/login'))
      .send({ email: OWNER_EMAIL, password: TEST_PASSWORD, client: 'mobile' })

    const res = await api().post(url('/auth/refresh')).send({ refreshToken: login.body.refreshToken })
    expect(res.status).toBe(200)
    expect(res.body.refreshToken).toEqual(expect.any(String))
    expect(res.body.refreshToken).not.toBe(login.body.refreshToken)
    expect(rawRefreshCookie(res)).toBeUndefined()
  })

  it('replaying a used token is treated as theft: the whole session is revoked', async () => {
    const session = await loginAs(OWNER_EMAIL)
    const rotated = await api().post(url('/auth/refresh')).set('Cookie', session.cookie)
    const newCookie = refreshCookieOf(rotated)!

    // The old token turns up again.
    const replay = await api().post(url('/auth/refresh')).set('Cookie', session.cookie)
    expect(replay.status).toBe(401)
    expect(replay.body.error.code).toBe('INVALID_REFRESH_TOKEN')
    expect(await prisma.refreshToken.count({ where: { revokedAt: null } })).toBe(0)
    expect(await prisma.auditLog.count({ where: { action: 'auth.refresh_token_reuse' } })).toBe(1)

    // The legitimately rotated token died with it.
    const afterwards = await api().post(url('/auth/refresh')).set('Cookie', newCookie)
    expect(afterwards.status).toBe(401)
  })

  it('two simultaneous refreshes with one token cannot both succeed', async () => {
    const session = await loginAs(OWNER_EMAIL)
    const results = await Promise.all([
      api().post(url('/auth/refresh')).set('Cookie', session.cookie),
      api().post(url('/auth/refresh')).set('Cookie', session.cookie),
    ])
    const succeeded = results.filter((r) => r.status === 200)
    expect(succeeded.length).toBeLessThanOrEqual(1)
    expect(results.filter((r) => r.status === 401).length).toBeGreaterThanOrEqual(1)
  })

  it('rejects a missing, unknown or expired token', async () => {
    expect((await api().post(url('/auth/refresh'))).status).toBe(401)
    expect((await api().post(url('/auth/refresh')).send({ refreshToken: 'made-up-token' })).status).toBe(401)

    const session = await loginAs(OWNER_EMAIL)
    await prisma.refreshToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } })
    const res = await api().post(url('/auth/refresh')).set('Cookie', session.cookie)
    expect(res.status).toBe(401)
    expect(res.body.error.code).toBe('INVALID_REFRESH_TOKEN')
  })

  it('refuses to refresh for a deactivated user', async () => {
    const staff = await createUser({ role: 'STAFF', email: 'staff@test.local' })
    const session = await loginAs('staff@test.local')
    await prisma.user.update({ where: { id: staff.id }, data: { isActive: false } })

    const res = await api().post(url('/auth/refresh')).set('Cookie', session.cookie)
    expect(res.status).toBe(401)
  })
})

describe('POST /auth/logout', () => {
  it('ends the session and clears the cookie', async () => {
    const session = await loginAs(OWNER_EMAIL)

    const res = await api().post(url('/auth/logout')).set('Cookie', session.cookie)
    expect(res.status).toBe(204)
    expect(rawRefreshCookie(res)).toMatch(/rental_rt=;/)

    const refresh = await api().post(url('/auth/refresh')).set('Cookie', session.cookie)
    expect(refresh.status).toBe(401)
    expect(await prisma.auditLog.count({ where: { action: 'auth.logout' } })).toBe(1)
  })

  it('is harmless when repeated or called without a session', async () => {
    const session = await loginAs(OWNER_EMAIL)
    expect((await api().post(url('/auth/logout')).set('Cookie', session.cookie)).status).toBe(204)
    expect((await api().post(url('/auth/logout')).set('Cookie', session.cookie)).status).toBe(204)
    expect((await api().post(url('/auth/logout'))).status).toBe(204)
  })

  it('does not sign the user out of their other devices', async () => {
    const laptop = await loginAs(OWNER_EMAIL)
    const phone = await loginAs(OWNER_EMAIL)

    await api().post(url('/auth/logout')).set('Cookie', laptop.cookie)

    expect((await api().post(url('/auth/refresh')).set('Cookie', phone.cookie)).status).toBe(200)
  })
})

describe('POST /auth/change-password', () => {
  const NEW_PASSWORD = 'a-brand-new-passphrase'

  it('requires the current password', async () => {
    const { accessToken } = await loginAs(OWNER_EMAIL)
    const res = await api()
      .post(url('/auth/change-password'))
      .set('Authorization', bearer(accessToken))
      .send({ currentPassword: 'wrong-current-password', newPassword: NEW_PASSWORD })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('WRONG_PASSWORD')
  })

  it('rejects a weak new password', async () => {
    const { accessToken } = await loginAs(OWNER_EMAIL)
    const res = await api()
      .post(url('/auth/change-password'))
      .set('Authorization', bearer(accessToken))
      .send({ currentPassword: TEST_PASSWORD, newPassword: 'short' })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('VALIDATION_ERROR')
  })

  it('changes the password and signs out every device', async () => {
    const laptop = await loginAs(OWNER_EMAIL)
    const phone = await loginAs(OWNER_EMAIL)

    const res = await api()
      .post(url('/auth/change-password'))
      .set('Authorization', bearer(laptop.accessToken))
      .send({ currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD })
    expect(res.status).toBe(204)

    // Old password no longer works; new one does.
    expect((await api().post(url('/auth/login')).send({ email: OWNER_EMAIL, password: TEST_PASSWORD })).status).toBe(401)
    expect((await api().post(url('/auth/login')).send({ email: OWNER_EMAIL, password: NEW_PASSWORD })).status).toBe(200)

    // Both earlier sessions are dead.
    expect((await api().post(url('/auth/refresh')).set('Cookie', laptop.cookie)).status).toBe(401)
    expect((await api().post(url('/auth/refresh')).set('Cookie', phone.cookie)).status).toBe(401)

    const entry = await prisma.auditLog.findFirst({ where: { action: 'user.password_changed' } })
    expect(entry).not.toBeNull()
    expect(JSON.stringify(entry)).not.toContain(NEW_PASSWORD)
  })

  it('requires being signed in', async () => {
    const res = await api()
      .post(url('/auth/change-password'))
      .send({ currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD })
    expect(res.status).toBe(401)
  })
})

describe('general API behaviour', () => {
  it('reports health', async () => {
    const res = await api().get('/health')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ status: 'ok', database: 'ok' })
  })

  it('returns a JSON 404 for unknown routes', async () => {
    const res = await api().get(url('/does-not-exist'))
    expect(res.status).toBe(404)
    expect(res.body.error.code).toBe('ROUTE_NOT_FOUND')
  })

  it('tags every response with a request id and hides the framework', async () => {
    const res = await api().get('/health')
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/)
    expect(res.headers['x-powered-by']).toBeUndefined()
    expect(res.headers['x-content-type-options']).toBe('nosniff')
  })

  it('only allows configured browser origins', async () => {
    const allowed = await api().get('/health').set('Origin', 'http://localhost:5173')
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:5173')

    const other = await api().get('/health').set('Origin', 'https://evil.example')
    expect(other.headers['access-control-allow-origin']).toBeUndefined()
  })
})
