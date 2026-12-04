import {
  allocateCreditSchema,
  correctPaymentSchema,
  createAdjustmentSchema,
  createDepositTxnSchema,
  createPaymentSchema,
  idParamSchema,
  ledgerQuerySchema,
  listObligationsQuerySchema,
  listPaymentsQuerySchema,
  overrideObligationSchema,
  reversePaymentSchema,
  voidSchema,
} from '@rental/shared'
import { Router, type Request } from 'express'
import { badRequest } from '../../lib/errors'
import { currentAuth, parse, requestMeta } from '../../lib/http'
import { authenticate, requirePermission } from '../../middleware/authenticate'
import * as ledger from './ledger.service'
import * as obligations from './obligations.service'
import * as payments from './payments.service'

export const rentRouter = Router()

/**
 * Every request that creates a payment must carry a key the client generated
 * once for that user action. Sending it again returns the same payment instead
 * of creating a second one.
 */
function idempotencyKey(req: Request, fromBody: string | undefined): string {
  const key = (req.get('idempotency-key') ?? fromBody ?? '').trim()
  if (key.length < 8 || key.length > 100) {
    throw badRequest('IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header (8–100 characters, unique per payment)')
  }
  return key
}

// ── Obligations ──

rentRouter.get('/obligations', authenticate, requirePermission('obligations.view'), async (req, res) => {
  res.json(await obligations.listObligations(parse(listObligationsQuerySchema, req.query), currentAuth(req)))
})

rentRouter.get('/obligations/:id', authenticate, requirePermission('obligations.view'), async (req, res) => {
  res.json(await obligations.getObligation(parse(idParamSchema, req.params).id, currentAuth(req)))
})

rentRouter.post('/obligations/:id/waive', authenticate, requirePermission('obligations.override'), async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  const { reason } = parse(overrideObligationSchema, req.body)
  res.json(await obligations.overrideObligation(id, 'WAIVED', reason, currentAuth(req), requestMeta(req)))
})

rentRouter.post('/obligations/:id/cancel', authenticate, requirePermission('obligations.override'), async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  const { reason } = parse(overrideObligationSchema, req.body)
  res.json(await obligations.overrideObligation(id, 'CANCELLED', reason, currentAuth(req), requestMeta(req)))
})

rentRouter.post('/obligations/:id/restore', authenticate, requirePermission('obligations.override'), async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  const { reason } = parse(overrideObligationSchema, req.body)
  res.json(await obligations.restoreObligation(id, reason, currentAuth(req), requestMeta(req)))
})

// ── Payments ──

rentRouter.get('/payments', authenticate, requirePermission('payments.view'), async (req, res) => {
  res.json(await payments.listPayments(parse(listPaymentsQuerySchema, req.query), currentAuth(req)))
})

rentRouter.post('/payments', authenticate, requirePermission('payments.record'), async (req, res) => {
  const input = parse(createPaymentSchema, req.body)
  const result = await payments.createPayment(input, idempotencyKey(req, input.idempotencyKey), currentAuth(req), requestMeta(req))
  res.status(result.idempotentReplay ? 200 : 201).json(result)
})

rentRouter.get('/payments/:id', authenticate, requirePermission('payments.view'), async (req, res) => {
  res.json(await payments.getPayment(parse(idParamSchema, req.params).id, currentAuth(req)))
})

rentRouter.post('/payments/:id/reverse', authenticate, requirePermission('payments.reverse'), async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  const { reason } = parse(reversePaymentSchema, req.body)
  res.json(await payments.reversePayment(id, reason, currentAuth(req), requestMeta(req)))
})

rentRouter.post('/payments/:id/correct', authenticate, requirePermission('payments.reverse'), async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  const input = parse(correctPaymentSchema, req.body)
  const result = await payments.correctPayment(id, input, idempotencyKey(req, input.idempotencyKey), currentAuth(req), requestMeta(req))
  res.status(result.idempotentReplay ? 200 : 201).json(result)
})

rentRouter.post('/payments/:id/allocate', authenticate, requirePermission('payments.record'), async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.json(await payments.allocateCredit(id, parse(allocateCreditSchema, req.body), currentAuth(req), requestMeta(req)))
})

// ── Ledger and adjustments ──

rentRouter.get('/tenants/:id/ledger', authenticate, requirePermission('ledger.view'), async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.json(await ledger.getLedger(id, parse(ledgerQuerySchema, req.query), currentAuth(req)))
})

rentRouter.post('/tenants/:id/adjustments', authenticate, requirePermission('obligations.override'), async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.status(201).json(await ledger.createAdjustment(id, parse(createAdjustmentSchema, req.body), currentAuth(req), requestMeta(req)))
})

rentRouter.post('/adjustments/:id/void', authenticate, requirePermission('obligations.override'), async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.json(await ledger.voidAdjustment(id, parse(voidSchema, req.body).reason, currentAuth(req), requestMeta(req)))
})

// ── Security deposits ──

rentRouter.get('/leases/:id/deposit', authenticate, requirePermission('deposits.view'), async (req, res) => {
  res.json(await ledger.getDeposit(parse(idParamSchema, req.params).id, currentAuth(req)))
})

rentRouter.post('/leases/:id/deposit/transactions', authenticate, requirePermission('deposits.manage'), async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.status(201).json(await ledger.addDepositTransaction(id, parse(createDepositTxnSchema, req.body), currentAuth(req), requestMeta(req)))
})

rentRouter.post('/deposit-transactions/:id/void', authenticate, requirePermission('deposits.manage'), async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.json(await ledger.voidDepositTransaction(id, parse(voidSchema, req.body).reason, currentAuth(req), requestMeta(req)))
})
