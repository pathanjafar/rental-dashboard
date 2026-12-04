import { describe, expect, it } from 'vitest'
import {
  OWNER_ONLY_PERMISSIONS,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  hasFullPropertyScope,
  isGrantable,
  isPermission,
  resolvePermissions,
  type Permission,
} from '../src/permissions'

const has = (set: Set<Permission>, ...perms: Permission[]) => perms.every((p) => set.has(p))

describe('role defaults', () => {
  it('owner holds every permission', () => {
    expect([...resolvePermissions('OWNER')].sort()).toEqual([...PERMISSIONS].sort())
  })

  it('admin manages properties, tenants, payments and expenses', () => {
    const admin = resolvePermissions('ADMIN')
    expect(
      has(
        admin,
        'properties.manage',
        'tenants.manage',
        'leases.manage',
        'rent.manage',
        'payments.record',
        'payments.reverse',
        'expenses.manage',
        'deposits.manage',
        'obligations.override',
      ),
    ).toBe(true)
  })

  it('admin cannot manage staff, change settings or read the audit log', () => {
    const admin = resolvePermissions('ADMIN')
    expect(admin.has('users.manage')).toBe(false)
    expect(admin.has('settings.manage')).toBe(false)
    expect(admin.has('audit.view')).toBe(false)
  })

  it('admin sees financial reports only once the owner grants them', () => {
    const admin = resolvePermissions('ADMIN')
    expect(admin.has('reports.view')).toBe(false)
    expect(admin.has('analytics.view')).toBe(false)
  })

  it('staff can add tenants and record payments and expenses', () => {
    const staff = resolvePermissions('STAFF')
    expect(
      has(staff, 'properties.view', 'tenants.view', 'tenants.create', 'payments.record', 'expenses.record', 'ledger.view'),
    ).toBe(true)
  })

  it('staff cannot edit, reverse, void or see reports', () => {
    const staff = resolvePermissions('STAFF')
    const denied: Permission[] = [
      'users.manage',
      'settings.manage',
      'audit.view',
      'properties.manage',
      'tenants.manage',
      'leases.manage',
      'rent.manage',
      'obligations.override',
      'payments.reverse',
      'expenses.manage',
      'deposits.manage',
      'reports.view',
      'analytics.view',
    ]
    for (const permission of denied) expect(staff.has(permission), permission).toBe(false)
  })

  it('every role default is a known permission and staff ⊆ admin ⊆ owner', () => {
    for (const role of ['OWNER', 'ADMIN', 'STAFF'] as const) {
      for (const permission of ROLE_PERMISSIONS[role]) expect(isPermission(permission)).toBe(true)
    }
    const admin = new Set(ROLE_PERMISSIONS.ADMIN)
    for (const permission of ROLE_PERMISSIONS.STAFF) expect(admin.has(permission), permission).toBe(true)
  })
})

describe('per-user overrides', () => {
  it('grants an extra permission', () => {
    const admin = resolvePermissions('ADMIN', [{ permission: 'reports.view', granted: true }])
    expect(admin.has('reports.view')).toBe(true)
    expect(admin.has('analytics.view')).toBe(false)
  })

  it('takes a default permission away', () => {
    const admin = resolvePermissions('ADMIN', [{ permission: 'payments.reverse', granted: false }])
    expect(admin.has('payments.reverse')).toBe(false)
    expect(admin.has('payments.record')).toBe(true)
  })

  it('never hands out an owner-only permission, even if such a row exists', () => {
    for (const permission of OWNER_ONLY_PERMISSIONS) {
      expect(isGrantable(permission)).toBe(false)
      expect(resolvePermissions('ADMIN', [{ permission, granted: true }]).has(permission)).toBe(false)
      expect(resolvePermissions('STAFF', [{ permission, granted: true }]).has(permission)).toBe(false)
    }
  })

  it('cannot reduce the owner', () => {
    const owner = resolvePermissions(
      'OWNER',
      PERMISSIONS.map((permission) => ({ permission, granted: false })),
    )
    expect(owner.size).toBe(PERMISSIONS.length)
  })

  it('ignores unknown permission names', () => {
    const staff = resolvePermissions('STAFF', [{ permission: 'everything.allowed', granted: true }])
    expect([...staff].sort()).toEqual([...ROLE_PERMISSIONS.STAFF].sort())
  })

  it('does not mutate the role defaults', () => {
    const before = [...ROLE_PERMISSIONS.STAFF]
    resolvePermissions('STAFF', [{ permission: 'reports.view', granted: true }])
    expect([...ROLE_PERMISSIONS.STAFF]).toEqual(before)
  })
})

describe('property scope', () => {
  it('owner and admin see all properties; staff only assigned ones', () => {
    expect(hasFullPropertyScope('OWNER')).toBe(true)
    expect(hasFullPropertyScope('ADMIN')).toBe(true)
    expect(hasFullPropertyScope('STAFF')).toBe(false)
  })
})
