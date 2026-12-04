import {
  allocateOldestFirst,
  fromMinor,
  isAfter,
  toDbDate,
  toMinor,
  type AllocateCreditInput,
  type CorrectPaymentInput,
  type CreatePaymentInput,
  type CreatePaymentResultDto,
  type ListPaymentsQuery,
  type LocalDate,
  type Paginated,
  type PaymentDto,
  type PlannedAllocation,
} from '@rental/shared'
import { canAccessProperty, propertyIdFilter, type AuthContext } from '../../lib/auth-context'
import { dateOut, getToday, minorOf, moneyIn, moneyOut, now } from '../../lib/clock'
import { badRequest, conflict, notFound } from '../../lib/errors'
import { pageArgs, pageMeta, type RequestMeta } from '../../lib/http'
import { Prisma, prisma, type Db } from '../../lib/prisma'
import { recordAudit } from '../audit/audit.service'
import { lockLease, recomputeObligations, statusOf } from './obligations.core'
import { displayMoney } from '../settings/settings.service'
import { formatReceiptNo } from './obligations.service'

const paymentInclude = {
  tenant: { select: { id: true, fullName: true } },
  unit: { select: { id: true, name: true, unitNumber: true } },
  property: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true } },
  reversedBy: { select: { id: true, name: true } },
  correctedBy: { select: { id: true } },
  allocations: {
    orderBy: { obligation: { dueDate: 'asc' } },
    include: { obligation: { select: { periodStart: true, periodEnd: true, dueDate: true } } },
  },
} satisfies Prisma.PaymentInclude

type PaymentRow = Prisma.PaymentGetPayload<{ include: typeof paymentInclude }>

function toPaymentDto(row: PaymentRow): PaymentDto {
  const live = row.status === 'POSTED' ? row.allocations.filter((a) => a.reversedAt === null) : []
  const allocated = live.reduce((sum, a) => sum + minorOf(a.amount), 0)
  const amount = minorOf(row.amount)
  return {
    id: row.id,
    receiptNo: formatReceiptNo(row.receiptNo),
    leaseId: row.leaseId,
    tenant: row.tenant,
    unit: row.unit,
    property: row.property,
    amount: moneyOut(row.amount),
    allocatedAmount: fromMinor(allocated),
    unallocatedAmount: fromMinor(row.status === 'POSTED' ? amount - allocated : 0),
    paymentDate: dateOut(row.paymentDate),
    method: row.method,
    reference: row.reference,
    notes: row.notes,
    status: row.status,
    reversedAt: row.reversedAt?.toISOString() ?? null,
    reversalReason: row.reversalReason,
    reversedBy: row.reversedBy,
    correctsPaymentId: row.correctsPaymentId,
    correctedByPaymentId: row.correctedBy?.id ?? null,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    allocations: row.allocations.map((a) => ({
      id: a.id,
      obligationId: a.obligationId,
      amount: moneyOut(a.amount),
      periodStart: dateOut(a.obligation.periodStart),
      periodEnd: dateOut(a.obligation.periodEnd),
      dueDate: dateOut(a.obligation.dueDate),
      reversed: a.reversedAt !== null,
    })),
  }
}

// ───────────────────────── Reads ─────────────────────────

