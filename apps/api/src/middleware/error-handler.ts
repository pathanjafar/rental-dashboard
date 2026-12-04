import type { ApiErrorBody } from '@rental/shared'
import type { NextFunction, Request, Response } from 'express'
import { ZodError } from 'zod'
import { AppError } from '../lib/errors'
import { logger } from '../lib/logger'
import { Prisma } from '../lib/prisma'

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(new AppError(404, 'ROUTE_NOT_FOUND', `No route for ${req.method} ${req.path}`))
}

/**
 * The single place where errors become HTTP responses.
 * Known, safe errors keep their message. Anything unexpected is logged in full
 * and returned as a generic 500 so internals never leak to the client.
 */
// Express recognises an error handler by its four-argument signature.
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const { status, body } = toResponse(err)
  body.error.requestId = req.requestId

  if (status >= 500) {
    logger.error({ err, requestId: req.requestId, method: req.method, path: req.path }, 'unhandled error')
  }

  res.status(status).json(body)
}

function toResponse(err: unknown): { status: number; body: ApiErrorBody } {
  if (err instanceof AppError) {
    return {
      status: err.status,
      body: { error: { code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) } },
    }
  }

  if (err instanceof ZodError) {
    return {
      status: 400,
      body: {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Some of the submitted values are not valid',
          details: err.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
        },
      },
    }
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      return { status: 409, body: { error: { code: 'DUPLICATE', message: 'A record with these values already exists' } } }
    }
    if (err.code === 'P2025') {
      return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Record not found' } } }
    }
    if (err.code === 'P2003') {
      return {
        status: 409,
        body: { error: { code: 'REFERENCE_CONFLICT', message: 'This record is referenced by, or refers to, another record' } },
      }
    }
  }

  if (err instanceof Error && err.name === 'MulterError') {
    const tooLarge = (err as { code?: string }).code === 'LIMIT_FILE_SIZE'
    return {
      status: tooLarge ? 413 : 400,
      body: { error: { code: tooLarge ? 'FILE_TOO_LARGE' : 'INVALID_UPLOAD', message: tooLarge ? 'Files can be at most 10 MB' : 'The upload could not be read' } },
    }
  }

  if (isBodyParserError(err)) {
    return {
      status: err.status,
      body: {
        error: {
          code: err.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'MALFORMED_REQUEST',
          message: err.status === 413 ? 'Request body is too large' : 'Request body is not valid JSON',
        },
      },
    }
  }

  return { status: 500, body: { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on our side' } } }
}

function isBodyParserError(err: unknown): err is { status: number; type: string } {
  if (typeof err !== 'object' || err === null) return false
  const candidate = err as { status?: unknown; type?: unknown }
  return (
    typeof candidate.type === 'string' &&
    typeof candidate.status === 'number' &&
    candidate.status >= 400 &&
    candidate.status < 500
  )
}
