/**
 * An error that is safe to show to the caller. Anything that is not an AppError
 * is treated as a bug and reported as a generic 500.
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
    this.name = 'AppError'
  }
}

export const badRequest = (code: string, message: string, details?: unknown) =>
  new AppError(400, code, message, details)

export const unauthorized = (code: string, message: string) => new AppError(401, code, message)

export const forbidden = (message = 'You do not have permission to do this') =>
  new AppError(403, 'FORBIDDEN', message)

export const notFound = (what = 'Record') => new AppError(404, 'NOT_FOUND', `${what} not found`)

export const conflict = (code: string, message: string, details?: unknown) =>
  new AppError(409, code, message, details)

export const tooManyRequests = (message: string) => new AppError(429, 'RATE_LIMITED', message)
