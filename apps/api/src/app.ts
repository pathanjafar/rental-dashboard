import { existsSync } from 'node:fs'
import path from 'node:path'
import cookieParser from 'cookie-parser'
import cors from 'cors'
import express, { Router, type Express } from 'express'
import helmet from 'helmet'
import { env } from './config/env'
import { prisma } from './lib/prisma'
import { errorHandler, notFoundHandler } from './middleware/error-handler'
import { requestContext } from './middleware/request-context'
import { attachmentsRouter } from './modules/attachments/attachments.routes'
import { auditRouter } from './modules/audit/audit.routes'
import { reportsRouter } from './modules/reports/reports.routes'
import { authRouter } from './modules/auth/auth.routes'
import { expensesRouter } from './modules/expenses/expenses.routes'
import { backupRouter } from './modules/backup/backup.routes'
import { googleSheetsRouter } from './modules/google-sheets/sheets.routes'
import { leasesRouter } from './modules/leases/leases.routes'
import { propertiesRouter } from './modules/properties/properties.routes'
import { rentRouter } from './modules/rent/rent.routes'
import { tenantsRouter } from './modules/tenants/tenants.routes'
import { settingsRouter } from './modules/settings/settings.routes'
import { usersRouter } from './modules/users/users.routes'

export const API_PREFIX = '/api/v1'

export function createApp(): Express {
  const app = express()

  app.disable('x-powered-by')
  app.set('trust proxy', env.TRUST_PROXY)

  app.use(requestContext)
  app.use(helmet())
  app.use(
    cors({
      // Only the listed web origins may call the API from a browser. Mobile
      // apps and server-to-server calls send no Origin header and are unaffected.
      origin: env.CORS_ORIGINS,
      credentials: true,
    }),
  )
  app.use(express.json({ limit: '1mb' }))
  app.use(cookieParser())

  app.get('/health', async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`
      res.json({ status: 'ok', database: 'ok' })
    } catch {
      res.status(503).json({ status: 'degraded', database: 'unreachable' })
    }
  })

  const api = Router()
  // Signed-in data must not be kept by browsers or shared caches. Downloads set their own header.
  api.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store')
    next()
  })
  api.use(authRouter)
  api.use(usersRouter)
  api.use(settingsRouter)
  api.use(auditRouter)
  api.use(propertiesRouter)
  api.use(tenantsRouter)
  api.use(leasesRouter)
  api.use(rentRouter)
  api.use(expensesRouter)
  api.use(reportsRouter)
  api.use(attachmentsRouter)
  api.use(googleSheetsRouter)
  api.use(backupRouter)
  app.use(API_PREFIX, api)

  // In production the API also serves the built web app, so the browser talks to
  // one origin: no CORS, and the SameSite=Strict refresh cookie just works.
  if (env.WEB_DIST_DIR) {
    const dist = path.resolve(env.WEB_DIST_DIR)
    const index = path.join(dist, 'index.html')
    if (!existsSync(index)) throw new Error(`WEB_DIST_DIR has no index.html: ${dist}`)
    app.use(express.static(dist, { index: false, maxAge: '1y', immutable: true }))
    // Any other non-API GET is a client-side route: hand back the app shell.
    app.get(/^(?!\/api\/|\/health$).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache')
      res.sendFile(index)
    })
  }

  app.use(notFoundHandler)
  app.use(errorHandler)

  return app
}
