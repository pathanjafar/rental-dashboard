import {
  addDays,
  cycleIndexContaining,
  cycleStartAt,
  frequencyToInterval,
  fromMinor,
  isAfter,
  isBefore,
  planObligations,
  rentForPeriod,
  toDbDate,
  toMinor,
  type ChangeScheduleInput,
  type CreateLeaseInput,
  type CreateRevisionInput,
  type EndLeaseInput,
  type EndLeaseResultDto,
  type LeaseBalancesDto,
  type LeaseDetailDto,
  type LeaseDto,
  type ListLeasesQuery,
  type LocalDate,
  type Paginated,
  type PlannedObligationDto,
  type PreviewScheduleInput,
  type RevisionDto,
  type RevisionPreviewDto,
  type ScheduleChangePreviewDto,
  type ScheduleDto,
  type UpdateLeaseInput,
} from '@rental/shared'
import { assertPropertyAccess, canAccessProperty, propertyIdFilter, type AuthContext } from '../../lib/auth-context'
import { dateOut, dateOutOpt, getToday, minorOf, moneyIn, moneyOut, now } from '../../lib/clock'
import { badRequest, conflict, notFound } from '../../lib/errors'
import { pageArgs, pageMeta, type RequestMeta } from '../../lib/http'
import { prisma, type Db, type Prisma } from '../../lib/prisma'
import { recordAudit } from '../audit/audit.service'
import {
  fullCycleDays,
  generateForLease,
  lockLease,
  obligationInclude,
  recomputeObligations,
  statusOf,
  toObligationDto,
  toPlannedDto,
  toRevisionTerm,
  toScheduleTerms,
} from '../rent/obligations.core'
import { displayMoney, getSettings } from '../settings/settings.service'

const leaseInclude = {
  tenant: { select: { id: true, fullName: true, phone: true } },
  unit: { select: { id: true, name: true, unitNumber: true, propertyId: true, status: true, property: { select: { id: true, name: true } } } },
  schedules: { orderBy: { effectiveFrom: 'asc' } },
  revisions: { orderBy: { effectiveDate: 'asc' }, include: { createdBy: { select: { id: true, name: true } } } },
} satisfies Prisma.LeaseInclude

type LeaseRow = Prisma.LeaseGetPayload<{ include: typeof leaseInclude }>
type ScheduleRow = LeaseRow['schedules'][number]

// ───────────────────────── Mapping ─────────────────────────

const toScheduleDto = (s: ScheduleRow): ScheduleDto => ({
  id: s.id,
  frequency: s.frequency,
  intervalUnit: s.intervalUnit,
  intervalCount: s.intervalCount,
  cycleAnchorDate: dateOut(s.cycleAnchorDate),
  firstDueDate: dateOut(s.firstDueDate),
  effectiveFrom: dateOut(s.effectiveFrom),
  effectiveTo: dateOutOpt(s.effectiveTo),
})

const toRevisionDto = (r: LeaseRow['revisions'][number]): RevisionDto => ({
  id: r.id,
  effectiveDate: dateOut(r.effectiveDate),
  amount: moneyOut(r.amount),
  previousAmount: r.previousAmount ? moneyOut(r.previousAmount) : null,
  reason: r.reason,
  createdAt: r.createdAt.toISOString(),
  createdBy: r.createdBy,
})

/** The schedule in force on a date, else the most recent one. */
function scheduleOn(schedules: readonly ScheduleRow[], on: LocalDate): ScheduleRow | undefined {
  return (
    schedules.find((s) => dateOut(s.effectiveFrom) <= on && (!s.effectiveTo || dateOut(s.effectiveTo) >= on)) ?? schedules.at(-1)
  )
}

function rentInForce(lease: LeaseRow, on: LocalDate): string {
  let current = lease.revisions[0]
  for (const revision of lease.revisions) {
    if (dateOut(revision.effectiveDate) <= on) current = revision
  }
  return current ? moneyOut(current.amount) : '0.00'
}

function toLeaseDto(lease: LeaseRow, today: LocalDate): LeaseDto {
  const start = dateOut(lease.startDate)
  const reference = isBefore(today, start) ? start : today
  const schedule = scheduleOn(lease.schedules, reference)
  return {
    id: lease.id,
    status: lease.status,
    tenant: lease.tenant,
    unit: { id: lease.unit.id, name: lease.unit.name, unitNumber: lease.unit.unitNumber },
    property: lease.unit.property,
    startDate: start,
    endDate: dateOutOpt(lease.endDate),
    moveOutDate: dateOutOpt(lease.moveOutDate),
    graceDays: lease.graceDays,
    depositAmount: moneyOut(lease.depositAmount),
    currentRent: rentInForce(lease, reference),
    schedule: schedule ? toScheduleDto(schedule) : null,
    terminationReason: lease.terminationReason,
    notes: lease.notes,
    generatedThrough: dateOutOpt(lease.generatedThrough),
    createdAt: lease.createdAt.toISOString(),
    updatedAt: lease.updatedAt.toISOString(),
  }
}

