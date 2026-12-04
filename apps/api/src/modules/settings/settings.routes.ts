import { updateSettingsSchema } from '@rental/shared'
import { Router } from 'express'
import { currentAuth, parse, requestMeta } from '../../lib/http'
import { authenticate, requirePermission } from '../../middleware/authenticate'
import { getSettings, updateSettings } from './settings.service'

export const settingsRouter = Router()

// Every signed-in user needs the timezone and currency to display dates and money.
settingsRouter.get('/settings', authenticate, async (_req, res) => {
  res.json(await getSettings())
})

settingsRouter.patch('/settings', authenticate, requirePermission('settings.manage'), async (req, res) => {
  const input = parse(updateSettingsSchema, req.body)
  res.json(await updateSettings(input, currentAuth(req), requestMeta(req)))
})
