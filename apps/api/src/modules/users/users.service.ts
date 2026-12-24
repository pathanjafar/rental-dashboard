import {
  resolvePermissions,
  type CreateUserInput,
  type ListUsersQuery,
  type Paginated,
  type Permission,
  type SetPermissionOverridesInput,
  type SetPropertyAccessInput,
  type UpdateUserInput,
  type UserDetailDto,
  type UserDto,
} from '@rental/shared'
import type { AuthContext } from '../../lib/auth-context'
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors'
import { pageArgs, pageMeta, type RequestMeta } from '../../lib/http'
import { hashPassword } from '../../lib/password'
import { prisma, type Prisma } from '../../lib/prisma'
import { recordAudit } from '../audit/audit.service'
import { revokeAllForUser } from '../auth/auth.service'
import { toUserDto, userAccessInclude, type UserWithAccess } from './user.mapper'

const OWNER_IS_PROTECTED = () =>
  badRequest('OWNER_PROTECTED', "The owner account's role, status and permissions cannot be changed here")

export async function listUsers(query: ListUsersQuery): Promise<Paginated<UserDto>> {
  const where: Prisma.UserWhereInput = {
    deletedAt: null,
    ...(query.role ? { role: query.role } : {}),
    ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
    ...(query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: 'insensitive' } },
            { email: { contains: query.search, mode: 'insensitive' } },
            { phone: { contains: query.search } },
          ],
        }
      : {}),
  }

  const [total, users] = await prisma.$transaction([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      ...pageArgs(query.page, query.pageSize),
    }),
  ])

  return { data: users.map(toUserDto), meta: pageMeta(total, query.page, query.pageSize) }
}

export async function getUser(id: string): Promise<UserDetailDto> {
  return toDetail(await findUserOrThrow(id))
}

export async function createUser(input: CreateUserInput, actor: AuthContext, meta: RequestMeta): Promise<UserDetailDto> {
  if (input.role === 'OWNER' && actor.role !== 'OWNER') throw forbidden()
  // Checked up front for a clear message; the unique index is the real guard
  // and turns a simultaneous duplicate into the same 409.
  const taken = await prisma.user.findUnique({ where: { email: input.email }, select: { id: true } })
  if (taken) throw conflict('EMAIL_IN_USE', 'A user with this email already exists')

  const passwordHash = await hashPassword(input.password)

  const created = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        name: input.name,
        email: input.email,
        phone: input.phone ?? null,
        role: input.role,
        passwordHash,
      },
      include: userAccessInclude,
    })
    await recordAudit(tx, {
      actorId: actor.userId,
      action: 'user.created',
      entityType: 'user',
      entityId: user.id,
      after: toUserDto(user),
      meta,
    })
    return user
  })

  return toDetail(created)
}

export async function updateUser(
  id: string,
  input: UpdateUserInput,
  actor: AuthContext,
  meta: RequestMeta,
): Promise<UserDetailDto> {
  if (input.role === 'OWNER' && actor.role !== 'OWNER') throw forbidden()
  const updated = await prisma.$transaction(async (tx) => {
    const existing = await lockUser(tx, id)
    const changesAccess = input.role !== undefined || input.isActive !== undefined
    if (existing.role === 'OWNER' && (changesAccess || id !== actor.userId)) throw OWNER_IS_PROTECTED()
    if (input.role === 'OWNER' && (!existing.isActive || input.isActive === false)) {
      throw badRequest('OWNER_MUST_BE_ACTIVE', 'Reactivate the account before granting Owner access')
    }
    if (id === actor.userId && input.isActive === false) {
      throw badRequest('CANNOT_DEACTIVATE_SELF', 'You cannot deactivate your own account')
    }
    const accessChanged =
      (input.role !== undefined && input.role !== existing.role) ||
      (input.isActive !== undefined && input.isActive !== existing.isActive)

    const user = await tx.user.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.role !== undefined ? { role: input.role } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      },
      include: userAccessInclude,
    })
    // A changed role or a deactivation must not wait for old sessions to expire.
    if (accessChanged) await revokeAllForUser(tx, id)
    await recordAudit(tx, {
      actorId: actor.userId,
      action: 'user.updated',
      entityType: 'user',
      entityId: id,
      before: toUserDto(existing),
      after: toUserDto(user),
      meta,
    })
    return user
  })

  return toDetail(updated)
}

