import {
  changeScheduleSchema,
  createLeaseSchema,
  createRevisionSchema,
  endLeaseSchema,
  idParamSchema,
  listLeasesQuerySchema,
  previewScheduleSchema,
  updateLeaseSchema,
  uuidSchema,
} from '@rental/shared'
import { Router } from 'express'
import { z } from 'zod'
import { currentAuth, parse, requestMeta } from '../../lib/http'
import { authenticate, requirePermission } from '../../middleware/authenticate'
import * as service from './leases.service'

export const leasesRouter = Router()

const view = [authenticate, requirePermission('leases.view')]
const manage = [authenticate, requirePermission('leases.manage')]
const rent = [authenticate, requirePermission('rent.manage')]

leasesRouter.get('/leases', ...view, async (req, res) => {
  res.json(await service.listLeases(parse(listLeasesQuerySchema, req.query), currentAuth(req)))
})

// Declared before /leases/:id so "preview-schedule" is not read as an id.
leasesRouter.post('/leases/preview-schedule', ...view, (req, res) => {
  res.json(service.previewSchedule(parse(previewScheduleSchema, req.body)))
})

leasesRouter.post('/leases', ...manage, async (req, res) => {
  res.status(201).json(await service.createLease(parse(createLeaseSchema, req.body), currentAuth(req), requestMeta(req)))
})

leasesRouter.get('/leases/:id', ...view, async (req, res) => {
  res.json(await service.getLease(parse(idParamSchema, req.params).id, currentAuth(req)))
})

leasesRouter.patch('/leases/:id', ...manage, async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.json(await service.updateLease(id, parse(updateLeaseSchema, req.body), currentAuth(req), requestMeta(req)))
})

leasesRouter.delete('/leases/:id', ...manage, async (req, res) => {
  await service.deleteDraftLease(parse(idParamSchema, req.params).id, currentAuth(req), requestMeta(req))
  res.status(204).end()
})

leasesRouter.post('/leases/:id/activate', ...manage, async (req, res) => {
  res.json(await service.activateLease(parse(idParamSchema, req.params).id, currentAuth(req), requestMeta(req)))
})

leasesRouter.post('/leases/:id/end', ...manage, async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.json(await service.endLease(id, parse(endLeaseSchema, req.body), currentAuth(req), requestMeta(req)))
})

leasesRouter.post('/leases/:id/generate-obligations', ...manage, async (req, res) => {
  res.json(await service.generateNow(parse(idParamSchema, req.params).id, currentAuth(req)))
})

leasesRouter.post('/leases/:id/schedules', ...rent, async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.json(await service.changeSchedule(id, parse(changeScheduleSchema, req.body), currentAuth(req), requestMeta(req)))
})

leasesRouter.post('/leases/:id/revisions', ...rent, async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  const input = parse(createRevisionSchema, req.body)
  res.status(input.dryRun ? 200 : 201).json(await service.createRevision(id, input, currentAuth(req), requestMeta(req)))
})

leasesRouter.delete('/leases/:id/revisions/:revisionId', ...rent, async (req, res) => {
  const { id, revisionId } = parse(z.object({ id: uuidSchema, revisionId: uuidSchema }), req.params)
  await service.deleteRevision(id, revisionId, currentAuth(req), requestMeta(req))
  res.status(204).end()
})
