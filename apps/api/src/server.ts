import { createApp } from './app'
import { env } from './config/env'
import { startKeepAwake } from './lib/keep-awake'
import { logger } from './lib/logger'
import { prisma } from './lib/prisma'
import { purgeExpiredRefreshTokens } from './modules/auth/auth.service'
import { scheduledBackup } from './modules/backup/backup.service'
import { scheduledSync } from './modules/google-sheets/sheets.service'
import { ensureObligationsGenerated } from './modules/rent/obligations.core'

const app = createApp()

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, 'API listening')
})

/**
 * Keeps rent obligations generated up to the horizon. The function is a no-op
 * unless the business date has changed since it last did work, so an hourly
 * check is enough to roll forward shortly after local midnight. Reads that list
 * dues call the same function, so a missed tick only delays, never loses.
 */
async function rollObligationsForward(): Promise<void> {
  try {
    const created = await ensureObligationsGenerated()
    if (created > 0) logger.info({ created }, 'rent obligations generated')
  } catch (err) {
    logger.error({ err }, 'rent obligation generation failed')
  }
  try {
    if (await scheduledSync()) logger.info('google sheet updated')
  } catch (err) {
    logger.error({ err }, 'google sheets sync failed')
  }
  try {
    const purged = await purgeExpiredRefreshTokens()
    if (purged > 0) logger.info({ purged }, 'expired refresh tokens removed')
  } catch (err) {
    logger.error({ err }, 'refresh token clean-up failed')
  }
  try {
    await scheduledBackup() // once a day from 02:00 business time, when BACKUP_ENABLED
  } catch (err) {
    logger.error({ err }, 'scheduled backup failed')
  }
}
void rollObligationsForward()
// Every 5 minutes: generation and token clean-up are no-ops unless due; the
// sheet mirror runs when its 15-minute interval has passed.
const generationTimer = setInterval(() => void rollObligationsForward(), 5 * 60 * 1000)
generationTimer.unref()

// Render's free plan stops an app that gets no requests for 15 minutes.
startKeepAwake(env.RENDER_EXTERNAL_URL)

let shuttingDown = false

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  logger.info({ signal }, 'shutting down')

  // Stop accepting connections, let in-flight requests finish, then release the pool.
  server.close(async () => {
    await prisma.$disconnect()
    process.exit(0)
  })
  // Do not hang forever on a stuck connection.
  setTimeout(() => process.exit(1), 10_000).unref()
}

process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
