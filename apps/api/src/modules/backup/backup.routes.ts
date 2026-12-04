import { Router } from 'express'
import { currentAuth, requestMeta } from '../../lib/http'
import { authenticate, requirePermission } from '../../middleware/authenticate'
import * as service from './backup.service'

export const backupRouter = Router()

// A backup is the whole database, so only the owner sees, makes or downloads one.
backupRouter.use('/backups', authenticate, requirePermission('settings.manage'))

backupRouter.get('/backups', async (_req, res) => {
  res.json(await service.getStatus())
})

backupRouter.post('/backups', async (req, res) => {
  res.status(201).json(await service.runBackup(currentAuth(req).userId, requestMeta(req)))
})

backupRouter.get('/backups/:name', async (req, res) => {
  const name = String(req.params.name)
  const data = await service.readBackup(name, currentAuth(req).userId, requestMeta(req))
  res.setHeader('Content-Type', 'application/octet-stream')
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`)
  res.setHeader('Cache-Control', 'private, no-store')
  res.send(data)
})
