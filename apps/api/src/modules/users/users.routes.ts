import {
  createUserSchema,
  idParamSchema,
  listUsersQuerySchema,
  resetPasswordSchema,
  setPermissionOverridesSchema,
  setPropertyAccessSchema,
  updateUserSchema,
} from '@rental/shared'
import { Router } from 'express'
import { currentAuth, parse, requestMeta } from '../../lib/http'
import { authenticate, requirePermission } from '../../middleware/authenticate'
import * as usersService from './users.service'

export const usersRouter = Router()

// Staff management belongs to the owner alone: every route here needs users.manage.
usersRouter.use('/users', authenticate, requirePermission('users.manage'))

usersRouter.get('/users', async (req, res) => {
  res.json(await usersService.listUsers(parse(listUsersQuerySchema, req.query)))
})

usersRouter.post('/users', async (req, res) => {
  const input = parse(createUserSchema, req.body)
  res.status(201).json(await usersService.createUser(input, currentAuth(req), requestMeta(req)))
})

usersRouter.get('/users/:id', async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.json(await usersService.getUser(id))
})

usersRouter.patch('/users/:id', async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  const input = parse(updateUserSchema, req.body)
  res.json(await usersService.updateUser(id, input, currentAuth(req), requestMeta(req)))
})

usersRouter.post('/users/:id/reset-password', async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  const { newPassword } = parse(resetPasswordSchema, req.body)
  await usersService.resetPassword(id, newPassword, currentAuth(req), requestMeta(req))
  res.status(204).end()
})

usersRouter.put('/users/:id/permissions', async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  const input = parse(setPermissionOverridesSchema, req.body)
  res.json(await usersService.setPermissionOverrides(id, input, currentAuth(req), requestMeta(req)))
})

usersRouter.put('/users/:id/property-access', async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  const input = parse(setPropertyAccessSchema, req.body)
  res.json(await usersService.setPropertyAccess(id, input, currentAuth(req), requestMeta(req)))
})
