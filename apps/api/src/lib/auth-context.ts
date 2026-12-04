import { hasFullPropertyScope, resolvePermissions, type Permission, type Role } from '@rental/shared'
import { forbidden, notFound } from './errors'

/** Who is making the request and what they may do. Built fresh for every request. */
export interface AuthContext {
  userId: string
  role: Role
  permissions: ReadonlySet<Permission>
  /** `ALL` for owner and admin; for staff, the ids of their assigned properties. */
  propertyScope: 'ALL' | readonly string[]
}

interface UserAccessRecord {
  id: string
  role: Role
  permissionOverrides: readonly { permission: string; granted: boolean }[]
  propertyAccess: readonly { propertyId: string }[]
}

export function buildAuthContext(user: UserAccessRecord): AuthContext {
  return {
    userId: user.id,
    role: user.role,
    permissions: resolvePermissions(user.role, user.permissionOverrides),
    propertyScope: hasFullPropertyScope(user.role) ? 'ALL' : user.propertyAccess.map((a) => a.propertyId),
  }
}

export function assertPermission(auth: AuthContext, permission: Permission): void {
  if (!auth.permissions.has(permission)) throw forbidden()
}

export function canAccessProperty(auth: AuthContext, propertyId: string): boolean {
  return auth.propertyScope === 'ALL' || auth.propertyScope.includes(propertyId)
}

/**
 * Throws 404 — not 403 — when a staff user reaches for a property outside their
 * assignment, so the response does not confirm that the record exists.
 */
export function assertPropertyAccess(auth: AuthContext, propertyId: string, what = 'Property'): void {
  if (!canAccessProperty(auth, propertyId)) throw notFound(what)
}

/**
 * A Prisma filter for a property-id column. `undefined` means "no restriction".
 * For staff with no assignments this is `{ in: [] }`, which matches nothing.
 *
 *   where: { propertyId: propertyIdFilter(auth) }
 */
export function propertyIdFilter(auth: AuthContext): { in: string[] } | undefined {
  return auth.propertyScope === 'ALL' ? undefined : { in: [...auth.propertyScope] }
}