export async function depositBalanceMinor(db: Db, leaseId: string): Promise<{ received: number; deductions: number; refunds: number; balance: number }> {
  const groups = await db.securityDepositTransaction.groupBy({
    by: ['type'],
    where: { status: 'POSTED', deposit: { leaseId } },
    _sum: { amount: true },
  })
  const sum = (type: string) => {
    const amount = groups.find((g) => g.type === type)?._sum.amount
    return amount ? minorOf(amount) : 0
  }
  const received = sum('RECEIVED')
  const deductions = sum('DEDUCTION')
  const refunds = sum('REFUND')
  return { received, deductions, refunds, balance: received - deductions - refunds }
}

/** Money received on a lease that has not been applied to any obligation. */
export async function unallocatedCreditMinor(db: Db, where: Prisma.PaymentWhereInput): Promise<number> {
  const [payments, allocations] = await Promise.all([
    db.payment.aggregate({ where: { ...where, status: 'POSTED' }, _sum: { amount: true } }),
    db.paymentAllocation.aggregate({ where: { reversedAt: null, payment: { ...where, status: 'POSTED' } }, _sum: { amount: true } }),
  ])
  return (payments._sum.amount ? minorOf(payments._sum.amount) : 0) - (allocations._sum.amount ? minorOf(allocations._sum.amount) : 0)
}

async function leaseBalances(db: Db, leaseId: string, today: LocalDate): Promise<LeaseBalancesDto> {
  const obligations = await db.rentObligation.findMany({
    where: { leaseId, override: null },
    select: { dueDate: true, graceDays: true, expectedAmount: true, paidAmount: true, settledOn: true, override: true },
  })
  let outstanding = 0
  let overdue = 0
  for (const o of obligations) {
    const s = statusOf(o, today)
    if (dateOut(o.dueDate) <= today) outstanding += s.outstandingMinor
    if (s.isOverdue) overdue += s.outstandingMinor
  }
  const [credit, deposit] = await Promise.all([unallocatedCreditMinor(db, { leaseId }), depositBalanceMinor(db, leaseId)])
  return {
    outstanding: fromMinor(outstanding),
    overdue: fromMinor(overdue),
    unallocatedCredit: fromMinor(credit),
    depositHeld: fromMinor(deposit.balance),
  }
}

async function toDetail(db: Db, lease: LeaseRow, today: LocalDate, warnings?: string[]): Promise<LeaseDetailDto> {
  return {
    ...toLeaseDto(lease, today),
    schedules: lease.schedules.map(toScheduleDto),
    revisions: lease.revisions.map(toRevisionDto),
    balances: await leaseBalances(db, lease.id, today),
    ...(warnings && warnings.length > 0 ? { warnings } : {}),
  }
}

// ───────────────────────── Reads ─────────────────────────

export async function listLeases(query: ListLeasesQuery, auth: AuthContext): Promise<Paginated<LeaseDto>> {
  if (query.propertyId && !canAccessProperty(auth, query.propertyId)) throw notFound('Property')
  const scope = propertyIdFilter(auth)
  const where: Prisma.LeaseWhereInput = {
    ...(query.tenantId ? { tenantId: query.tenantId } : {}),
    ...(query.unitId ? { unitId: query.unitId } : {}),
    ...(query.status ? { status: query.status } : {}),
    unit: { ...(query.propertyId ? { propertyId: query.propertyId } : scope ? { propertyId: scope } : {}) },
    ...(query.search
      ? {
          OR: [
            { tenant: { fullName: { contains: query.search, mode: 'insensitive' } } },
            { unit: { name: { contains: query.search, mode: 'insensitive' } } },
            { unit: { unitNumber: { contains: query.search, mode: 'insensitive' } } },
          ],
        }
      : {}),
  }
  const [total, rows, today] = await Promise.all([
    prisma.lease.count({ where }),
    prisma.lease.findMany({ where, include: leaseInclude, orderBy: [{ startDate: 'desc' }, { id: 'desc' }], ...pageArgs(query.page, query.pageSize) }),
    getToday(),
  ])
  return { data: rows.map((r) => toLeaseDto(r, today)), meta: pageMeta(total, query.page, query.pageSize) }
}

export async function findLease(db: Db, id: string, auth: AuthContext): Promise<LeaseRow> {
  const lease = await db.lease.findUnique({ where: { id }, include: leaseInclude })
  if (!lease || !canAccessProperty(auth, lease.unit.propertyId)) throw notFound('Lease')
  return lease
}

export async function getLease(id: string, auth: AuthContext): Promise<LeaseDetailDto> {
  return toDetail(prisma, await findLease(prisma, id, auth), await getToday())
}

