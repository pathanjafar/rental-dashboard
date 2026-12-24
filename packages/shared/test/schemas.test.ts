import { describe, expect, it } from 'vitest'
import {
  changePasswordSchema,
  createLeaseSchema,
  createUserSchema,
  localDateSchema,
  loginSchema,
  paginationQuerySchema,
  setPermissionOverridesSchema,
  setPropertyAccessSchema,
  updateSettingsSchema,
  updateUserSchema,
} from '../src'

describe('new lease selections', () => {
  const terms = { startDate: '2026-09-01', rentAmount: '10000', frequency: 'MONTHLY', firstDueDate: '2026-09-01' }

  it.each(['', 'bad-id', undefined])('rejects missing or malformed IDs (%s) with field-specific prompts', (id) => {
    const result = createLeaseSchema.safeParse({ ...terms, tenantId: id, unitId: id })
    expect(result.error?.issues).toMatchObject([
      { path: ['tenantId'], message: 'Choose a tenant for this lease.' },
      { path: ['unitId'], message: 'Choose a unit for this lease.' },
    ])
  })
})

describe('localDateSchema', () => {
  it('accepts real calendar dates only', () => {
    expect(localDateSchema.safeParse('2024-02-29').success).toBe(true)
    expect(localDateSchema.safeParse('2025-02-29').success).toBe(false)
    expect(localDateSchema.safeParse('2026-11-31').success).toBe(false)
    expect(localDateSchema.safeParse('2026-11-05T00:00:00Z').success).toBe(false)
  })
})

describe('loginSchema', () => {
  it('normalises the email and defaults to the web client', () => {
    const parsed = loginSchema.parse({ email: '  Owner@Example.COM ', password: 'x' })
    expect(parsed.email).toBe('owner@example.com')
    expect(parsed.client).toBe('web')
  })

  it('rejects a malformed email and an empty password', () => {
    expect(loginSchema.safeParse({ email: 'not-an-email', password: 'x' }).success).toBe(false)
    expect(loginSchema.safeParse({ email: 'a@b.co', password: '' }).success).toBe(false)
  })
})

describe('user schemas', () => {
  const valid = { name: 'Asha', email: 'asha@example.com', role: 'STAFF', password: 'long-enough-pass' }

  it('accepts a valid staff user', () => {
    expect(createUserSchema.safeParse(valid).success).toBe(true)
  })

  it('accepts Owner for new accounts and rejects unknown roles', () => {
    expect(createUserSchema.safeParse({ ...valid, role: 'OWNER' }).success).toBe(true)
    expect(createUserSchema.safeParse({ ...valid, role: 'UNKNOWN' }).success).toBe(false)
  })

  it('requires a password of at least 10 characters', () => {
    expect(createUserSchema.safeParse({ ...valid, password: 'short' }).success).toBe(false)
    expect(createUserSchema.safeParse({ ...valid, password: '1234567890' }).success).toBe(true)
  })

  it('an update needs at least one field and accepts promotion to Owner', () => {
    expect(updateUserSchema.safeParse({}).success).toBe(false)
    expect(updateUserSchema.safeParse({ isActive: false }).success).toBe(true)
    expect(updateUserSchema.safeParse({ role: 'OWNER' }).success).toBe(true)
  })

  it('a new password must differ from the current one', () => {
    expect(
      changePasswordSchema.safeParse({ currentPassword: 'same-password-1', newPassword: 'same-password-1' }).success,
    ).toBe(false)
    expect(
      changePasswordSchema.safeParse({ currentPassword: 'old-password-1', newPassword: 'new-password-2' }).success,
    ).toBe(true)
  })
})

describe('permission override schema', () => {
  it('accepts grantable permissions', () => {
    expect(
      setPermissionOverridesSchema.safeParse({ overrides: [{ permission: 'reports.view', granted: true }] }).success,
    ).toBe(true)
    expect(setPermissionOverridesSchema.safeParse({ overrides: [] }).success).toBe(true)
  })

  it('rejects owner-only, unknown and duplicated permissions', () => {
    expect(
      setPermissionOverridesSchema.safeParse({ overrides: [{ permission: 'users.manage', granted: true }] }).success,
    ).toBe(false)
    expect(
      setPermissionOverridesSchema.safeParse({ overrides: [{ permission: 'root.access', granted: true }] }).success,
    ).toBe(false)
    expect(
      setPermissionOverridesSchema.safeParse({
        overrides: [
          { permission: 'reports.view', granted: true },
          { permission: 'reports.view', granted: false },
        ],
      }).success,
    ).toBe(false)
  })
})

describe('other schemas', () => {
  it('property access needs unique uuids', () => {
    const id = '0193a5b0-7c3e-7000-8000-000000000001'
    expect(setPropertyAccessSchema.safeParse({ propertyIds: [id] }).success).toBe(true)
    expect(setPropertyAccessSchema.safeParse({ propertyIds: [id, id] }).success).toBe(false)
    expect(setPropertyAccessSchema.safeParse({ propertyIds: ['42'] }).success).toBe(false)
  })

  it('pagination coerces query strings, applies defaults and caps the page size', () => {
    expect(paginationQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 })
    expect(paginationQuerySchema.parse({ page: '3', pageSize: '50' })).toEqual({ page: 3, pageSize: 50 })
    expect(paginationQuerySchema.safeParse({ pageSize: '101' }).success).toBe(false)
    expect(paginationQuerySchema.safeParse({ page: '0' }).success).toBe(false)
  })

  it('settings reject an unknown timezone and a bad currency code', () => {
    expect(updateSettingsSchema.safeParse({ businessTimezone: 'Asia/Kolkata' }).success).toBe(true)
    expect(updateSettingsSchema.safeParse({ businessTimezone: 'Nowhere/City' }).success).toBe(false)
    expect(updateSettingsSchema.parse({ currency: 'inr' })).toEqual({ currency: 'INR' })
    expect(updateSettingsSchema.safeParse({ currency: 'RUPEE' }).success).toBe(false)
    expect(updateSettingsSchema.safeParse({}).success).toBe(false)
  })
})
