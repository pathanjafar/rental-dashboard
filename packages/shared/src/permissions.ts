import type { Role } from './enums'

/**
 * Every protected API route names exactly one of these. The API enforces them;
 * the web and mobile apps read the same list only to decide what to show.
 */
export const PERMISSIONS = [
  'users.manage',
  'settings.manage',
  'audit.view',

  'properties.view',
  'properties.manage',

  'tenants.view',
  'tenants.create',
  'tenants.manage',

  'leases.view',
  'leases.manage',
  'rent.manage',

  'obligations.view',
  'obligations.override',

  'payments.view',
  'payments.record',
  'payments.reverse',

  'expenses.view',
  'expenses.record',
  'expenses.manage',

  'deposits.view',
  'deposits.manage',

  'ledger.view',
  'reports.view',
  'analytics.view',
] as const

export type Permission = (typeof PERMISSIONS)[number]

/** Held by the owner alone. Cannot be granted to anyone through an override. */
export const OWNER_ONLY_PERMISSIONS: readonly Permission[] = ['users.manage', 'settings.manage', 'audit.view']

const ADMIN_DEFAULTS: readonly Permission[] = [
  'properties.view',
  'properties.manage',
  'tenants.view',
  'tenants.create',
  'tenants.manage',
  'leases.view',
  'leases.manage',
  'rent.manage',
  'obligations.view',
  'obligations.override',
  'payments.view',
  'payments.record',
  'payments.reverse',
  'expenses.view',
  'expenses.record',
  'expenses.manage',
  'deposits.view',
  'deposits.manage',
  'ledger.view',
  // reports.view and analytics.view are off until the owner grants them.
]

const STAFF_DEFAULTS: readonly Permission[] = [
  'properties.view',
  'tenants.view',
  'tenants.create',
  'leases.view',
  'obligations.view',
  'payments.view',
  'payments.record',
  'expenses.view',
  'expenses.record',
  'ledger.view',
]

export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  OWNER: PERMISSIONS,
  ADMIN: ADMIN_DEFAULTS,
  STAFF: STAFF_DEFAULTS,
}

export interface PermissionOverride {
  permission: string
  granted: boolean
}

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value)
}

/** True when the owner is allowed to switch this permission on or off for another user. */
export function isGrantable(permission: Permission): boolean {
  return !OWNER_ONLY_PERMISSIONS.includes(permission)
}

/**
 * Effective permissions = role defaults, then per-user overrides on top.
 * The owner always has everything; overrides never reduce an owner and never
 * hand out an owner-only permission, even if such a row exists in the database.
 */
export function resolvePermissions(role: Role, overrides: readonly PermissionOverride[] = []): Set<Permission> {
  const effective = new Set<Permission>(ROLE_PERMISSIONS[role])
  if (role === 'OWNER') return effective

  for (const { permission, granted } of overrides) {
    if (!isPermission(permission) || !isGrantable(permission)) continue
    if (granted) effective.add(permission)
    else effective.delete(permission)
  }
  return effective
}

/**
 * Owner and admin see every property. Staff see only the properties assigned to
 * them, and every query made on their behalf must be filtered accordingly.
 */
export function hasFullPropertyScope(role: Role): boolean {
  return role === 'OWNER' || role === 'ADMIN'
}
