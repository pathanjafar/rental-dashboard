import {
  type ListObligationsQuery,
  type LocalDate,
  type ObligationDetailDto,
  type ObligationDto,
  type ObligationStatus,
  type ObligationView,
  type Paginated,
} from '@rental/shared'
import { canAccessProperty, type AuthContext } from '../../lib/auth-context'
import { dateOut, getToday, minorOf, moneyOut, now } from '../../lib/clock'
import { conflict, notFound } from '../../lib/errors'
import { pageMeta, type RequestMeta } from '../../lib/http'
import { Prisma, prisma, type Db } from '../../lib/prisma'
import { recordAudit } from '../audit/audit.service'
import { ensureObligationsGenerated, lockLease, obligationInclude, recomputeObligations, toObligationDto, type ObligationRow } from './obligations.core'

export const formatReceiptNo = (n: number): string => `RCPT-${String(n).padStart(6, '0')}`

/**
 * The status engine's rules, as SQL, so a list can be filtered and paginated in
 * the database. `o` is rent_obligations. Kept in step with computeObligationStatus
 * by the test "SQL status filter agrees with the status engine".
 */
function statusSql(status: ObligationStatus, today: LocalDate): Prisma.Sql {
  const t = Prisma.sql`${today}::date`
  const live = Prisma.sql`o.override IS NULL`
  const unpaid = Prisma.sql`${live} AND o.paid_amount = 0 AND o.expected_amount > 0`
  switch (status) {
    case 'CANCELLED':
      return Prisma.sql`o.override = 'CANCELLED'`
    case 'WAIVED':
      return Prisma.sql`o.override = 'WAIVED'`
    case 'PAID_ON_TIME':
      return Prisma.sql`${live} AND o.paid_amount >= o.expected_amount AND COALESCE(o.settled_on, o.due_date) <= o.due_date + o.grace_days`
    case 'PAID_LATE':
      return Prisma.sql`${live} AND o.paid_amount >= o.expected_amount AND COALESCE(o.settled_on, o.due_date) > o.due_date + o.grace_days`
    case 'PARTIALLY_PAID':
      return Prisma.sql`${live} AND o.paid_amount > 0 AND o.paid_amount < o.expected_amount`
    case 'UPCOMING':
      return Prisma.sql`${unpaid} AND o.due_date > ${t}`
    case 'DUE_TODAY':
      return Prisma.sql`${unpaid} AND o.due_date = ${t}`
    case 'PENDING':
      return Prisma.sql`${unpaid} AND o.due_date < ${t} AND o.due_date + o.grace_days >= ${t}`
    case 'OVERDUE':
      return Prisma.sql`${unpaid} AND o.due_date + o.grace_days < ${t}`
  }
}

function viewSql(view: ObligationView, today: LocalDate): Prisma.Sql {
  const open = Prisma.sql`o.override IS NULL AND o.paid_amount < o.expected_amount`
  switch (view) {
    case 'OPEN':
      return open
    case 'OVERDUE':
      return Prisma.sql`${open} AND o.due_date + o.grace_days < ${today}::date`
    case 'PAID':
      return Prisma.sql`o.override IS NULL AND o.paid_amount >= o.expected_amount`
  }
}

const uuidList = (ids: readonly string[]): Prisma.Sql => Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))

