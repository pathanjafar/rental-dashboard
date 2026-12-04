import type { PageMeta } from '@rental/shared'
import type { Request } from 'express'
import type { z } from 'zod'
import type { AuthContext } from './auth-context'
import { unauthorized } from './errors'

/** Where a request came from — stored on audit entries. */
export interface RequestMeta {
  requestId: string
  ip: string | null
  userAgent: string | null
}

/**
 * Validates untrusted input against a schema. A failure throws a ZodError,
 * which the central error handler turns into a 400 with field-level details.
 */
export function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  return schema.parse(data)
}

export function requestMeta(req: Request): RequestMeta {
  return {
    requestId: req.requestId,
    ip: req.ip ?? null,
    userAgent: req.get('user-agent')?.slice(0, 300) ?? null,
  }
}

/** The signed-in user. Only call on routes that sit behind `authenticate`. */
export function currentAuth(req: Request): AuthContext {
  if (!req.auth) throw unauthorized('AUTH_REQUIRED', 'Sign in to continue')
  return req.auth
}

export function pageMeta(total: number, page: number, pageSize: number): PageMeta {
  return { total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) }
}

export function pageArgs(page: number, pageSize: number): { skip: number; take: number } {
  return { skip: (page - 1) * pageSize, take: pageSize }
}
