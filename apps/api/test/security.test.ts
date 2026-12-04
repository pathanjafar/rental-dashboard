import express from 'express'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { errorHandler } from '../src/middleware/error-handler'
import { createLoginLimiter } from '../src/modules/auth/auth.routes'
import { purgeExpiredRefreshTokens } from '../src/modules/auth/auth.service'
import { api, as, createStaffTrio, prisma, resetDb, url } from './helpers'

afterAll(async () => {
  await prisma.$disconnect()
})

describe('sign-in rate limit', () => {
  /** A bare app with only the limiter, so the real rule is exercised in isolation. */
  function limitedApp(succeed: (n: number) => boolean) {
    const app = express()
    let n = 0
    app.post('/login', createLoginLimiter({ limit: 3, windowMs: 60_000 }), (_req, res) => {
      n += 1
      res.status(succeed(n) ? 200 : 401).json({})
    })
    app.use(errorHandler)
    return app
  }

  it('blocks an address after the limit of failed attempts', async () => {
    const app = limitedApp(() => false)
    for (let i = 0; i < 3; i++) expect((await request(app).post('/login')).status).toBe(401)
    const blocked = await request(app).post('/login')
    expect(blocked.status).toBe(429)
    expect(blocked.body.error.code).toBe('RATE_LIMITED')
    expect(blocked.headers['ratelimit-policy'] ?? blocked.headers['ratelimit']).toBeDefined()
  })

  it('does not count successful sign-ins', async () => {
    const app = limitedApp(() => true)
    for (let i = 0; i < 6; i++) expect((await request(app).post('/login')).status).toBe(200)
  })
})

describe('housekeeping', () => {
  beforeEach(async () => {
    await resetDb()
  })

  it('removes refresh tokens that expired more than a week ago, and nothing else', async () => {
    const { owner } = await createStaffTrio() // three sign-ins → three live tokens
    const day = 24 * 60 * 60 * 1000
    const base = { userId: owner.id, familyId: crypto.randomUUID() }
    await prisma.refreshToken.createMany({
      data: [
        { ...base, tokenHash: 'old-expired', expiresAt: new Date(Date.now() - 10 * day) },
        { ...base, tokenHash: 'recently-expired', expiresAt: new Date(Date.now() - 2 * day) },
      ],
    })

    expect(await purgeExpiredRefreshTokens()).toBe(1)
    const left = await prisma.refreshToken.findMany({ select: { tokenHash: true } })
    expect(left.map((t) => t.tokenHash)).not.toContain('old-expired')
    expect(left.map((t) => t.tokenHash)).toContain('recently-expired')
    expect(left).toHaveLength(4)
  })
})

describe('response hardening', () => {
  beforeEach(async () => {
    await resetDb()
  })

  it('sends security headers and never caches signed-in data', async () => {
    const { ownerSession } = await createStaffTrio()
    const res = await api().get(url('/auth/me')).set(as(ownerSession))
    expect(res.headers['strict-transport-security']).toBeDefined()
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN')
    expect(res.headers['content-security-policy']).toContain("default-src 'self'")
    expect(res.headers['cache-control']).toBe('no-store')
  })

  it('rejects an oversized JSON body', async () => {
    const res = await api().post(url('/auth/login')).set('Content-Type', 'application/json').send(JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(2 * 1024 * 1024) }))
    expect(res.status).toBe(413)
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE')
  })

  it('treats SQL-looking search text as plain text', async () => {
    const { ownerSession } = await createStaffTrio()
    for (const search of ["' OR 1=1 --", '%', '_', "'; DROP TABLE payments; --", '\\']) {
      const res = await api().get(url('/obligations')).query({ search }).set(as(ownerSession))
      expect(res.status).toBe(200)
      expect(res.body.meta.total).toBe(0)
    }
    expect(await prisma.payment.count()).toBe(0) // table still there
  })

  it('rejects a non-UUID id before touching the database', async () => {
    const { ownerSession } = await createStaffTrio()
    for (const path of ['/tenants/1', "/leases/'or'1'='1", '/payments/..%2F..%2Fetc']) {
      expect((await api().get(url(path)).set(as(ownerSession))).status).toBe(400)
    }
  })
})
