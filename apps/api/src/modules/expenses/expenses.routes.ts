import {
  createCategorySchema,
  createExpenseSchema,
  idParamSchema,
  listExpensesQuerySchema,
  updateCategorySchema,
  updateExpenseSchema,
  voidSchema,
} from '@rental/shared'
import { Router } from 'express'
import { currentAuth, parse, requestMeta } from '../../lib/http'
import { authenticate, requirePermission } from '../../middleware/authenticate'
import * as service from './expenses.service'

export const expensesRouter = Router()

expensesRouter.get('/expense-categories', authenticate, requirePermission('expenses.view'), async (_req, res) => {
  res.json(await service.listCategories())
})

expensesRouter.post('/expense-categories', authenticate, requirePermission('expenses.manage'), async (req, res) => {
  const { name } = parse(createCategorySchema, req.body)
  res.status(201).json(await service.createCategory(name, currentAuth(req), requestMeta(req)))
})

expensesRouter.patch('/expense-categories/:id', authenticate, requirePermission('expenses.manage'), async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.json(await service.updateCategory(id, parse(updateCategorySchema, req.body), currentAuth(req), requestMeta(req)))
})

expensesRouter.get('/expenses', authenticate, requirePermission('expenses.view'), async (req, res) => {
  res.json(await service.listExpenses(parse(listExpensesQuerySchema, req.query), currentAuth(req)))
})

expensesRouter.post('/expenses', authenticate, requirePermission('expenses.record'), async (req, res) => {
  res.status(201).json(await service.createExpense(parse(createExpenseSchema, req.body), currentAuth(req), requestMeta(req)))
})

expensesRouter.get('/expenses/:id', authenticate, requirePermission('expenses.view'), async (req, res) => {
  res.json(await service.getExpense(parse(idParamSchema, req.params).id, currentAuth(req)))
})

expensesRouter.patch('/expenses/:id', authenticate, requirePermission('expenses.manage'), async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.json(await service.updateExpense(id, parse(updateExpenseSchema, req.body), currentAuth(req), requestMeta(req)))
})

expensesRouter.post('/expenses/:id/void', authenticate, requirePermission('expenses.manage'), async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.json(await service.voidExpense(id, parse(voidSchema, req.body).reason, currentAuth(req), requestMeta(req)))
})