/** What a set of lease terms would bill, without saving anything. */
export function previewSchedule(input: PreviewScheduleInput): PlannedObligationDto[] {
  const interval = intervalOf(input)
  const anchor = input.cycleAnchorDate ?? input.startDate
  const planned = planObligations({
    leaseStart: input.startDate,
    leaseEnd: input.endDate ?? null,
    schedules: [{ ...interval, cycleAnchorDate: anchor, firstDueDate: input.firstDueDate, effectiveFrom: input.startDate }],
    revisions: [{ effectiveDate: input.startDate, amountMinor: toMinor(input.rentAmount) }],
    // Far enough ahead for the requested number of periods at any cadence; the cap does the trimming.
    through: addDays(input.startDate, 366 * 30),
    maxPeriods: input.periods,
  })
  return planned.map(toPlannedDto)
}

function intervalOf(input: { frequency: CreateLeaseInput['frequency']; intervalUnit?: 'DAY' | 'WEEK' | 'MONTH' | undefined; intervalCount?: number | undefined }) {
  return frequencyToInterval(
    input.frequency,
    input.intervalUnit && input.intervalCount ? { intervalUnit: input.intervalUnit, intervalCount: input.intervalCount } : undefined,
  )
}

// ───────────────────────── Create / activate ─────────────────────────

/** Another non-draft lease on the unit whose occupancy overlaps [start, end]. */
async function findOverlap(tx: Db, unitId: string, start: LocalDate, end: LocalDate | null, excludeLeaseId?: string) {
  const rows = await tx.$queryRaw<{ id: string; full_name: string; start_date: string; end_date: string | null }[]>`
    SELECT l.id, t.full_name, l.start_date::text AS start_date, COALESCE(l.move_out_date, l.end_date)::text AS end_date
    FROM leases l JOIN tenants t ON t.id = l.tenant_id
    WHERE l.unit_id = ${unitId}::uuid
      AND l.status <> 'DRAFT'
      AND l.id <> COALESCE(${excludeLeaseId ?? null}::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
      AND daterange(l.start_date, COALESCE(l.move_out_date, l.end_date), '[]') && daterange(${start}::date, ${end}::date, '[]')
    LIMIT 1`
  return rows[0]
}

async function assertUnitFree(tx: Db, unitId: string, start: LocalDate, end: LocalDate | null, excludeLeaseId?: string): Promise<void> {
  const clash = await findOverlap(tx, unitId, start, end, excludeLeaseId)
  if (clash) {
    throw conflict(
      'UNIT_OCCUPIED',
      `This unit is already let to ${clash.full_name} from ${clash.start_date}${clash.end_date ? ` to ${clash.end_date}` : ' with no end date'}`,
      { leaseId: clash.id },
    )
  }
}

/** A unit is OCCUPIED while it has any active lease; otherwise it returns to VACANT. */
async function syncUnitStatus(tx: Db, unitId: string): Promise<void> {
  const unit = await tx.unit.findUniqueOrThrow({ where: { id: unitId }, select: { status: true } })
  const active = await tx.lease.count({ where: { unitId, status: 'ACTIVE' } })
  if (active > 0 && unit.status !== 'OCCUPIED') await tx.unit.update({ where: { id: unitId }, data: { status: 'OCCUPIED' } })
  if (active === 0 && unit.status === 'OCCUPIED') await tx.unit.update({ where: { id: unitId }, data: { status: 'VACANT' } })
}

