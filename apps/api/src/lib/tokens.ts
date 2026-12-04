import { createHash, randomBytes } from 'node:crypto'
import { ROLES, type Role } from '@rental/shared'
import { SignJWT, errors as joseErrors, jwtVerify } from 'jose'
import { env } from '../config/env'
import { unauthorized } from './errors'

const ISSUER = 'rental-api'
const AUDIENCE = 'rental-app'
const ALGORITHM = 'HS256'
const secret = new TextEncoder().encode(env.JWT_ACCESS_SECRET)

export const ACCESS_TOKEN_TTL_SECONDS = env.ACCESS_TOKEN_TTL_MINUTES * 60
export const REFRESH_TOKEN_TTL_MS = env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000

export interface AccessClaims {
  userId: string
  role: Role
}

/**
 * The access token only proves identity for a few minutes. Permissions are NOT
 * baked into it: they are re-read from the database on every request, so a
 * deactivated user or a revoked permission takes effect immediately.
 */
export function signAccessToken(claims: AccessClaims): Promise<string> {
  return new SignJWT({ role: claims.role })
    .setProtectedHeader({ alg: ALGORITHM })
    .setSubject(claims.userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
    .sign(secret)
}

export async function verifyAccessToken(token: string): Promise<AccessClaims> {
  try {
    const { payload } = await jwtVerify(token, secret, {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: [ALGORITHM],
    })
    const role = payload.role
    if (typeof payload.sub !== 'string' || typeof role !== 'string' || !(ROLES as readonly string[]).includes(role)) {
      throw unauthorized('INVALID_TOKEN', 'Access token is not valid')
    }
    return { userId: payload.sub, role: role as Role }
  } catch (err) {
    if (err instanceof joseErrors.JWTExpired) {
      throw unauthorized('TOKEN_EXPIRED', 'Access token has expired')
    }
    throw unauthorized('INVALID_TOKEN', 'Access token is not valid')
  }
}

/** Refresh tokens are opaque random strings; only their hash is ever stored. */
export function generateRefreshToken(): { token: string; tokenHash: string } {
  const token = randomBytes(48).toString('base64url')
  return { token, tokenHash: hashRefreshToken(token) }
}

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}
