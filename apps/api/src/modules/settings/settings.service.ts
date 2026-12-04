import { formatMoney, settingsSchema, type SettingKey, type Settings, type UpdateSettingsInput } from '@rental/shared'
import { env } from '../../config/env'
import type { AuthContext } from '../../lib/auth-context'
import type { RequestMeta } from '../../lib/http'
import { prisma, type Db } from '../../lib/prisma'
import { recordAudit } from '../audit/audit.service'

/** Used for any setting that has never been saved. */
export const DEFAULT_SETTINGS: Settings = {
  businessTimezone: env.BUSINESS_TIMEZONE,
  currency: 'INR',
  defaultGraceDays: 0,
  generationHorizonDays: 60,
}

const KEYS = Object.keys(DEFAULT_SETTINGS) as SettingKey[]

/**
 * The currency last read from settings. Every request reads settings (to know
 * "today"), so this is always current; it lets messages show amounts in the
 * owner's currency without another query.
 */
let lastCurrency: string = DEFAULT_SETTINGS.currency

/** An amount (decimal string or minor units) in the business currency, for messages. */
export function displayMoney(amount: string | number): string {
  return formatMoney(amount, lastCurrency)
}

export async function getSettings(db: Db = prisma): Promise<Settings> {
  const rows = await db.setting.findMany({ where: { key: { in: KEYS } } })
  const stored = Object.fromEntries(rows.map((row) => [row.key, row.value]))

  // Validate key by key: one corrupt row falls back to its default instead of
  // taking the whole settings object down with it.
  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS }
  for (const key of KEYS) {
    if (!(key in stored)) continue
    const result = settingsSchema.shape[key].safeParse(stored[key])
    if (result.success) merged[key] = result.data
  }
  lastCurrency = (merged as Settings).currency
  return merged as Settings
}

export async function updateSettings(input: UpdateSettingsInput, actor: AuthContext, meta: RequestMeta): Promise<Settings> {
  return prisma.$transaction(async (tx) => {
    const before = await getSettings(tx)

    for (const key of KEYS) {
      const value = input[key]
      if (value === undefined) continue
      await tx.setting.upsert({
        where: { key },
        create: { key, value, updatedById: actor.userId },
        update: { value, updatedById: actor.userId },
      })
    }

    const after = await getSettings(tx)
    await recordAudit(tx, {
      actorId: actor.userId,
      action: 'settings.updated',
      entityType: 'settings',
      before,
      after,
      meta,
    })
    return after
  })
}
