import { createTenantSchema, idParamSchema, listTenantsQuerySchema, updateTenantSchema } from '@rental/shared'
import { Router } from 'express'
import { currentAuth, parse, requestMeta } from '../../lib/http'
import { authenticate, requirePermission } from '../../middleware/authenticate'
import * as service from './tenants.service'

export const tenantsRouter = Router()

tenantsRouter.get('/tenants', authenticate, requirePermission('tenants.view'), async (req, res) => {
  res.json(await service.listTenants(parse(listTenantsQuerySchema, req.query), currentAuth(req)))
})

tenantsRouter.post('/tenants', authenticate, requirePermission('tenants.create'), async (req, res) => {
  res.status(201).json(await service.createTenant(parse(createTenantSchema, req.body), currentAuth(req), requestMeta(req)))
})

tenantsRouter.get('/tenants/:id', authenticate, requirePermission('tenants.view'), async (req, res) => {
  res.json(await service.getTenant(parse(idParamSchema, req.params).id, currentAuth(req)))
})

tenantsRouter.patch('/tenants/:id', authenticate, requirePermission('tenants.manage'), async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.json(await service.updateTenant(id, parse(updateTenantSchema, req.body), currentAuth(req), requestMeta(req)))
})