async function lockUnit(tx: Db, unitId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM units WHERE id = ${unitId}::uuid FOR UPDATE`
}

export async function createLease(input: CreateLeaseInput, auth: AuthContext, meta: RequestMeta): Promise<LeaseDetailDto> {
  const [tenant, unit, settings, today] = await Promise.all([
    prisma.tenant.findFirst({ where: { id: input.tenantId, deletedAt: null } }),
    prisma.unit.findFirst({ where: { id: input.unitId, deletedAt: null, property: { deletedAt: null } } }),
    getSettings(),
    getToday(),
  ])
  if (!tenant) throw notFound('Tenant')
  if (!unit) throw notFound('Unit')
  assertPropertyAccess(auth, unit.propertyId, 'Unit')
  if (!tenant.isActive) throw badRequest('TENANT_INACTIVE', 'This tenant is marked inactive. Reactivate them before creating a lease')
  if (input.activate && unit.status === 'UNAVAILABLE') {
    throw conflict('UNIT_UNAVAILABLE', 'This unit is marked unavailable. Make it available before letting it')
  }

  const interval = intervalOf(input)
  const anchor = input.cycleAnchorDate ?? input.startDate
  const end = input.endDate ?? null

  const leaseId = await prisma.$transaction(async (tx) => {
    await lockUnit(tx, unit.id)
    if (input.activate) await assertUnitFree(tx, unit.id, input.startDate, end)

    const lease = await tx.lease.create({
      data: {
        tenantId: tenant.id,
        unitId: unit.id,
        startDate: toDbDate(input.startDate),
        endDate: end ? toDbDate(end) : null,
        status: input.activate ? 'ACTIVE' : 'DRAFT',
        graceDays: input.graceDays ?? settings.defaultGraceDays,
        depositAmount: input.depositAmount,
        notes: input.notes ?? null,
        createdById: auth.userId,
      },
    })
    await tx.rentSchedule.create({
      data: {
        leaseId: lease.id,
        frequency: input.frequency,
        intervalUnit: interval.intervalUnit,
        intervalCount: interval.intervalCount,
        cycleAnchorDate: toDbDate(anchor),
        firstDueDate: toDbDate(input.firstDueDate),
        effectiveFrom: toDbDate(input.startDate),
        createdById: auth.userId,
      },
    })
    // Revision #0: the opening rent, so "rent on date D" is always one lookup.
    await tx.rentRevision.create({
      data: { leaseId: lease.id, effectiveDate: toDbDate(input.startDate), amount: input.rentAmount, createdById: auth.userId },
    })
    await tx.securityDeposit.create({ data: { leaseId: lease.id, agreedAmount: input.depositAmount } })

    if (input.activate) {
      await syncUnitStatus(tx, unit.id)
      await generateForLease(tx, lease.id, today, settings.generationHorizonDays)
    }

    await recordAudit(tx, {
      actorId: auth.userId,
      action: 'lease.created',
      entityType: 'lease',
      entityId: lease.id,
      after: { ...input, cycleAnchorDate: anchor, status: lease.status },
      meta,
    })
    return lease.id
  })

  return getLease(leaseId, auth)
}

export async function activateLease(id: string, auth: AuthContext, meta: RequestMeta): Promise<LeaseDetailDto> {
  const existing = await findLease(prisma, id, auth)
  if (existing.status !== 'DRAFT') throw conflict('NOT_A_DRAFT', 'Only a draft lease can be activated')
  if (existing.unit.status === 'UNAVAILABLE') throw conflict('UNIT_UNAVAILABLE', 'This unit is marked unavailable')
  const [settings, today] = await Promise.all([getSettings(), getToday()])

  await prisma.$transaction(async (tx) => {
    await lockUnit(tx, existing.unitId)
    await assertUnitFree(tx, existing.unitId, dateOut(existing.startDate), dateOutOpt(existing.endDate), id)
    await tx.lease.update({ where: { id }, data: { status: 'ACTIVE' } })
    await syncUnitStatus(tx, existing.unitId)
    await generateForLease(tx, id, today, settings.generationHorizonDays)
    await recordAudit(tx, { actorId: auth.userId, action: 'lease.activated', entityType: 'lease', entityId: id, meta })
  })
  return getLease(id, auth)
}

/** Drafts have no financial history and may be discarded. Nothing else may. */
export async function deleteDraftLease(id: string, auth: AuthContext, meta: RequestMeta): Promise<void> {
  const existing = await findLease(prisma, id, auth)
  if (existing.status !== 'DRAFT') {
    throw conflict('NOT_A_DRAFT', 'Only a draft lease can be deleted. End an active lease instead; its history is kept')
  }
  await prisma.$transaction(async (tx) => {
    await tx.securityDeposit.deleteMany({ where: { leaseId: id } })
    await tx.rentRevision.deleteMany({ where: { leaseId: id } })
    await tx.rentSchedule.deleteMany({ where: { leaseId: id } })
    await tx.lease.delete({ where: { id } })
    await recordAudit(tx, { actorId: auth.userId, action: 'lease.draft_deleted', entityType: 'lease', entityId: id, before: toLeaseDto(existing, dateOut(existing.startDate)), meta })
  })
}

// ───────────────────────── Update ─────────────────────────

export async function updateLease(id: string, input: UpdateLeaseInput, auth: AuthContext, meta: RequestMeta): Promise<LeaseDetailDto> {
  const existing = await findLease(prisma, id, auth)
  if (existing.status === 'ENDED' || existing.status === 'TERMINATED') {
    if (input.graceDays !== undefined || input.endDate !== undefined) throw conflict('LEASE_CLOSED', 'This lease has ended; only its notes can be edited')
  }
  const [settings, today] = await Promise.all([getSettings(), getToday()])
  const warnings: string[] = []
  const start = dateOut(existing.startDate)
  const oldEnd = dateOutOpt(existing.endDate)
  const endChanges = input.endDate !== undefined && input.endDate !== oldEnd

  if (endChanges && input.endDate && isBefore(input.endDate, start)) {
    throw badRequest('END_BEFORE_START', 'End date cannot be before the start date')
  }

  await prisma.$transaction(async (tx) => {
    await lockUnit(tx, existing.unitId)
    await lockLease(tx, id)

    if (endChanges) {
      const newEnd = input.endDate ?? null
      if (existing.status !== 'DRAFT') await assertUnitFree(tx, existing.unitId, start, newEnd, id)

      if (newEnd) {
        const beyond = await tx.rentObligation.count({ where: { leaseId: id, override: null, periodEnd: { gt: toDbDate(newEnd) } } })
        if (beyond > 0) {
          throw conflict('BILLED_PAST_NEW_END', 'Rent has already been raised for a period after that date. Choose a later end date, or end the lease instead')
        }
      }
    }

    await tx.lease.update({
      where: { id },
      data: {
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.graceDays !== undefined ? { graceDays: input.graceDays } : {}),
        ...(endChanges ? { endDate: input.endDate ? toDbDate(input.endDate) : null } : {}),
      },
    })

    // Extending a lease whose last period had been cut short at the old end date:
    // that period now runs its full length. Re-price it if untouched; otherwise say so.
    if (endChanges && existing.status === 'ACTIVE' && oldEnd) {
      const lease = await tx.lease.findUniqueOrThrow({ where: { id }, include: leaseInclude })
      const truncated = await tx.rentObligation.findMany({ where: { leaseId: id, override: null, periodEnd: toDbDate(oldEnd), isProrated: true } })
      for (const obligation of truncated) {
        const schedule = lease.schedules.find((s) => s.id === obligation.scheduleId)
        if (!schedule) continue
        const terms = toScheduleTerms(schedule)
        const periodStart = dateOut(obligation.periodStart)
        const k = cycleIndexContaining(terms, periodStart)
        const cycleEnd = addDays(cycleStartAt(terms, k + 1), -1)
        const newEnd = input.endDate && isBefore(input.endDate, cycleEnd) ? input.endDate : cycleEnd
        if (newEnd === oldEnd) continue
        if (minorOf(obligation.paidAmount) > 0) {
          warnings.push(`The period starting ${periodStart} was billed only up to ${oldEnd} and already holds a payment, so it was left as is. Add a charge for the extra days if needed`)
          continue
        }
        const full = fullCycleDays(terms, periodStart)
        const rent = rentForPeriod(lease.revisions.map(toRevisionTerm), periodStart, newEnd, full)
        await tx.rentObligation.update({
          where: { id: obligation.id },
          data: { periodEnd: toDbDate(newEnd), expectedAmount: moneyIn(rent.expectedMinor), isProrated: newEnd !== cycleEnd || periodStart !== cycleStartAt(terms, k) },
        })
      }
      await generateForLease(tx, id, today, settings.generationHorizonDays)
    }

    await recordAudit(tx, {
      actorId: auth.userId,
      action: 'lease.updated',
      entityType: 'lease',
      entityId: id,
      before: { notes: existing.notes, graceDays: existing.graceDays, endDate: oldEnd },
      after: { notes: input.notes ?? existing.notes, graceDays: input.graceDays ?? existing.graceDays, endDate: endChanges ? (input.endDate ?? null) : oldEnd },
      meta,
    })
  })

  return toDetail(prisma, await findLease(prisma, id, auth), today, warnings)
}

// ───────────────────────── End ─────────────────────────

export async function endLease(id: string, input: EndLeaseInput, auth: AuthContext, meta: RequestMeta): Promise<EndLeaseResultDto> {
  const existing = await findLease(prisma, id, auth)
  if (existing.status !== 'ACTIVE') throw conflict('LEASE_NOT_ACTIVE', 'Only an active lease can be ended')
  const start = dateOut(existing.startDate)
  const agreedEnd = dateOutOpt(existing.endDate)
  const moveOut = input.moveOutDate
  if (isBefore(moveOut, start)) throw badRequest('MOVE_OUT_BEFORE_START', 'Move-out date cannot be before the lease start date')

  const today = await getToday()
  const warnings: string[] = []
  let cancelled = 0
  let proratedId: string | null = null

  await prisma.$transaction(async (tx) => {
    await lockUnit(tx, existing.unitId)
    await lockLease(tx, id)
    // Staying past the agreed end must not run into the next tenant.
    await assertUnitFree(tx, existing.unitId, start, moveOut, id)

    const lease = await tx.lease.findUniqueOrThrow({ where: { id }, include: leaseInclude })
    const revisions = lease.revisions.map(toRevisionTerm)
    const obligations = await tx.rentObligation.findMany({ where: { leaseId: id, override: null }, orderBy: { periodStart: 'asc' } })

    for (const obligation of obligations) {
      const periodStart = dateOut(obligation.periodStart)
      const periodEnd = dateOut(obligation.periodEnd)
      const paid = minorOf(obligation.paidAmount)

      if (isAfter(periodStart, moveOut)) {
        // Entirely after the tenant has left: no rent is owed for it.
        if (paid > 0) {
          warnings.push(`The period starting ${periodStart} is after move-out but already holds ${displayMoney(moneyOut(obligation.paidAmount))}. Reverse or reallocate that payment, then cancel the period`)
          continue
        }
        await tx.rentObligation.update({
          where: { id: obligation.id },
          data: { override: 'CANCELLED', overrideReason: `Lease ended on ${moveOut}`, overrideById: auth.userId, overrideAt: now() },
        })
        cancelled += 1
        continue
      }

      if (input.prorateFinalPeriod && isAfter(periodEnd, moveOut)) {
        // The period the tenant leaves in: bill only the days they were there.
        const schedule = lease.schedules.find((s) => s.id === obligation.scheduleId)
        if (!schedule) continue
        const rent = rentForPeriod(revisions, periodStart, moveOut, fullCycleDays(toScheduleTerms(schedule), periodStart))
        if (paid > rent.expectedMinor) {
          warnings.push(`The final period (from ${periodStart}) already holds ${displayMoney(moneyOut(obligation.paidAmount))}, more than the prorated rent of ${displayMoney(rent.expectedMinor)}. It was left unchanged; record a credit or refund for the difference`)
          continue
        }
        await tx.rentObligation.update({
          where: { id: obligation.id },
          data: { periodEnd: toDbDate(moveOut), expectedAmount: moneyIn(rent.expectedMinor), isProrated: true },
        })
        await recomputeObligations(tx, [obligation.id])
        proratedId = obligation.id
      }
    }

    const status = agreedEnd && isBefore(moveOut, agreedEnd) ? 'TERMINATED' : 'ENDED'
    await tx.lease.update({ where: { id }, data: { status, moveOutDate: toDbDate(moveOut), terminationReason: input.reason ?? null } })
    await tx.rentSchedule.updateMany({ where: { leaseId: id, effectiveTo: null, effectiveFrom: { lte: toDbDate(moveOut) } }, data: { effectiveTo: toDbDate(moveOut) } })
    await syncUnitStatus(tx, existing.unitId)

    await recordAudit(tx, {
      actorId: auth.userId,
      action: 'lease.ended',
      entityType: 'lease',
      entityId: id,
      before: { status: 'ACTIVE', endDate: agreedEnd },
      after: { status, moveOutDate: moveOut, reason: input.reason ?? null, cancelledObligations: cancelled, proratedObligationId: proratedId, warnings },
      meta,
    })
  })

  return {
    lease: await toDetail(prisma, await findLease(prisma, id, auth), today),
    cancelledObligations: cancelled,
    proratedObligationId: proratedId,
    warnings,
  }
}

// ───────────────────────── Schedule change ─────────────────────────

export async function changeSchedule(id: string, input: ChangeScheduleInput, auth: AuthContext, meta: RequestMeta): Promise<ScheduleChangePreviewDto> {
  const lease = await findLease(prisma, id, auth)
  if (lease.status !== 'ACTIVE') throw conflict('LEASE_NOT_ACTIVE', 'The billing schedule can only be changed on an active lease')
  const current = lease.schedules.find((s) => s.effectiveTo === null)
  if (!current) throw conflict('NO_OPEN_SCHEDULE', 'This lease has no open billing schedule')

  const [settings, today] = await Promise.all([getSettings(), getToday()])
  const terms = toScheduleTerms(current)
  const effectiveFrom = input.effectiveFrom
  const leaseEnd = dateOutOpt(lease.endDate)

  if (!isAfter(effectiveFrom, terms.effectiveFrom)) {
    throw badRequest('EFFECTIVE_DATE_TOO_EARLY', `The new schedule must start after the current one began (${terms.effectiveFrom})`)
  }
  if (leaseEnd && isAfter(effectiveFrom, leaseEnd)) throw badRequest('EFFECTIVE_DATE_AFTER_END', 'The new schedule would start after the lease ends')
  // Switching exactly on a cycle boundary means no period is ever cut in half.
  if (cycleStartAt(terms, cycleIndexContaining(terms, effectiveFrom)) !== effectiveFrom) {
    const k = cycleIndexContaining(terms, effectiveFrom)
    throw badRequest('NOT_A_CYCLE_START', 'The new schedule must start on the first day of a billing period', {
      nearestBefore: cycleStartAt(terms, k),
      nearestAfter: cycleStartAt(terms, k + 1),
    })
  }

  const interval = intervalOf(input)
  const affected = await prisma.rentObligation.findMany({
    where: { leaseId: id, scheduleId: current.id, override: null, periodStart: { gte: toDbDate(effectiveFrom) } },
    include: obligationInclude,
    orderBy: { periodStart: 'asc' },
  })
  const paid = affected.filter((o) => minorOf(o.paidAmount) > 0)
  if (paid.length > 0) {
    throw conflict(
      'SCHEDULE_CHANGE_BLOCKED',
      'Payments have already been applied to periods on or after that date. Choose a later date, or reverse those payments first',
      { obligations: paid.map((o) => toObligationDto(o, today)) },
    )
  }

  const newTerms = { ...interval, cycleAnchorDate: effectiveFrom, firstDueDate: input.firstDueDate, effectiveFrom, effectiveTo: null }
  const horizon = addDays(isAfter(effectiveFrom, today) ? effectiveFrom : today, settings.generationHorizonDays)
  const planned = planObligations({
    leaseStart: dateOut(lease.startDate),
    leaseEnd,
    schedules: [newTerms],
    revisions: lease.revisions.map(toRevisionTerm),
    through: horizon,
  })

  const preview: ScheduleChangePreviewDto = {
    applied: false,
    closingSchedule: toScheduleDto(current),
    newSchedule: { id: null, frequency: input.frequency, ...newTerms },
    toCancel: affected.map((o) => toObligationDto(o, today)),
    planned: planned.map(toPlannedDto),
  }
  if (input.dryRun) return preview

  const created = await prisma.$transaction(async (tx) => {
    await lockLease(tx, id)
    // Re-check under the lock: a payment may have landed since the preview.
    const nowPaid = await tx.rentObligation.count({
      where: { id: { in: affected.map((o) => o.id) }, OR: [{ paidAmount: { gt: 0 } }, { override: { not: null } }] },
    })
    if (nowPaid > 0) throw conflict('SCHEDULE_CHANGE_BLOCKED', 'These periods changed while you were reviewing. Reload and try again')

    await tx.rentObligation.updateMany({
      where: { id: { in: affected.map((o) => o.id) } },
      data: { override: 'CANCELLED', overrideReason: `Billing schedule changed from ${effectiveFrom}`, overrideById: auth.userId, overrideAt: now() },
    })
    await tx.rentSchedule.update({ where: { id: current.id }, data: { effectiveTo: toDbDate(addDays(effectiveFrom, -1)) } })
    const schedule = await tx.rentSchedule.create({
      data: {
        leaseId: id,
        frequency: input.frequency,
        intervalUnit: interval.intervalUnit,
        intervalCount: interval.intervalCount,
        cycleAnchorDate: toDbDate(effectiveFrom),
        firstDueDate: toDbDate(input.firstDueDate),
        effectiveFrom: toDbDate(effectiveFrom),
        createdById: auth.userId,
      },
    })
    await generateForLease(tx, id, today, settings.generationHorizonDays)
    await recordAudit(tx, {
      actorId: auth.userId,
      action: 'lease.schedule_changed',
      entityType: 'lease',
      entityId: id,
      before: toScheduleDto(current),
      after: { ...toScheduleDto(schedule), cancelledObligationIds: affected.map((o) => o.id) },
      meta,
    })
    return schedule
  })

  return { ...preview, applied: true, newSchedule: toScheduleDto(created), closingSchedule: { ...toScheduleDto(current), effectiveTo: addDays(effectiveFrom, -1) } }
}

// ───────────────────────── Rent revisions ─────────────────────────

export async function createRevision(id: string, input: CreateRevisionInput, auth: AuthContext, meta: RequestMeta): Promise<RevisionPreviewDto> {
  const lease = await findLease(prisma, id, auth)
  if (lease.status === 'ENDED' || lease.status === 'TERMINATED') throw conflict('LEASE_CLOSED', 'This lease has ended; its rent can no longer be revised')

  const start = dateOut(lease.startDate)
  const leaseEnd = dateOutOpt(lease.endDate)
  if (!isAfter(input.effectiveDate, start)) {
    throw badRequest('EFFECTIVE_DATE_TOO_EARLY', 'A revision must take effect after the lease start date. The opening rent is fixed by the lease itself')
  }
  if (leaseEnd && isAfter(input.effectiveDate, leaseEnd)) throw badRequest('EFFECTIVE_DATE_AFTER_END', 'That date is after the lease ends')
  if (lease.revisions.some((r) => dateOut(r.effectiveDate) === input.effectiveDate)) {
    throw conflict('REVISION_EXISTS', 'A rent revision already takes effect on that date')
  }

  const today = await getToday()
  const previousAmount = rentInForce(lease, addDays(input.effectiveDate, -1))
  const newAmountMinor = toMinor(input.amount)
  const termsWithNew = [...lease.revisions.map(toRevisionTerm), { id: 'new', effectiveDate: input.effectiveDate, amountMinor: newAmountMinor }]

  // Existing obligations whose period includes any day at the new rate.
  const overlapping = await prisma.rentObligation.findMany({
    where: { leaseId: id, override: null, periodEnd: { gte: toDbDate(input.effectiveDate) } },
    include: obligationInclude,
    orderBy: { periodStart: 'asc' },
  })

  const repriceable: { row: (typeof overlapping)[number]; newExpectedMinor: number; pricedByNew: boolean }[] = []
  const locked: typeof overlapping = []
  for (const row of overlapping) {
    const schedule = lease.schedules.find((s) => s.id === row.scheduleId)
    if (!schedule) continue
    const periodStart = dateOut(row.periodStart)
    const rent = rentForPeriod(termsWithNew, periodStart, dateOut(row.periodEnd), fullCycleDays(toScheduleTerms(schedule), periodStart))
    if (rent.expectedMinor === minorOf(row.expectedAmount)) continue
    // Paid, part-paid and past-due obligations are history and are never re-priced.
    if (minorOf(row.paidAmount) > 0 || isBefore(dateOut(row.dueDate), today)) locked.push(row)
    else repriceable.push({ row, newExpectedMinor: rent.expectedMinor, pricedByNew: rent.revisionId === 'new' })
  }

  const preview: RevisionPreviewDto = {
    applied: false,
    revision: null,
    previousAmount,
    newAmount: input.amount,
    effectiveDate: input.effectiveDate,
    repriceable: repriceable.map((r) => ({ obligation: toObligationDto(r.row, today), newExpectedAmount: fromMinor(r.newExpectedMinor) })),
    locked: locked.map((row) => toObligationDto(row, today)),
    repriced: 0,
  }
  if (input.dryRun) return preview

  const result = await prisma.$transaction(async (tx) => {
    await lockLease(tx, id)
    const revision = await tx.rentRevision.create({
      data: {
        leaseId: id,
        effectiveDate: toDbDate(input.effectiveDate),
        amount: input.amount,
        previousAmount,
        reason: input.reason ?? null,
        createdById: auth.userId,
      },
      include: { createdBy: { select: { id: true, name: true } } },
    })

    const changes: { obligationId: string; from: string; to: string }[] = []
    if (input.applyToExisting) {
      for (const { row, newExpectedMinor, pricedByNew } of repriceable) {
        // Only if still untouched: a payment may have arrived since the preview.
        const updated = await tx.rentObligation.updateMany({
          where: { id: row.id, paidAmount: 0, override: null },
          data: { expectedAmount: moneyIn(newExpectedMinor), ...(pricedByNew ? { revisionId: revision.id } : {}) },
        })
        if (updated.count === 1) changes.push({ obligationId: row.id, from: moneyOut(row.expectedAmount), to: fromMinor(newExpectedMinor) })
      }
    }

    await recordAudit(tx, {
      actorId: auth.userId,
      action: 'rent.revised',
      entityType: 'lease',
      entityId: id,
      before: { rent: previousAmount },
      after: { rent: input.amount, effectiveDate: input.effectiveDate, reason: input.reason ?? null, revisionId: revision.id, repricedObligations: changes },
      meta,
    })
    return { revision, repriced: changes.length }
  })

  return { ...preview, applied: true, revision: toRevisionDto(result.revision), repriced: result.repriced }
}

/** A revision that has not taken effect and has not been billed can be withdrawn. */
export async function deleteRevision(leaseId: string, revisionId: string, auth: AuthContext, meta: RequestMeta): Promise<void> {
  const lease = await findLease(prisma, leaseId, auth)
  const revision = lease.revisions.find((r) => r.id === revisionId)
  if (!revision) throw notFound('Rent revision')
  const effective = dateOut(revision.effectiveDate)
  if (effective === dateOut(lease.startDate)) throw conflict('OPENING_RENT', "The lease's opening rent cannot be removed")

  const today = await getToday()
  if (!isAfter(effective, today)) throw conflict('REVISION_IN_EFFECT', 'This revision has already taken effect. Add a new revision to change the rent again')

  const billed = await prisma.rentObligation.count({ where: { leaseId, override: null, periodEnd: { gte: revision.effectiveDate } } })
  if (billed > 0) {
    throw conflict('REVISION_BILLED', 'Rent has already been raised for a period this revision covers. Add a new revision instead of removing this one')
  }

  await prisma.$transaction(async (tx) => {
    await tx.rentRevision.delete({ where: { id: revisionId } })
    await recordAudit(tx, { actorId: auth.userId, action: 'rent.revision_withdrawn', entityType: 'lease', entityId: leaseId, before: toRevisionDto(revision), meta })
  })
}

export async function generateNow(id: string, auth: AuthContext): Promise<{ created: number }> {
  const lease = await findLease(prisma, id, auth)
  if (lease.status !== 'ACTIVE') return { created: 0 }
  const [settings, today] = await Promise.all([getSettings(), getToday()])
  const created = await prisma.$transaction((tx) => generateForLease(tx, id, today, settings.generationHorizonDays))
  return { created }
}
