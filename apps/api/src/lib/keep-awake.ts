import { logger } from './logger'

/** Render's free plan stops a web service after 15 minutes without inbound traffic. */
export const KEEP_AWAKE_INTERVAL_MS = 5 * 60 * 1000

const PING_TIMEOUT_MS = 30 * 1000

/**
 * Requests this app's own public address, so the request arrives through the
 * host's router and counts as inbound traffic. A request to localhost would not.
 * Never throws: a missed ping is logged and the next one tries again.
 */
export async function pingSelf(publicUrl: string): Promise<boolean> {
  try {
    const res = await fetch(new URL('/health', publicUrl), { signal: AbortSignal.timeout(PING_TIMEOUT_MS) })
    await res.arrayBuffer()
    if (!res.ok) logger.warn({ status: res.status }, 'keep-awake ping answered with an error')
    return res.ok
  } catch (err) {
    logger.warn({ err }, 'keep-awake ping failed')
    return false
  }
}

/**
 * Pings every 5 minutes, so two pings in a row can fail before the 15 minutes
 * are up. Does nothing without a public URL, which only Render sets.
 *
 * It cannot wake an app that is already stopped; an outside uptime check can.
 */
export function startKeepAwake(
  publicUrl: string | undefined,
  intervalMs = KEEP_AWAKE_INTERVAL_MS,
): NodeJS.Timeout | undefined {
  if (!publicUrl) return undefined
  logger.info({ everyMinutes: intervalMs / 60_000 }, 'keep-awake ping on')
  const timer = setInterval(() => void pingSelf(publicUrl), intervalMs)
  timer.unref()
  return timer
}