export async function listPayments(query: ListPaymentsQuery, auth: AuthContext): Promise<Paginated<PaymentDto>> {
  if (query.propertyId && !canAccessProperty(auth, query.propertyId)) throw notFound('Property')
  const scope = propertyIdFilter(auth)
  const receiptNo = query.search ? Number(query.search.replace(/^RCPT-?0*/i, '')) : Number.NaN

  const where: Prisma.PaymentWhereInput = {
    ...(query.propertyId ? { propertyId: query.propertyId } : scope ? { propertyId: scope } : {}),
    ...(query.tenantId ? { tenantId: query.tenantId } : {}),
    ...(query.leaseId ? { leaseId: query.leaseId } : {}),
    ...(query.unitId ? { unitId: query.unitId } : {}),
    ...(query.method ? { method: query.method } : {}),
    ...(query.status ? { status: query.status } : {}),
    ...(query.from || query.to
      ? { paymentDate: { ...(query.from ? { gte: toDbDate(query.from) } : {}), ...(query.to ? { lte: toDbDate(query.to) } : {}) } }
      : {}),
    ...(query.search
      ? {
          OR: [
            { tenant: { fullName: { contains: query.search, mode: 'insensitive' } } },
            { reference: { contains: query.search, mode: 'insensitive' } },
            { unit: { unitNumber: { contains: query.search, mode: 'insensitive' } } },
            ...(Number.isInteger(receiptNo) && receiptNo > 0 ? [{ receiptNo }] : []),
          ],
        }
      : {}),
  }
  const [total, rows] = await prisma.$transaction([
    prisma.payment.count({ where }),
    prisma.payment.findMany({
      where,
      include: paymentInclude,
      orderBy: [{ paymentDate: 'desc' }, { receiptNo: 'desc' }],
      ...pageArgs(query.page, query.pageSize),
    }),
  ])
  return { data: rows.map(toPaymentDto), meta: pageMeta(total, query.page, query.pageSize) }
}

async function findPayment(db: Db, id: string, auth: AuthContext): Promise<PaymentRow> {
  const row = await db.payment.findUnique({ where: { id }, include: paymentInclude })
  if (!row || !canAccessProperty(auth, row.propertyId)) throw notFound('Payment')
  return row
}

export async function getPayment(id: string, auth: AuthContext): Promise<PaymentDto> {
  return toPaymentDto(await findPayment(prisma, id, auth))
}

// ───────────────────────── Allocation ─────────────────────────

interface OpenRow {
  id: string
  dueDate: LocalDate
  outstandingMinor: number
}

/** Obligations on a lease that still have money owed. Call only while holding the lease lock. */
async function openObligations(tx: Db, leaseId: string, today: LocalDate): Promise<OpenRow[]> {
  const rows = await tx.rentObligation.findMany({
    where: { leaseId, override: null },
    select: { id: true, dueDate: true, graceDays: true, expectedAmount: true, paidAmount: true, settledOn: true, override: true },
  })
  return rows
    .map((row) => ({ id: row.id, dueDate: dateOut(row.dueDate), outstandingMinor: statusOf(row, today).outstandingMinor }))
    .filter((row) => row.outstandingMinor > 0)
}

/**
 * Checks requested allocations against what is actually outstanding right now.
 * Every obligation must belong to the lease, be open, and not be over-filled;
 * together they must not exceed the money available.
 */
function validateAllocations(requested: readonly { obligationId: string; amount: string }[], open: readonly OpenRow[], availableMinor: number): PlannedAllocation[] {
  const byId = new Map(open.map((o) => [o.id, o]))
  const planned: PlannedAllocation[] = []
  let total = 0
  for (const item of requested) {
    const target = byId.get(item.obligationId)
    const amountMinor = toMinor(item.amount)
    if (!target) {
      throw badRequest('OBLIGATION_NOT_OPEN', 'One of the selected rent obligations does not belong to this lease or has nothing outstanding', {
        obligationId: item.obligationId,
      })
    }
    if (amountMinor > target.outstandingMinor) {
      throw badRequest('ALLOCATION_EXCEEDS_OUTSTANDING', `Only ${displayMoney(target.outstandingMinor)} is outstanding on the rent due ${target.dueDate}`, {
        obligationId: item.obligationId,
        outstanding: fromMinor(target.outstandingMinor),
      })
    }
    planned.push({ obligationId: item.obligationId, amountMinor })
    total += amountMinor
  }
  if (total > availableMinor) {
    throw badRequest('ALLOCATIONS_EXCEED_PAYMENT', `Allocations total ${displayMoney(total)} but only ${displayMoney(availableMinor)} is available`)
  }
  return planned
}

// ───────────────────────── Create ─────────────────────────

