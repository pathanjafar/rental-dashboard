import type { Permission } from '@rental/shared'
import type { NextFunction, Request, Response } from 'express'
import { buildAuthContext } from '../lib/auth-context'
import { forbidden, unauthorized } from '../lib/errors'
import { prisma } from '../lib/prisma'
import { verifyAccessToken } from '../lib/tokens'

/**
 * Requires a valid access token and loads the caller's current role,
 * permission overrides and property assignments from the database.
 *
 * Loading per request (rather than trusting claims inside the token) means
 * deactivating a user or changing their permissions applies on their very next
 * call, not when their token happens to expire.
 */
export async function authenticate(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const header = req.get('authorization')
  if (!header || !header.startsWith('Bearer ')) {
    throw unauthorized('AUTH_REQUIRED', 'Sign in to continue')
  }

  const claims = await verifyAccessToken(header.slice('Bearer '.length).trim())

  const user = await prisma.user.findFirst({
    where: { id: claims.userId, isActive: true, deletedAt: null },
    select: {
      id: true,
      role: true,
      permissionOverrides: { select: { permission: true, granted: true } },
      propertyAccess: { select: { propertyId: true } },
    },
  })
  if (!user) throw unauthorized('ACCOUNT_UNAVAILABLE', 'This account is no longer active')
  // Never elevate a previous staff/admin session when its user becomes an owner.
  if (user.role === 'OWNER' && claims.role !== 'OWNER') {
    throw unauthorized('SIGN_IN_REQUIRED', 'Sign in again to use your Owner access')
  }

  req.auth = buildAuthContext(user)
  next()
}

/** Route guard. Place after `authenticate`. The caller must hold every listed permission. */
export function requirePermission(...required: Permission[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const auth = req.auth
    if (!auth) throw unauthorized('AUTH_REQUIRED', 'Sign in to continue')
    if (!required.every((p) => auth.permissions.has(p))) throw forbidden()
    next()
  }
}
