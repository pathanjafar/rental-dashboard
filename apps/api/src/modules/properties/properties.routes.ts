import {
  createPropertySchema,
  createUnitSchema,
  idParamSchema,
  listPropertiesQuerySchema,
  listUnitsQuerySchema,
  updatePropertySchema,
  updateUnitSchema,
} from '@rental/shared'
import { Router } from 'express'
import { currentAuth, parse, requestMeta } from '../../lib/http'
import { authenticate, requirePermission } from '../../middleware/authenticate'
import * as service from './properties.service'

export const propertiesRouter = Router()

const view = [authenticate, requirePermission('properties.view')]
const manage = [authenticate, requirePermission('properties.manage')]

propertiesRouter.get('/properties', ...view, async (req, res) => {
  res.json(await service.listProperties(parse(listPropertiesQuerySchema, req.query), currentAuth(req)))
})

propertiesRouter.post('/properties', ...manage, async (req, res) => {
  res.status(201).json(await service.createProperty(parse(createPropertySchema, req.body), currentAuth(req), requestMeta(req)))
})

propertiesRouter.get('/properties/:id', ...view, async (req, res) => {
  res.json(await service.getProperty(parse(idParamSchema, req.params).id, currentAuth(req)))
})

propertiesRouter.patch('/properties/:id', ...manage, async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.json(await service.updateProperty(id, parse(updatePropertySchema, req.body), currentAuth(req), requestMeta(req)))
})

propertiesRouter.delete('/properties/:id', ...manage, async (req, res) => {
  await service.archiveProperty(parse(idParamSchema, req.params).id, currentAuth(req), requestMeta(req))
  res.status(204).end()
})

propertiesRouter.get('/properties/:id/units', ...view, async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.json(await service.listUnits({ ...parse(listUnitsQuerySchema, req.query), propertyId: id }, currentAuth(req)))
})

propertiesRouter.post('/properties/:id/units', ...manage, async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.status(201).json(await service.createUnit(id, parse(createUnitSchema, req.body), currentAuth(req), requestMeta(req)))
})

propertiesRouter.get('/units', ...view, async (req, res) => {
  res.json(await service.listUnits(parse(listUnitsQuerySchema, req.query), currentAuth(req)))
})

propertiesRouter.get('/units/:id', ...view, async (req, res) => {
  res.json(await service.getUnit(parse(idParamSchema, req.params).id, currentAuth(req)))
})

propertiesRouter.patch('/units/:id', ...manage, async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.json(await service.updateUnit(id, parse(updateUnitSchema, req.body), currentAuth(req), requestMeta(req)))
})

propertiesRouter.delete('/units/:id', ...manage, async (req, res) => {
  await service.archiveUnit(parse(idParamSchema, req.params).id, currentAuth(req), requestMeta(req))
  res.status(204).end()
})

propertiesRouter.get('/units/:id/occupancy-history', ...view, async (req, res) => {
  res.json(await service.occupancyHistory(parse(idParamSchema, req.params).id, currentAuth(req)))
})
