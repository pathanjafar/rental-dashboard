/**
 * Shared machinery for rent obligations: turning rows into DTOs with a computed
 * status, recomputing what has been paid, and generating new obligations.
 * Used by the lease, obligation, payment and ledger services.
 */
import {
  addDays,
  computeObligationStatus,
  cycleIndexContaining,
  cycleStartAt,
  diffDays,
  fromMinor,
  planObligations,
  settle,
  toDbDate,
  todayInTimeZone,
  type LocalDate,
  type ObligationDto,
  type PlannedObligation,
  type PlannedObligationDto,
  type RentRevisionTerm,
  type ScheduleTerms,
  type StatusResult,
} from '@rental/shared'
import { dateOut, dateOutOpt, minorOf, moneyIn, moneyOut, now } from '../../lib/clock'
import { conflict } from '../../lib/errors'
import { prisma, type Db, type Prisma } from '../../lib/prisma'
import { getSettings } from '../settings/settings.service'

export const obligationInclude = {
  tenant: { select: { id: true, fullName: true } },
  unit: { select: { id: true, name: true, unitNumber: true, propertyId: true, property: { select: { id: true, name: true } } } },
} satisfies Prisma.RentObligationInclude

export type ObligationRow = Prisma.RentObligationGetPayload<{ include: typeof obligationInclude }>

type StatusFields = Pick<
  Prisma.RentObligationGetPayload<object>,
  'dueDate' | 'graceDays' | 'expectedAmount' | 'paidAmount' | 'settledOn' | 'override'
>

/** The single route from a stored obligation to its status. */
export function statusOf(row: StatusFields, today: LocalDate): StatusResult {
  return computeObligationStatus(
    {
      dueDate: dateOut(row.dueDate),
      graceDays: row.graceDays,
      expectedMinor: minorOf(row.expectedAmount),
      paidMinor: minorOf(row.paidAmount),
      settledOn: dateOutOpt(row.settledOn),
      override: row.override,
    },
    today,
  )
}

export function toObligationDto(row: ObligationRow, today: LocalDate): ObligationDto {
  const s = statusOf(row, today)
  return {
    id: row.id,
    leaseId: row.leaseId,
    tenant: row.tenant,
    unit: { id: row.unit.id, name: row.unit.name, unitNumber: row.unit.unitNumber },
    property: row.unit.property,
    periodStart: dateOut(row.periodStart),
    periodEnd: dateOut(row.periodEnd),
    dueDate: dateOut(row.dueDate),
    graceDays: row.graceDays,
    graceEndDate: s.graceEndDate,
    expectedAmount: moneyOut(row.expectedAmount),
    paidAmount: moneyOut(row.paidAmount),
    outstandingAmount: fromMinor(s.outstandingMinor),
    isProrated: row.isProrated,
    settledOn: dateOutOpt(row.settledOn),
    override: row.override,
    overrideReason: row.overrideReason,
    status: s.status,
    isOverdue: s.isOverdue,
    daysOverdue: s.daysOverdue,
    lateDays: s.lateDays,
    lateDaysBeyondGrace: s.lateDaysBeyondGrace,
  }
}

export function toPlannedDto(p: PlannedObligation): PlannedObligationDto {
  return {
    periodStart: p.periodStart,
    periodEnd: p.periodEnd,
    dueDate: p.dueDate,
    expectedAmount: fromMinor(p.expectedMinor),
    isProrated: p.isProrated,
    billedDays: p.billedDays,
    fullPeriodDays: p.fullPeriodDays,
  }
}

/**
 * Serialises every money-moving operation on one lease. Taken at the start of a
 * transaction, it makes two simultaneous payments (or a payment and a reversal)
 * queue up instead of both reading the same outstanding balance.
 */