interface NewPayment {
  leaseId: string
  amount: string
  paymentDate: LocalDate
  method: CreatePaymentInput['method']
  reference: string | null
  notes: string | null
  allocations: readonly { obligationId: string; amount: string }[] | undefined
  autoAllocate: CreatePaymentInput['autoAllocate']
  idempotencyKey: string
  correctsPaymentId?: string
}

/** Inserts a payment and its allocations. Runs inside the caller's transaction, under the lease lock. */
async function insertPayment(tx: Db, data: NewPayment, lease: { tenantId: string; unitId: string; propertyId: string }, today: LocalDate, auth: AuthContext): Promise<string> {
  const amountMinor = toMinor(data.amount)
  const open = await openObligations(tx, data.leaseId, today)

  let planned: PlannedAllocation[]
  if (data.allocations) {
    planned = validateAllocations(data.allocations, open, amountMinor)
  } else if (data.autoAllocate === 'NONE') {
    planned = []
  } else {
    const candidates = data.autoAllocate === 'DUE' ? open.filter((o) => !isAfter(o.dueDate, data.paymentDate)) : open
    planned = allocateOldestFirst(amountMinor, candidates).allocations
  }

  const payment = await tx.payment.create({
    data: {
      tenantId: lease.tenantId,
      leaseId: data.leaseId,
      propertyId: lease.propertyId,
      unitId: lease.unitId,
      amount: data.amount,
      paymentDate: toDbDate(data.paymentDate),
      method: data.method,
      reference: data.reference,
      notes: data.notes,
      idempotencyKey: data.idempotencyKey,
      correctsPaymentId: data.correctsPaymentId ?? null,
      createdById: auth.userId,
    },
  })
  if (planned.length > 0) {
    await tx.paymentAllocation.createMany({
      data: planned.map((a) => ({ paymentId: payment.id, obligationId: a.obligationId, amount: moneyIn(a.amountMinor) })),
    })
    await recomputeObligations(tx, planned.map((a) => a.obligationId))
  }
  return payment.id
}

const isUniqueViolation = (err: unknown, field: string): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002' && JSON.stringify(err.meta ?? {}).includes(field)

export async function createPayment(input: CreatePaymentInput, idempotencyKey: string, auth: AuthContext, meta: RequestMeta): Promise<CreatePaymentResultDto> {
  // A retried request (double tap, flaky network) gets the payment it already made.
  const replay = await prisma.payment.findUnique({ where: { idempotencyKey }, include: paymentInclude })
  if (replay) {
    if (!canAccessProperty(auth, replay.propertyId)) throw notFound('Payment')
    return { payment: toPaymentDto(replay), idempotentReplay: true }
  }

  const lease = await prisma.lease.findUnique({ where: { id: input.leaseId }, include: { unit: { select: { propertyId: true } } } })
  if (!lease || !canAccessProperty(auth, lease.unit.propertyId)) throw notFound('Lease')
  if (lease.status === 'DRAFT') throw conflict('LEASE_IS_DRAFT', 'Activate the lease before recording payments against it')

  const today = await getToday()
  if (isAfter(input.paymentDate, today)) throw badRequest('PAYMENT_IN_FUTURE', 'A payment cannot be dated in the future')

  if (!input.confirmDuplicate) {
    const twin = await prisma.payment.findFirst({
      where: { leaseId: lease.id, status: 'POSTED', amount: input.amount, paymentDate: toDbDate(input.paymentDate), method: input.method },
      include: paymentInclude,
    })
    if (twin) {
      throw conflict('POSSIBLE_DUPLICATE', 'A payment with the same amount, date and method is already recorded for this lease. Confirm to record it anyway', {
        existing: toPaymentDto(twin),
      })
    }
  }

  try {
    const id = await prisma.$transaction(async (tx) => {
      await lockLease(tx, lease.id)
      const paymentId = await insertPayment(
        tx,
        {
          leaseId: lease.id,
          amount: input.amount,
          paymentDate: input.paymentDate,
          method: input.method,
          reference: input.reference ?? null,
          notes: input.notes ?? null,
          allocations: input.allocations,
          autoAllocate: input.autoAllocate,
          idempotencyKey,
        },
        { tenantId: lease.tenantId, unitId: lease.unitId, propertyId: lease.unit.propertyId },
        today,
        auth,
      )
      const created = await tx.payment.findUniqueOrThrow({ where: { id: paymentId }, include: paymentInclude })
      await recordAudit(tx, { actorId: auth.userId, action: 'payment.recorded', entityType: 'payment', entityId: paymentId, after: toPaymentDto(created), meta })
      return paymentId
    })
    return { payment: await getPayment(id, auth), idempotentReplay: false }
  } catch (err) {
    // Two identical requests raced past the first check: the loser returns the winner's payment.
    if (isUniqueViolation(err, 'idempotency_key')) {
      const winner = await prisma.payment.findUnique({ where: { idempotencyKey }, include: paymentInclude })
      if (winner) return { payment: toPaymentDto(winner), idempotentReplay: true }
    }
    throw err
  }
}

