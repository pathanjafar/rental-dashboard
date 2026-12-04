import { describe, expect, it } from 'vitest'
import {
  assertPermission,
  assertPropertyAccess,
  buildAuthContext,
  canAccessProperty,
  propertyIdFilter,
} from '../src/lib/auth-context'
import { AppError } from '../src/lib/errors'
import { assertSafeTestDatabase } from './safety'

const P1 = '0193a5b0-7c3e-7000-8000-000000000001'
const P2 = '0193a5b0-7c3e-7000-8000-000000000002'

const user = (role: 'OWNER' | 'ADMIN' | 'STAFF', propertyIds: string[] = [], overrides: { permission: string; granted: boolean }[] = []) =>
  buildAuthContext({
    id: 'user-1',
    role,
    permissionOverrides: overrides,
    propertyAccess: propertyIds.map((propertyId) => ({ propertyId })),
  })

describe('property scope', () => {
  it('owner and admin reach every property, whatever assignments exist', () => {
    for (const role of ['OWNER', 'ADMIN'] as const) {
      const auth = user(role, [P1])
      expect(auth.propertyScope).toBe('ALL')
      expect(canAccessProperty(auth, P2)).toBe(true)
      expect(propertyIdFilter(auth)).toBeUndefined()
    }
  })

  it('staff reach only their assigned properties', () => {
    const auth = user('STAFF', [P1])
    expect(canAccessProperty(auth, P1)).toBe(true)
    expect(canAccessProperty(auth, P2)).toBe(false)
    expect(propertyIdFilter(auth)).toEqual({ in: [P1] })
  })

  it('staff with no assignments match nothing — not everything', () => {
    const auth = user('STAFF')
    expect(canAccessProperty(auth, P1)).toBe(false)
    // { in: [] } matches no rows. `undefined` here would mean "no filter" and expose all data.
    expect(propertyIdFilter(auth)).toEqual({ in: [] })
  })

  it('an out-of-scope property looks like it does not exist (404, not 403)', () => {
    const auth = user('STAFF', [P1])
    expect(() => assertPropertyAccess(auth, P1)).not.toThrow()
    try {
      assertPropertyAccess(auth, P2)
      expect.unreachable()
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).status).toBe(404)
    }
  })
})

describe('permission assertions', () => {
  it('passes when held and throws 403 when not', () => {
    const staff = user('STAFF')
    expect(() => assertPermission(staff, 'payments.record')).not.toThrow()
    try {
      assertPermission(staff, 'payments.reverse')
      expect.unreachable()
    } catch (err) {
      expect((err as AppError).status).toBe(403)
    }
  })

  it('applies overrides', () => {
    const admin = user('ADMIN', [], [{ permission: 'reports.view', granted: true }])
    expect(() => assertPermission(admin, 'reports.view')).not.toThrow()
  })
})

describe('test database guard', () => {
  it('accepts only a local database whose name ends in _test', () => {
    expect(() => assertSafeTestDatabase('postgresql://u:p@127.0.0.1:5433/rental_test')).not.toThrow()
    expect(() => assertSafeTestDatabase('postgresql://u:p@localhost:5432/anything_test?schema=public')).not.toThrow()
  })

  it('refuses a development, production or remote database', () => {
    expect(() => assertSafeTestDatabase('postgresql://u:p@127.0.0.1:5433/rental_dev')).toThrow(/_test/)
    expect(() => assertSafeTestDatabase('postgresql://u:p@db.example.com:5432/rental_test')).toThrow(/not local/)
    expect(() => assertSafeTestDatabase('postgresql://u:p@10.0.0.5:5432/prod')).toThrow()
    expect(() => assertSafeTestDatabase(undefined)).toThrow()
    expect(() => assertSafeTestDatabase('not a url')).toThrow()
  })
})
