import { auditLogQuerySchema } from '@rental/shared'
import { Router } from 'express'
import { parse } from '../../lib/http'
import { authenticate, requirePermission } from '../../middleware/authenticate'
import { listAuditLogs } from './audit.service'

export const auditRouter = Router()

auditRouter.get('/audit-logs', authenticate, requirePermission('audit.view'), async (req, res) => {
  res.json(await listAuditLogs(parse(auditLogQuerySchema, req.query)))
})
