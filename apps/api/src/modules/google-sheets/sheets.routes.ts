import { googleSheetsConfigSchema } from '@rental/shared'
import { Router } from 'express'
import { currentAuth, parse, requestMeta } from '../../lib/http'
import { authenticate, requirePermission } from '../../middleware/authenticate'
import * as service from './sheets.service'

export const googleSheetsRouter = Router()

// The sheet holds every tenant's details and the full books, so only the owner controls it.
googleSheetsRouter.use('/integrations/google-sheets', authenticate, requirePermission('settings.manage'))

googleSheetsRouter.get('/integrations/google-sheets', async (_req, res) => {
  res.json(await service.getStatus())
})

googleSheetsRouter.put('/integrations/google-sheets', async (req, res) => {
  res.json(await service.configure(parse(googleSheetsConfigSchema, req.body), currentAuth(req), requestMeta(req)))
})

googleSheetsRouter.delete('/integrations/google-sheets', async (req, res) => {
  res.json(await service.disconnect(currentAuth(req), requestMeta(req)))
})

googleSheetsRouter.post('/integrations/google-sheets/sync', async (req, res) => {
  res.json(await service.syncNow(currentAuth(req).userId))
})