/** The owner sets a new password for a staff member who has lost theirs. */
export async function resetPassword(id: string, newPassword: string, actor: AuthContext, meta: RequestMeta): Promise<void> {
  const passwordHash = await hashPassword(newPassword)
  await prisma.$transaction(async (tx) => {
    const existing = await lockUser(tx, id)
    if (existing.role === 'OWNER') throw badRequest('OWNER_PROTECTED', 'Owners change their own password in Settings')
    await tx.user.update({ where: { id }, data: { passwordHash } })
    await revokeAllForUser(tx, id)
    await recordAudit(tx, {
      actorId: actor.userId,
      action: 'user.password_reset',
      entityType: 'user',
      entityId: id,
      meta,
    })
  })
}

/** Replaces the user's permission overrides with the given list. */
export async function setPermissionOverrides(
  id: string,
  input: SetPermissionOverridesInput,
  actor: AuthContext,
  meta: RequestMeta,
): Promise<UserDetailDto> {
  const updated = await prisma.$transaction(async (tx) => {
    const existing = await lockUser(tx, id)
    if (existing.role === 'OWNER') throw OWNER_IS_PROTECTED()
    await tx.userPermissionOverride.deleteMany({ where: { userId: id } })
    if (input.overrides.length > 0) {
      await tx.userPermissionOverride.createMany({
        data: input.overrides.map((o) => ({ userId: id, permission: o.permission, granted: o.granted })),
      })
    }
    const user = await tx.user.findUniqueOrThrow({ where: { id }, include: userAccessInclude })
    await recordAudit(tx, {
      actorId: actor.userId,
      action: 'user.permissions_changed',
      entityType: 'user',
      entityId: id,
      before: { overrides: sortOverrides(existing.permissionOverrides) },
      after: { overrides: sortOverrides(user.permissionOverrides) },
      meta,
    })
    return user
  })

  return toDetail(updated)
}

/** Replaces the list of properties a staff user is assigned to. */
export async function setPropertyAccess(
  id: string,
  input: SetPropertyAccessInput,
  actor: AuthContext,
  meta: RequestMeta,
): Promise<UserDetailDto> {
  if (input.propertyIds.length > 0) {
    const found = await prisma.property.findMany({
      where: { id: { in: input.propertyIds }, deletedAt: null },
      select: { id: true },
    })
    const known = new Set(found.map((p) => p.id))
    const missing = input.propertyIds.filter((propertyId) => !known.has(propertyId))
    if (missing.length > 0) {
      throw badRequest('UNKNOWN_PROPERTY', 'Some of the selected properties do not exist', { missing })
    }
  }

  const updated = await prisma.$transaction(async (tx) => {
    const existing = await lockUser(tx, id)
    if (existing.role !== 'STAFF') {
      throw badRequest('NOT_STAFF', 'Only staff users are limited to assigned properties. Owners and admins see all properties.')
    }
    await tx.userPropertyAccess.deleteMany({ where: { userId: id } })
    if (input.propertyIds.length > 0) {
      await tx.userPropertyAccess.createMany({
        data: input.propertyIds.map((propertyId) => ({ userId: id, propertyId })),
      })
    }
    const user = await tx.user.findUniqueOrThrow({ where: { id }, include: userAccessInclude })
    await recordAudit(tx, {
      actorId: actor.userId,
      action: 'user.property_access_changed',
      entityType: 'user',
      entityId: id,
      before: { propertyIds: existing.propertyAccess.map((a) => a.propertyId).sort() },
      after: { propertyIds: user.propertyAccess.map((a) => a.propertyId).sort() },
      meta,
    })
    return user
  })

  return toDetail(updated)
}

// Serialize access changes so a concurrent edit cannot bypass owner protection.
async function lockUser(tx: Prisma.TransactionClient, id: string): Promise<UserWithAccess> {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${id}::uuid FOR UPDATE`
  return findUserOrThrow(id, tx)
}

async function findUserOrThrow(id: string, db: Prisma.TransactionClient = prisma): Promise<UserWithAccess> {
  const user = await db.user.findFirst({ where: { id, deletedAt: null }, include: userAccessInclude })
  if (!user) throw notFound('User')
  return user
}

function sortOverrides(overrides: readonly { permission: string; granted: boolean }[]) {
  return [...overrides].sort((a, b) => a.permission.localeCompare(b.permission))
}

function toDetail(user: UserWithAccess): UserDetailDto {
  return {
    user: toUserDto(user),
    permissions: [...resolvePermissions(user.role, user.permissionOverrides)].sort(),
    overrides: sortOverrides(user.permissionOverrides) as { permission: Permission; granted: boolean }[],
    propertyIds: user.propertyAccess.map((a) => a.propertyId),
  }
}