// ───────────────────────── Reverse / correct ─────────────────────────

/** Marks a payment reversed and releases what it had settled. The rows stay. */
async function reverseInTx(tx: Db, payment: PaymentRow, reason: string, auth: AuthContext): Promise<void> {
  const current = await tx.payment.findUniqueOrThrow({ where: { id: payment.id }, select: { status: true } })
  if (current.status === 'REVERSED') throw conflict('ALREADY_REVERSED', 'This payment has already been reversed')

  const at = now()
  await tx.payment.update({ where: { id: payment.id }, data: { status: 'REVERSED', reversedAt: at, reversedById: auth.userId, reversalReason: reason } })
  const live = await tx.paymentAllocation.findMany({ where: { paymentId: payment.id, reversedAt: null }, select: { obligationId: true } })
  await tx.paymentAllocation.updateMany({ where: { paymentId: payment.id, reversedAt: null }, data: { reversedAt: at } })
  await recomputeObligations(tx, live.map((a) => a.obligationId))
}

export async function reversePayment(id: string, reason: string, auth: AuthContext, meta: RequestMeta): Promise<PaymentDto> {
  const existing = await findPayment(prisma, id, auth)
  if (existing.status === 'REVERSED') throw conflict('ALREADY_REVERSED', 'This payment has already been reversed')

  await prisma.$transaction(async (tx) => {
    if (existing.leaseId) await lockLease(tx, existing.leaseId)
    await reverseInTx(tx, existing, reason, auth)
    await recordAudit(tx, {
      actorId: auth.userId,
      action: 'payment.reversed',
      entityType: 'payment',
      entityId: id,
      before: toPaymentDto(existing),
      after: { status: 'REVERSED', reason },
      meta,
    })
  })
  return getPayment(id, auth)
}

/**
 * Fixes a wrongly entered payment without editing it: the original is reversed
 * and a replacement is recorded, each pointing at the other. The replacement is
 * applied to the same obligations as the original, oldest first.
 */
