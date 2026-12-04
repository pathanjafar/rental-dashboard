import { resolvePermissions, hasFullPropertyScope, type SessionDto, type UserDto } from '@rental/shared'
import type { Prisma, User } from '../../generated/prisma/client'

/** Everything needed to work out what a user may do. */
export const userAccessInclude = {
  permissionOverrides: { select: { permission: true, granted: true } },
  propertyAccess: { select: { propertyId: true } },
} satisfies Prisma.UserInclude

export type UserWithAccess = Prisma.UserGetPayload<{ include: typeof userAccessInclude }>

/** The only shape in which a user leaves the API. The password hash is never included. */
export function toUserDto(user: User): UserDto {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.role,
    isActive: user.isActive,
    lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  }
}

export function toSessionDto(user: UserWithAccess): SessionDto {
  return {
    user: toUserDto(user),
    permissions: [...resolvePermissions(user.role, user.permissionOverrides)].sort(),
    propertyScope: hasFullPropertyScope(user.role) ? 'ALL' : user.propertyAccess.map((a) => a.propertyId),
  }
}
