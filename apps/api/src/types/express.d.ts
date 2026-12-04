import type { AuthContext } from '../lib/auth-context'

declare global {
  namespace Express {
    interface Request {
      /** Set by the request-context middleware on every request. */
      requestId: string
      /** Set by `authenticate`. Absent on public routes. */
      auth?: AuthContext
    }
  }
}

export {}
