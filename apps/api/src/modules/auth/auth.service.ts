import { randomUUID } from 'node:crypto'
import type { ChangePasswordInput, LoginInput, SessionDto } from '@rental/shared'
import { badRequest, unauthorized } from '../../lib/errors'
import type { RequestMeta } from '../../lib/http'
import { getDecoyHash, hashPassword, verifyPassword } from '../../lib/password'
import { prisma, type Db } from '../../lib/prisma'
import {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_MS,
  generateRefreshToken,
  hashRefreshToken,
  signAccessToken,
} from '../../lib/tokens'
import { recordAudit } from '../audit/audit.service'
import { toSessionDto, userAccessInclude, type UserWithAccess } from '../users/user.mapper'

export interface IssuedSession extends SessionDto {
  accessToken: string
  expiresIn: number
  /** Raw refresh token. The controller decides whether it goes in a cookie or the body. */
  refreshToken: string
}

const INVALID_CREDENTIALS = () => unauthorized('INVALID_CREDENTIALS', 'Email or password is incorrect')
const INVALID_REFRESH = () => unauthorized('INVALID_REFRESH_TOKEN', 'Your session has ended. Sign in again')

export async function login(input: LoginInput, meta: RequestMeta): Promise<IssuedSession> {
  const user = await prisma.user.findFirst({
    where: { email: input.email, deletedAt: null },
    include: userAccessInclude,
  })

  // Always run one verification, even for an unknown email, so timing is uniform.
  const passwordOk = await verifyPassword(user?.passwordHash ?? (await getDecoyHash()), input.password)

  if (!user || !passwordOk || !user.isActive) {
    await recordAudit(prisma, {
      actorId: null,
      action: 'auth.login_failed',
      entityType: 'user',
      entityId: user?.id ?? null,
      after: {
        email: input.email,
        reason: !user ? 'unknown_email' : !passwordOk ? 'wrong_password' : 'account_inactive',
      },
      meta,
    })
    // One message for every failure: the caller learns nothing about which part was wrong.
    throw INVALID_CREDENTIALS()
  }

  const refreshToken = await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } })
    const issued = await issueRefreshToken(tx, user.id, randomUUID(), meta)
    await recordAudit(tx, { actorId: user.id, action: 'auth.login', entityType: 'user', entityId: user.id, meta })
    return issued.token
  })

  return buildSession(user, refreshToken)
}

/**
 * Exchanges a refresh token for a new access token and a new refresh token.
 * Each refresh token works exactly once. If one that has already been used
 * turns up again it has leaked, so every token descended from the same login
 * is revoked and the user must sign in again.
 */
export async function refresh(rawToken: string, meta: RequestMeta): Promise<IssuedSession> {
  const existing = await prisma.refreshToken.findUnique({
    where: { tokenHash: hashRefreshToken(rawToken) },
    include: { user: { include: userAccessInclude } },
  })
  if (!existing) throw INVALID_REFRESH()

  const now = new Date()
  const { user } = existing

  if (existing.revokedAt) {
    await revokeFamily(prisma, existing.familyId)
    await recordAudit(prisma, {
      actorId: null,
      action: 'auth.refresh_token_reuse',
      entityType: 'user',
      entityId: user.id,
      after: { familyId: existing.familyId },
      meta,
    })
    throw INVALID_REFRESH()
  }

  if (existing.expiresAt <= now) throw INVALID_REFRESH()

  if (!user.isActive || user.deletedAt) {
    await revokeFamily(prisma, existing.familyId)
    throw INVALID_REFRESH()
  }

  const nextToken = await prisma.$transaction(async (tx) => {
    // Conditional update = atomic claim. Of two concurrent requests carrying
    // the same token, only one can flip revoked_at from NULL.
    const claimed = await tx.refreshToken.updateMany({
      where: { id: existing.id, revokedAt: null },
      data: { revokedAt: now },
    })
    if (claimed.count !== 1) throw INVALID_REFRESH()

    const issued = await issueRefreshToken(tx, user.id, existing.familyId, meta)
    await tx.refreshToken.update({ where: { id: existing.id }, data: { replacedById: issued.id } })
    return issued.token
  })

  return buildSession(user, nextToken)
}

/** Ends the session the token belongs to. Unknown tokens are ignored: logging out twice is not an error. */
export async function logout(rawToken: string | undefined, meta: RequestMeta): Promise<void> {
  if (!rawToken) return
  const existing = await prisma.refreshToken.findUnique({ where: { tokenHash: hashRefreshToken(rawToken) } })
  if (!existing) return

  await prisma.$transaction(async (tx) => {
    await revokeFamily(tx, existing.familyId)
    await recordAudit(tx, {
      actorId: existing.userId,
      action: 'auth.logout',
      entityType: 'user',
      entityId: existing.userId,
      meta,
    })
  })
}

export async function getSession(userId: string): Promise<SessionDto> {
  const user = await prisma.user.findFirst({
    where: { id: userId, isActive: true, deletedAt: null },
    include: userAccessInclude,
  })
  if (!user) throw unauthorized('ACCOUNT_UNAVAILABLE', 'This account is no longer active')
  return toSessionDto(user)
}

/** Changes the caller's own password and signs them out everywhere. */
export async function changePassword(userId: string, input: ChangePasswordInput, meta: RequestMeta): Promise<void> {
  const user = await prisma.user.findFirst({ where: { id: userId, isActive: true, deletedAt: null } })
  if (!user) throw unauthorized('ACCOUNT_UNAVAILABLE', 'This account is no longer active')

  if (!(await verifyPassword(user.passwordHash, input.currentPassword))) {
    throw badRequest('WRONG_PASSWORD', 'Current password is incorrect')
  }

  const passwordHash = await hashPassword(input.newPassword)
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { passwordHash } })
    await revokeAllForUser(tx, userId)
    await recordAudit(tx, {
      actorId: userId,
      action: 'user.password_changed',
      entityType: 'user',
      entityId: userId,
      meta,
    })
  })
}

/**
 * Deletes refresh tokens that expired more than a week ago. Recently expired
 * ones are kept for a while so a replayed token is still recognised as reuse.
 */
export async function purgeExpiredRefreshTokens(): Promise<number> {
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
  const result = await prisma.refreshToken.deleteMany({ where: { expiresAt: { lt: cutoff } } })
  return result.count
}

/** Signs a user out of every device. Used whenever their access changes. */
export async function revokeAllForUser(db: Db, userId: string): Promise<void> {
  await db.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } })
}

async function revokeFamily(db: Db, familyId: string): Promise<void> {
  await db.refreshToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date() } })
}

async function issueRefreshToken(
  db: Db,
  userId: string,
  familyId: string,
  meta: RequestMeta,
): Promise<{ id: string; token: string }> {
  const { token, tokenHash } = generateRefreshToken()
  const row = await db.refreshToken.create({
    data: {
      userId,
      tokenHash,
      familyId,
      expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
      userAgent: meta.userAgent,
      ip: meta.ip,
    },
    select: { id: true },
  })
  return { id: row.id, token }
}

async function buildSession(user: UserWithAccess, refreshToken: string): Promise<IssuedSession> {
  return {
    ...toSessionDto(user),
    accessToken: await signAccessToken({ userId: user.id, role: user.role }),
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    refreshToken,
  }
}
