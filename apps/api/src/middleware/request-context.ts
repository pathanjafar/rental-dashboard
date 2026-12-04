import { randomUUID } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import { logger } from '../lib/logger'

/** Tags every request with an id (echoed in `X-Request-Id` and in error bodies) and logs it on completion. */
export function requestContext(req: Request, res: Response, next: NextFunction): void {
  req.requestId = randomUUID()
  res.setHeader('X-Request-Id', req.requestId)

  const startedAt = process.hrtime.bigint()
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - startedAt) / 1_000_000
    logger.info(
      {
        requestId: req.requestId,
        method: req.method,
        // Path only: query strings can carry search terms and should not be logged.
        path: req.path,
        status: res.statusCode,
        ms: Math.round(ms),
        userId: req.auth?.userId,
      },
      'request',
    )
  })

  next()
}