export async function correctPayment(id: string, input: CorrectPaymentInput, idempotencyKey: string, auth: AuthContext, meta: RequestMeta): Promise<CreatePaymentResultDto> {
  const replay = await prisma.payment.findUnique({ where: { idempotencyKey }, include: paymentInclude })
  if (replay) {
    if (!canAccessProperty(auth, replay.propertyId)) throw notFound('Payment')
    return { payment: toPaymentDto(replay), idempotentReplay: true }
  }

  const existing = await findPayment(prisma, id, auth)
  if (existing.status === 'REVERSED') throw conflict('ALREADY_REVERSED', 'This payment has already been reversed and cannot be corrected')
  if (!existing.leaseId) throw conflict('NO_LEASE', 'This payment is not linked to a lease')
  const leaseId = existing.leaseId

  const today = await getToday()
  const paymentDate = input.paymentDate ?? dateOut(existing.paymentDate)
  if (isAfter(paymentDate, today)) throw badRequest('PAYMENT_IN_FUTURE', 'A payment cannot be dated in the future')
  const amount = input.amount ?? moneyOut(existing.amount)

  const newId = await prisma.$transaction(async (tx) => {
    await lockLease(tx, leaseId)
    const originalTargets = existing.allocations.filter((a) => a.reversedAt === null).map((a) => a.obligationId)
    await reverseInTx(tx, existing, `Corrected: ${input.reason}`, auth)

    // Re-apply to the obligations the original had settled, as far as the new amount goes.
    const open = (await openObligations(tx, leaseId, today)).filter((o) => originalTargets.includes(o.id))
    const planned = allocateOldestFirst(toMinor(amount), open).allocations

    const paymentId = await insertPayment(
      tx,
      {
        leaseId,
        amount,
        paymentDate,
        method: input.method ?? existing.method,
        reference: input.reference !== undefined ? (input.reference ?? null) : existing.reference,
        notes: input.notes !== undefined ? (input.notes ?? null) : existing.notes,
        allocations: planned.map((a) => ({ obligationId: a.obligationId, amount: fromMinor(a.amountMinor) })),
        autoAllocate: 'NONE',
        idempotencyKey,
        correctsPaymentId: existing.id,
      },
      { tenantId: existing.tenantId, unitId: existing.unitId, propertyId: existing.propertyId },
      today,
      auth,
    )
    const created = await tx.payment.findUniqueOrThrow({ where: { id: paymentId }, include: paymentInclude })
    await recordAudit(tx, {
      actorId: auth.userId,
      action: 'payment.corrected',
      entityType: 'payment',
      entityId: existing.id,
      before: toPaymentDto(existing),
      after: { reason: input.reason, replacement: toPaymentDto(created) },
      meta,
    })
    return paymentId
  })
  return { payment: await getPayment(newId, auth), idempotentReplay: false }
}

// ───────────────────────── Apply advance credit ─────────────────────────

/** Applies credit sitting on a payment to obligations chosen by the user. */
export async function allocateCredit(id: string, input: AllocateCreditInput, auth: AuthContext, meta: RequestMeta): Promise<PaymentDto> {
  const existing = await findPayment(prisma, id, auth)
  if (existing.status === 'REVERSED') throw conflict('ALREADY_REVERSED', 'A reversed payment has no credit to apply')
  if (!existing.leaseId) throw conflict('NO_LEASE', 'This payment is not linked to a lease')
  const leaseId = existing.leaseId
  const today = await getToday()

  await prisma.$transaction(async (tx) => {
    await lockLease(tx, leaseId)
    const fresh = await tx.payment.findUniqueOrThrow({ where: { id }, include: paymentInclude })
    if (fresh.status === 'REVERSED') throw conflict('ALREADY_REVERSED', 'A reversed payment has no credit to apply')
    const available = toMinor(toPaymentDto(fresh).unallocatedAmount)
    if (available <= 0) throw conflict('NO_CREDIT', 'This payment has already been fully applied')

    const planned = validateAllocations(input.allocations, await openObligations(tx, leaseId, today), available)
    for (const allocation of planned) {
      // One row per payment and obligation: top up a live one, otherwise add it.
      const current = fresh.allocations.find((a) => a.obligationId === allocation.obligationId && a.reversedAt === null)
      if (current) {
        await tx.paymentAllocation.update({ where: { id: current.id }, data: { amount: moneyIn(minorOf(current.amount) + allocation.amountMinor) } })
      } else {
        await tx.paymentAllocation.create({ data: { paymentId: id, obligationId: allocation.obligationId, amount: moneyIn(allocation.amountMinor) } })
      }
    }
    await recomputeObligations(tx, planned.map((a) => a.obligationId))
    await recordAudit(tx, {
      actorId: auth.userId,
      action: 'payment.credit_applied',
      entityType: 'payment',
      entityId: id,
      before: { unallocated: fromMinor(available) },
      after: { allocations: planned.map((a) => ({ obligationId: a.obligationId, amount: fromMinor(a.amountMinor) })) },
      meta,
    })
  })
  return getPayment(id, auth)
}
