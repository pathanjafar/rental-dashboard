import {
  changePasswordSchema,
  loginSchema,
  logoutSchema,
  refreshSchema,
  type AuthTokensDto,
} from '@rental/shared'
import { Router, type Request, type Response } from 'express'
import { rateLimit } from 'express-rate-limit'
import { env } from '../../config/env'
import { tooManyRequests, unauthorized } from '../../lib/errors'
import { currentAuth, parse, requestMeta } from '../../lib/http'
import { REFRESH_TOKEN_TTL_MS } from '../../lib/tokens'
import { authenticate } from '../../middleware/authenticate'
import * as authService from './auth.service'

const REFRESH_COOKIE = 'rental_rt'
const AUTH_PATH = '/api/v1/auth'

/**
 * httpOnly: page scripts cannot read it. SameSite=Strict: other sites cannot
 * make the browser send it. Path-scoped: it is only ever sent to the auth routes.
 */
const cookieOptions = {
  httpOnly: true,
  secure: env.COOKIE_SECURE,
  sameSite: 'strict',
  path: AUTH_PATH,
} as const

function setRefreshCookie(res: Response, token: string): void {
  res.cookie(REFRESH_COOKIE, token, { ...cookieOptions, maxAge: REFRESH_TOKEN_TTL_MS })
}

function readRefreshCookie(req: Request): string | undefined {
  const value: unknown = (req.cookies as Record<string, unknown> | undefined)?.[REFRESH_COOKIE]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** Web clients get the refresh token as a cookie only; mobile clients get it in the body. */
function respondWithSession(res: Response, session: authService.IssuedSession, tokenInBody: boolean): void {
  const { refreshToken, ...rest } = session
  if (tokenInBody) {
    res.json({ ...rest, refreshToken } satisfies AuthTokensDto)
  } else {
    setRefreshCookie(res, refreshToken)
    res.json(rest satisfies AuthTokensDto)
  }
}

/**
 * Slows password guessing. Counted per client IP; successful logins do not count.
 * Exported so the limit itself can be tested; the shared app skips it in tests
 * because every test file signs in many times from the same address.
 */
export function createLoginLimiter(options: { limit?: number; windowMs?: number; enabled?: boolean } = {}) {
  return rateLimit({
    windowMs: options.windowMs ?? 15 * 60 * 1000,
    limit: options.limit ?? 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    skip: () => options.enabled === false,
    handler: () => {
      throw tooManyRequests('Too many sign-in attempts. Try again in a few minutes')
    },
  })
}

const loginLimiter = createLoginLimiter({ enabled: env.NODE_ENV !== 'test' })

export const authRouter = Router()

authRouter.post('/auth/login', loginLimiter, async (req, res) => {
  const input = parse(loginSchema, req.body)
  const session = await authService.login(input, requestMeta(req))
  respondWithSession(res, session, input.client === 'mobile')
})

authRouter.post('/auth/refresh', async (req, res) => {
  const body = parse(refreshSchema, req.body ?? {})
  const token = body.refreshToken ?? readRefreshCookie(req)
  if (!token) throw unauthorized('INVALID_REFRESH_TOKEN', 'Your session has ended. Sign in again')

  try {
    const session = await authService.refresh(token, requestMeta(req))
    respondWithSession(res, session, body.refreshToken !== undefined)
  } catch (err) {
    // A dead cookie would otherwise be re-sent, and re-rejected, on every page load.
    res.clearCookie(REFRESH_COOKIE, cookieOptions)
    throw err
  }
})

authRouter.post('/auth/logout', async (req, res) => {
  const body = parse(logoutSchema, req.body ?? {})
  await authService.logout(body.refreshToken ?? readRefreshCookie(req), requestMeta(req))
  res.clearCookie(REFRESH_COOKIE, cookieOptions)
  res.status(204).end()
})

authRouter.get('/auth/me', authenticate, async (req, res) => {
  res.json(await authService.getSession(currentAuth(req).userId))
})

authRouter.post('/auth/change-password', authenticate, async (req, res) => {
  const input = parse(changePasswordSchema, req.body)
  await authService.changePassword(currentAuth(req).userId, input, requestMeta(req))
  res.clearCookie(REFRESH_COOKIE, cookieOptions)
  res.status(204).end()
})