export async function listObligations(query: ListObligationsQuery, auth: AuthContext): Promise<Paginated<ObligationDto>> {
  if (query.propertyId && !canAccessProperty(auth, query.propertyId)) throw notFound('Property')
  await ensureObligationsGenerated()
  const today = await getToday()

  const conditions: Prisma.Sql[] = [Prisma.sql`TRUE`]
  if (auth.propertyScope !== 'ALL') {
    conditions.push(auth.propertyScope.length > 0 ? Prisma.sql`u.property_id IN (${uuidList(auth.propertyScope)})` : Prisma.sql`FALSE`)
  }
  if (query.propertyId) conditions.push(Prisma.sql`u.property_id = ${query.propertyId}::uuid`)
  if (query.unitId) conditions.push(Prisma.sql`o.unit_id = ${query.unitId}::uuid`)
  if (query.tenantId) conditions.push(Prisma.sql`o.tenant_id = ${query.tenantId}::uuid`)
  if (query.leaseId) conditions.push(Prisma.sql`o.lease_id = ${query.leaseId}::uuid`)
  if (query.from) conditions.push(Prisma.sql`o.due_date >= ${query.from}::date`)
  if (query.to) conditions.push(Prisma.sql`o.due_date <= ${query.to}::date`)
  if (query.status) conditions.push(statusSql(query.status, today))
  if (query.view) conditions.push(viewSql(query.view, today))
  if (query.search) {
    const pattern = `%${query.search.replace(/[\\%_]/g, '\\$&')}%`
    conditions.push(Prisma.sql`(t.full_name ILIKE ${pattern} OR u.name ILIKE ${pattern} OR u.unit_number ILIKE ${pattern})`)
  }

  const where = Prisma.join(conditions, ' AND ')
  const from = Prisma.sql`FROM rent_obligations o JOIN units u ON u.id = o.unit_id JOIN tenants t ON t.id = o.tenant_id WHERE ${where}`
  const order = query.sort === '-dueDate' ? Prisma.sql`o.due_date DESC, o.id DESC` : Prisma.sql`o.due_date ASC, o.id ASC`

  const [[count], idRows] = await Promise.all([
    prisma.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total ${from}`,
    prisma.$queryRaw<{ id: string }[]>`SELECT o.id ${from} ORDER BY ${order} LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`,
  ])

  const ids = idRows.map((r) => r.id)
  const rows = ids.length ? await prisma.rentObligation.findMany({ where: { id: { in: ids } }, include: obligationInclude }) : []
  const byId = new Map(rows.map((r) => [r.id, r]))

  return {
    data: ids.flatMap((id) => {
      const row = byId.get(id)
      return row ? [toObligationDto(row, today)] : []
    }),
    meta: pageMeta(count?.total ?? 0, query.page, query.pageSize),
  }
}

async function findObligation(db: Db, id: string, auth: AuthContext): Promise<ObligationRow> {
  const row = await db.rentObligation.findUnique({ where: { id }, include: obligationInclude })
  if (!row || !canAccessProperty(auth, row.unit.propertyId)) throw notFound('Rent obligation')
  return row
}

export async function getObligation(id: string, auth: AuthContext): Promise<ObligationDetailDto> {
  const row = await findObligation(prisma, id, auth)
  const allocations = await prisma.paymentAllocation.findMany({
    where: { obligationId: id },
    include: { payment: { select: { id: true, receiptNo: true, paymentDate: true, method: true, status: true } } },
    orderBy: [{ payment: { paymentDate: 'asc' } }, { createdAt: 'asc' }],
  })
  return {
    ...toObligationDto(row, await getToday()),
    payments: allocations.map((a) => ({
      allocationId: a.id,
      paymentId: a.payment.id,
      receiptNo: formatReceiptNo(a.payment.receiptNo),
      amount: moneyOut(a.amount),
      paymentDate: dateOut(a.payment.paymentDate),
      method: a.payment.method,
      reversed: a.reversedAt !== null || a.payment.status === 'REVERSED',
    })),
  }
}

/**
 * WAIVED — the owner forgives whatever is still owed (payments already made stay).
 * CANCELLED — the obligation should never have existed; only allowed while unpaid.
 * Either way the row is kept and the decision is audited.
 */
export async function overrideObligation(
  id: string,
  override: 'WAIVED' | 'CANCELLED',
  reason: string,
  auth: AuthContext,
  meta: RequestMeta,
): Promise<ObligationDto> {
  const existing = await findObligation(prisma, id, auth)
  const today = await getToday()

  await prisma.$transaction(async (tx) => {
    await lockLease(tx, existing.leaseId)
    const current = await tx.rentObligation.findUniqueOrThrow({ where: { id } })
    if (current.override) throw conflict('ALREADY_OVERRIDDEN', `This obligation is already ${current.override.toLowerCase()}`)

    const paid = minorOf(current.paidAmount)
    const expected = minorOf(current.expectedAmount)
    if (override === 'CANCELLED' && paid > 0) {
      throw conflict('HAS_PAYMENTS', 'Payments have been applied to this obligation. Reverse them first, or waive the remaining balance instead')
    }
    if (override === 'WAIVED' && paid >= expected) throw conflict('NOTHING_TO_WAIVE', 'This obligation is already fully paid')

    await tx.rentObligation.update({
      where: { id },
      data: { override, overrideReason: reason, overrideById: auth.userId, overrideAt: now(), settledOn: null },
    })
    await recordAudit(tx, {
      actorId: auth.userId,
      action: override === 'WAIVED' ? 'obligation.waived' : 'obligation.cancelled',
      entityType: 'rent_obligation',
      entityId: id,
      before: toObligationDto(existing, today),
      after: { override, reason, amountForgiven: moneyOut(current.expectedAmount.minus(current.paidAmount)) },
      meta,
    })
  })
  return toObligationDto(await findObligation(prisma, id, auth), today)
}

/** Undo a waiver or cancellation. */
export async function restoreObligation(id: string, reason: string, auth: AuthContext, meta: RequestMeta): Promise<ObligationDto> {
  const existing = await findObligation(prisma, id, auth)
  if (!existing.override) throw conflict('NOT_OVERRIDDEN', 'This obligation is neither waived nor cancelled')
  const today = await getToday()

  await prisma.$transaction(async (tx) => {
    await lockLease(tx, existing.leaseId)
    await tx.rentObligation.update({ where: { id }, data: { override: null, overrideReason: null, overrideById: null, overrideAt: null } })
    await recomputeObligations(tx, [id])
    await recordAudit(tx, {
      actorId: auth.userId,
      action: 'obligation.restored',
      entityType: 'rent_obligation',
      entityId: id,
      before: { override: existing.override, reason: existing.overrideReason },
      after: { override: null, reason },
      meta,
    })
  })
  return toObligationDto(await findObligation(prisma, id, auth), today)
}