export async function lockLease(tx: Db, leaseId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM leases WHERE id = ${leaseId}::uuid FOR UPDATE`
}

/**
 * Rebuilds `paid_amount` and `settled_on` from the live allocations. Always a
 * full recomputation — never an increment — so the cache cannot drift from the
 * payment records it summarises.
 */
export async function recomputeObligations(tx: Db, obligationIds: readonly string[]): Promise<void> {
  const ids = [...new Set(obligationIds)]
  if (ids.length === 0) return

  const rows = await tx.rentObligation.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      expectedAmount: true,
      allocations: {
        where: { reversedAt: null, payment: { status: 'POSTED' } },
        select: { amount: true, payment: { select: { paymentDate: true, receiptNo: true } } },
      },
    },
  })

  for (const row of rows) {
    const expectedMinor = minorOf(row.expectedAmount)
    const { paidMinor, settledOn } = settle(
      expectedMinor,
      row.allocations.map((a) => ({
        amountMinor: minorOf(a.amount),
        paymentDate: dateOut(a.payment.paymentDate),
        sequence: a.payment.receiptNo,
      })),
    )
    if (paidMinor > expectedMinor) {
      throw conflict('OVER_ALLOCATED', 'Payments applied to a rent obligation would exceed the amount owed on it')
    }
    await tx.rentObligation.update({
      where: { id: row.id },
      data: { paidAmount: moneyIn(paidMinor), settledOn: paidMinor === expectedMinor && settledOn ? toDbDate(settledOn) : null },
    })
  }
}

// ───────────────────────── Generation ─────────────────────────

export const leasePlanInclude = {
  schedules: { orderBy: { effectiveFrom: 'asc' } },
  revisions: { orderBy: { effectiveDate: 'asc' } },
} satisfies Prisma.LeaseInclude

export type LeaseForPlan = Prisma.LeaseGetPayload<{ include: typeof leasePlanInclude }>
type ScheduleRow = LeaseForPlan['schedules'][number]
type RevisionRow = LeaseForPlan['revisions'][number]

export const toScheduleTerms = (s: ScheduleRow): ScheduleTerms => ({
  id: s.id,
  intervalUnit: s.intervalUnit,
  intervalCount: s.intervalCount,
  cycleAnchorDate: dateOut(s.cycleAnchorDate),
  firstDueDate: dateOut(s.firstDueDate),
  effectiveFrom: dateOut(s.effectiveFrom),
  effectiveTo: dateOutOpt(s.effectiveTo),
})

export const toRevisionTerm = (r: RevisionRow): RentRevisionTerm => ({
  id: r.id,
  effectiveDate: dateOut(r.effectiveDate),
  amountMinor: minorOf(r.amount),
})

/** Length in days of the full billing cycle that a period belongs to. */
export function fullCycleDays(schedule: ScheduleTerms, periodStart: LocalDate): number {
  const k = cycleIndexContaining(schedule, periodStart)
  return diffDays(cycleStartAt(schedule, k + 1), cycleStartAt(schedule, k))
}

export function planForLease(lease: LeaseForPlan, through: LocalDate): PlannedObligation[] {
  return planObligations({
    leaseStart: dateOut(lease.startDate),
    leaseEnd: dateOutOpt(lease.moveOutDate ?? lease.endDate),
    schedules: lease.schedules.map(toScheduleTerms),
    revisions: lease.revisions.map(toRevisionTerm),
    through,
  })
}

/**
 * Creates any obligations that should exist up to the horizon and do not yet.
 *
 * Idempotent and append-only: UNIQUE(schedule_id, period_start) with
 * insert-if-absent means running it twice, or twice at once, creates nothing
 * extra, and an existing obligation — paid, re-priced, waived or cancelled — is
 * never touched.
 */
export async function generateForLease(tx: Db, leaseId: string, today: LocalDate, horizonDays: number): Promise<number> {
  const lease = await tx.lease.findUnique({ where: { id: leaseId }, include: leasePlanInclude })
  if (!lease || lease.status !== 'ACTIVE') return 0

  const through = addDays(today, horizonDays)
  const planned = planForLease(lease, through)

  let created = 0
  if (planned.length > 0) {
    const result = await tx.rentObligation.createMany({
      data: planned.map((p) => ({
        leaseId: lease.id,
        tenantId: lease.tenantId,
        unitId: lease.unitId,
        scheduleId: p.scheduleId!,
        revisionId: p.revisionId ?? null,
        periodStart: toDbDate(p.periodStart),
        periodEnd: toDbDate(p.periodEnd),
        dueDate: toDbDate(p.dueDate),
        expectedAmount: moneyIn(p.expectedMinor),
        graceDays: lease.graceDays,
        isProrated: p.isProrated,
      })),
      skipDuplicates: true,
    })
    created = result.count
  }
  await tx.lease.update({ where: { id: lease.id }, data: { generatedThrough: toDbDate(through) } })
  return created
}

let lastGenerationKey: string | null = null

/** Tests reset this between cases; a settings change resets it so a new horizon applies at once. */
export function resetGenerationMemo(): void {
  lastGenerationKey = null
}

/**
 * Brings every active lease up to the horizon. Cheap to call often: it does real
 * work at most once per business day (and again if the horizon setting changes).
 * Called on start-up, hourly, and before any read that lists dues.
 */
export async function ensureObligationsGenerated(): Promise<number> {
  const settings = await getSettings()
  const today = todayInTimeZone(settings.businessTimezone, now())
  const key = `${today}:${settings.generationHorizonDays}`
  if (lastGenerationKey === key) return 0

  const through = toDbDate(addDays(today, settings.generationHorizonDays))
  const leases = await prisma.lease.findMany({
    where: { status: 'ACTIVE', OR: [{ generatedThrough: null }, { generatedThrough: { lt: through } }] },
    select: { id: true },
  })

  let created = 0
  for (const { id } of leases) {
    created += await prisma.$transaction((tx) => generateForLease(tx, id, today, settings.generationHorizonDays))
  }
  lastGenerationKey = key
  return created
}
