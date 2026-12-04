import {
  OBLIGATION_STATUSES,
  addDays,
  addMonths,
  fromMinor,
  minLocalDate,
  monthsInRange,
  resolveDateRange,
  startOfMonth,
  summariseBehaviour,
  toDbDate,
  toMinor,
  type DashboardChartsDto,
  type DashboardSummaryDto,
  type ListAnalyticsQuery,
  type LocalDate,
  type MonthlyPointDto,
  type ObligationStatus,
  type Paginated,
  type PropertyReportDto,
  type RentRollRowDto,
  type ReportFilter,
  type ResolvedFilterDto,
  type TenantAnalyticsDto,
} from '@rental/shared'
import { canAccessProperty, propertyIdFilter, type AuthContext } from '../../lib/auth-context'
import { dateOut, dateOutOpt, getToday, minorOf, moneyOut } from '../../lib/clock'
import { notFound } from '../../lib/errors'
import { pageMeta } from '../../lib/http'
import { Prisma, prisma } from '../../lib/prisma'
import { ensureObligationsGenerated, statusOf } from '../rent/obligations.core'

// ───────────────────────── Filters ─────────────────────────

interface Scope {
  /** null = every property. An empty list matches nothing. */
  propertyIds: string[] | null
  unitId: string | null
  tenantId: string | null
}

export interface Resolved {
  filter: ResolvedFilterDto
  scope: Scope
}

/** Turns the request's filter into concrete dates and a property scope the caller is allowed to see. */
export async function resolveFilter(input: ReportFilter, auth: AuthContext): Promise<Resolved> {
  if (input.propertyId && !canAccessProperty(auth, input.propertyId)) throw notFound('Property')
  const today = await getToday()
  const range = resolveDateRange(input.preset, today, { ...(input.from ? { from: input.from } : {}), ...(input.to ? { to: input.to } : {}) })
  const allowed = propertyIdFilter(auth)
  return {
    filter: {
      preset: input.preset,
      from: range.from,
      to: range.to,
      today,
      propertyId: input.propertyId ?? null,
      unitId: input.unitId ?? null,
      tenantId: input.tenantId ?? null,
    },
    scope: {
      propertyIds: input.propertyId ? [input.propertyId] : allowed ? allowed.in : null,
      unitId: input.unitId ?? null,
      tenantId: input.tenantId ?? null,
    },
  }
}

const col = (name: string): Prisma.Sql => Prisma.raw(name)
const d = (value: LocalDate): Prisma.Sql => Prisma.sql`${value}::date`

function inList(column: string, ids: readonly string[]): Prisma.Sql {
  return ids.length > 0 ? Prisma.sql`${col(column)} IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})` : Prisma.sql`FALSE`
}

function and(parts: Prisma.Sql[]): Prisma.Sql {
  return parts.length > 0 ? Prisma.join(parts, ' AND ') : Prisma.sql`TRUE`
}

/** Conditions on rent_obligations `o` joined to units `u`. */
function obligationWhere(scope: Scope): Prisma.Sql {
  const parts: Prisma.Sql[] = []
  if (scope.propertyIds) parts.push(inList('u.property_id', scope.propertyIds))
  if (scope.unitId) parts.push(Prisma.sql`o.unit_id = ${scope.unitId}::uuid`)
  if (scope.tenantId) parts.push(Prisma.sql`o.tenant_id = ${scope.tenantId}::uuid`)
  return and(parts)
}

/** Conditions on payments `p`. Only POSTED payments are income; deposits live in other tables entirely. */
function paymentWhere(scope: Scope): Prisma.Sql {
  const parts: Prisma.Sql[] = [Prisma.sql`p.status = 'POSTED'`]
  if (scope.propertyIds) parts.push(inList('p.property_id', scope.propertyIds))
  if (scope.unitId) parts.push(Prisma.sql`p.unit_id = ${scope.unitId}::uuid`)
  if (scope.tenantId) parts.push(Prisma.sql`p.tenant_id = ${scope.tenantId}::uuid`)
  return and(parts)
}

/**
 * Conditions on expenses `e`. An expense belongs to a property or unit, not a
 * tenant, so a tenant filter does not narrow expenses. General business
 * expenses are included only when no property or unit is selected.
 */
function expenseWhere(scope: Scope): Prisma.Sql {
  const parts: Prisma.Sql[] = [Prisma.sql`e.status = 'POSTED'`]
  if (scope.propertyIds) parts.push(inList('e.property_id', scope.propertyIds))
  if (scope.unitId) parts.push(Prisma.sql`e.unit_id = ${scope.unitId}::uuid`)
  return and(parts)
}

const money = (text: string | null | undefined): number => (text ? toMinor(text) : 0)

// ───────────────────────── Summary ─────────────────────────

export async function getSummary(input: ReportFilter, auth: AuthContext): Promise<DashboardSummaryDto> {
  await ensureObligationsGenerated()
  const { filter, scope } = await resolveFilter(input, auth)
  const { from, to, today } = filter
  const asOf = minLocalDate(to, today)

  const unitWhere: Prisma.UnitWhereInput = {
    deletedAt: null,
    property: { deletedAt: null },
    ...(scope.propertyIds ? { propertyId: { in: scope.propertyIds } } : {}),
    ...(scope.unitId ? { id: scope.unitId } : {}),
    ...(scope.tenantId ? { leases: { some: { tenantId: scope.tenantId, status: 'ACTIVE' } } } : {}),
  }
  const leaseWhere: Prisma.LeaseWhereInput = {
    ...(scope.unitId ? { unitId: scope.unitId } : {}),
    ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
    ...(scope.propertyIds ? { unit: { propertyId: { in: scope.propertyIds } } } : {}),
  }

  const [unitGroups, properties, activeTenants, rent, collected, expenses, deposits, endingSoon] = await Promise.all([
    prisma.unit.groupBy({ by: ['status'], where: unitWhere, _count: { _all: true } }),
    prisma.property.count({ where: { deletedAt: null, ...(scope.propertyIds ? { id: { in: scope.propertyIds } } : {}) } }),
    prisma.lease.findMany({ where: { ...leaseWhere, status: 'ACTIVE' }, distinct: ['tenantId'], select: { tenantId: true } }),
    prisma.$queryRaw<{ expected: string; paid_in_range: string; outstanding: string; overdue: string; overdue_count: number; due_today_count: number }[]>`
      SELECT
        COALESCE(SUM(CASE WHEN o.due_date BETWEEN ${d(from)} AND ${d(to)}
                          THEN CASE WHEN o.override = 'WAIVED' THEN o.paid_amount ELSE o.expected_amount END END), 0)::text AS expected,
        COALESCE(SUM(CASE WHEN o.due_date BETWEEN ${d(from)} AND ${d(to)} THEN o.paid_amount END), 0)::text AS paid_in_range,
        COALESCE(SUM(CASE WHEN o.override IS NULL AND o.due_date <= ${d(asOf)} THEN o.expected_amount - o.paid_amount END), 0)::text AS outstanding,
        COALESCE(SUM(CASE WHEN o.override IS NULL AND o.due_date <= ${d(asOf)} AND o.due_date + o.grace_days < ${d(today)}
                          THEN o.expected_amount - o.paid_amount END), 0)::text AS overdue,
        COUNT(*) FILTER (WHERE o.override IS NULL AND o.paid_amount < o.expected_amount AND o.due_date + o.grace_days < ${d(today)})::int AS overdue_count,
        COUNT(*) FILTER (WHERE o.override IS NULL AND o.paid_amount < o.expected_amount AND o.due_date = ${d(today)})::int AS due_today_count
      FROM rent_obligations o JOIN units u ON u.id = o.unit_id
      WHERE (o.override IS NULL OR o.override = 'WAIVED') AND ${obligationWhere(scope)}`,
    prisma.$queryRaw<{ total: string }[]>`
      SELECT COALESCE(SUM(p.amount), 0)::text AS total FROM payments p
      WHERE p.payment_date BETWEEN ${d(from)} AND ${d(to)} AND ${paymentWhere(scope)}`,
    prisma.$queryRaw<{ total: string }[]>`
      SELECT COALESCE(SUM(e.amount), 0)::text AS total FROM expenses e
      WHERE e.expense_date BETWEEN ${d(from)} AND ${d(to)} AND ${expenseWhere(scope)}`,
    prisma.securityDepositTransaction.groupBy({ by: ['type'], where: { status: 'POSTED', deposit: { lease: leaseWhere } }, _sum: { amount: true } }),
    prisma.lease.count({ where: { ...leaseWhere, status: 'ACTIVE', endDate: { gte: toDbDate(today), lte: toDbDate(addDays(today, 60)) } } }),
  ])

  const count = (status: string) => unitGroups.find((g) => g.status === status)?._count._all ?? 0
  const units = unitGroups.reduce((sum, g) => sum + g._count._all, 0)
  const occupied = count('OCCUPIED')

  const r = rent[0]
  const expected = money(r?.expected)
  const collectedMinor = money(collected[0]?.total)
  const expensesMinor = money(expenses[0]?.total)
  const depositSum = (type: string) => {
    const amount = deposits.find((g) => g.type === type)?._sum.amount
    return amount ? minorOf(amount) : 0
  }

  return {
    filter,
    portfolio: {
      properties,
      units,
      occupiedUnits: occupied,
      vacantUnits: count('VACANT'),
      unavailableUnits: count('UNAVAILABLE'),
      occupancyRate: units === 0 ? 0 : Math.round((occupied / units) * 1000) / 10,
      activeTenants: activeTenants.length,
    },
    money: {
      expectedRent: fromMinor(expected),
      collectedRent: fromMinor(collectedMinor),
      outstandingRent: fromMinor(money(r?.outstanding)),
      overdueRent: fromMinor(money(r?.overdue)),
      expenses: fromMinor(expensesMinor),
      netCashFlow: fromMinor(collectedMinor - expensesMinor),
      collectionRate: expected === 0 ? null : Math.round((money(r?.paid_in_range) / expected) * 1000) / 10,
      depositsHeld: fromMinor(depositSum('RECEIVED') - depositSum('DEDUCTION') - depositSum('REFUND')),
    },
    attention: { overdueCount: r?.overdue_count ?? 0, dueTodayCount: r?.due_today_count ?? 0, leasesEndingSoon: endingSoon },
  }
}

// ───────────────────────── Charts ─────────────────────────

/** Trend charts need several points: a short range is widened to the 12 months ending with it. */
function chartMonths(from: LocalDate, to: LocalDate): string[] {
  const months = monthsInRange({ from, to })
  if (months.length >= 3) return months.slice(-24)
  const last = startOfMonth(to)
  return monthsInRange({ from: addMonths(last, -11), to: last })
}

export async function getCharts(input: ReportFilter, auth: AuthContext): Promise<DashboardChartsDto> {
  await ensureObligationsGenerated()
  const { filter, scope } = await resolveFilter(input, auth)
  const { from, to, today } = filter

  const months = chartMonths(from, to)
  const windowFrom = `${months[0]}-01`
  const windowTo = addDays(addMonths(`${months.at(-1)}-01`, 1), -1)
  const thisMonth = today.slice(0, 7)

  type MonthTotal = { month: string; total: string }
  const [expectedByMonth, collectedByMonth, expensesByMonth, outstandingByMonth, expenseCategoryMonth, byProperty, occupancy, dueInRange] = await Promise.all([
    prisma.$queryRaw<MonthTotal[]>`
      SELECT to_char(o.due_date, 'YYYY-MM') AS month,
             SUM(CASE WHEN o.override = 'WAIVED' THEN o.paid_amount ELSE o.expected_amount END)::text AS total
      FROM rent_obligations o JOIN units u ON u.id = o.unit_id
      WHERE (o.override IS NULL OR o.override = 'WAIVED') AND o.due_date BETWEEN ${d(windowFrom)} AND ${d(windowTo)} AND ${obligationWhere(scope)}
      GROUP BY 1`,
    prisma.$queryRaw<MonthTotal[]>`
      SELECT to_char(p.payment_date, 'YYYY-MM') AS month, SUM(p.amount)::text AS total FROM payments p
      WHERE p.payment_date BETWEEN ${d(windowFrom)} AND ${d(windowTo)} AND ${paymentWhere(scope)}
      GROUP BY 1`,
    prisma.$queryRaw<MonthTotal[]>`
      SELECT to_char(e.expense_date, 'YYYY-MM') AS month, SUM(e.amount)::text AS total FROM expenses e
      WHERE e.expense_date BETWEEN ${d(windowFrom)} AND ${d(windowTo)} AND ${expenseWhere(scope)}
      GROUP BY 1`,
    // Every obligation due by the end of the window, with each live payment against
    // it and the date that payment was received. Month-end balances are worked out
    // from this in one pass below, instead of one lookup per obligation per month.
    prisma.$queryRaw<{ id: string; due: string; expected: string; paid_on: string | null; amount: string | null }[]>`
      SELECT o.id, o.due_date::text AS due, o.expected_amount::text AS expected, p.payment_date::text AS paid_on, pa.amount::text AS amount
      FROM rent_obligations o JOIN units u ON u.id = o.unit_id
      LEFT JOIN payment_allocations pa ON pa.obligation_id = o.id AND pa.reversed_at IS NULL
      LEFT JOIN payments p ON p.id = pa.payment_id AND p.status = 'POSTED'
      WHERE o.override IS NULL AND o.due_date <= ${d(minLocalDate(windowTo, today))} AND ${obligationWhere(scope)}`,
    prisma.$queryRaw<{ month: string; category_id: string; name: string; total: string }[]>`
      SELECT to_char(e.expense_date, 'YYYY-MM') AS month, c.id AS category_id, c.name, SUM(e.amount)::text AS total
      FROM expenses e JOIN expense_categories c ON c.id = e.category_id
      WHERE e.expense_date BETWEEN ${d(windowFrom)} AND ${d(windowTo)} AND ${expenseWhere(scope)}
      GROUP BY 1, 2, 3`,
    prisma.$queryRaw<{ id: string; name: string; expected: string; collected: string; expenses: string }[]>`
      SELECT pr.id, pr.name,
        (SELECT COALESCE(SUM(CASE WHEN o.override = 'WAIVED' THEN o.paid_amount ELSE o.expected_amount END), 0)
           FROM rent_obligations o JOIN units u ON u.id = o.unit_id
          WHERE u.property_id = pr.id AND (o.override IS NULL OR o.override = 'WAIVED')
            AND o.due_date BETWEEN ${d(from)} AND ${d(to)} AND ${obligationWhere({ ...scope, propertyIds: null })})::text AS expected,
        (SELECT COALESCE(SUM(p.amount), 0) FROM payments p
          WHERE p.property_id = pr.id AND p.payment_date BETWEEN ${d(from)} AND ${d(to)} AND ${paymentWhere({ ...scope, propertyIds: null })})::text AS collected,
        (SELECT COALESCE(SUM(e.amount), 0) FROM expenses e
          WHERE e.property_id = pr.id AND e.expense_date BETWEEN ${d(from)} AND ${d(to)} AND ${expenseWhere({ ...scope, propertyIds: null })})::text AS expenses
      FROM properties pr
      WHERE pr.deleted_at IS NULL AND ${scope.propertyIds ? inList('pr.id', scope.propertyIds) : Prisma.sql`TRUE`}
      ORDER BY pr.name`,
    prisma.$queryRaw<{ id: string; name: string; total: number; occupied: number; vacant: number }[]>`
      SELECT pr.id, pr.name,
        COUNT(u.id)::int AS total,
        COUNT(u.id) FILTER (WHERE u.status = 'OCCUPIED')::int AS occupied,
        COUNT(u.id) FILTER (WHERE u.status = 'VACANT')::int AS vacant
      FROM properties pr LEFT JOIN units u ON u.property_id = pr.id AND u.deleted_at IS NULL
      WHERE pr.deleted_at IS NULL AND ${scope.propertyIds ? inList('pr.id', scope.propertyIds) : Prisma.sql`TRUE`}
      GROUP BY pr.id, pr.name ORDER BY pr.name`,
    prisma.rentObligation.findMany({
      where: {
        dueDate: { gte: toDbDate(from), lte: toDbDate(to) },
        ...(scope.unitId ? { unitId: scope.unitId } : {}),
        ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
        ...(scope.propertyIds ? { unit: { propertyId: { in: scope.propertyIds } } } : {}),
      },
      select: { dueDate: true, graceDays: true, expectedAmount: true, paidAmount: true, settledOn: true, override: true },
    }),
  ])

  const lookup = (rows: MonthTotal[]) => new Map(rows.map((row) => [row.month, money(row.total)]))
  const expectedMap = lookup(expectedByMonth)
  const collectedMap = lookup(collectedByMonth)
  const expensesMap = lookup(expensesByMonth)
  const outstandingMap = outstandingAtMonthEnds(outstandingByMonth, months, today)

  const monthly: MonthlyPointDto[] = months.map((month) => {
    const collected = collectedMap.get(month) ?? 0
    const expenses = expensesMap.get(month) ?? 0
    return {
      month,
      expected: fromMinor(expectedMap.get(month) ?? 0),
      collected: fromMinor(collected),
      expenses: fromMinor(expenses),
      net: fromMinor(collected - expenses),
      outstanding: month > thisMonth ? null : fromMinor(outstandingMap.get(month) ?? 0),
    }
  })

  // Expense totals for the selected range, and month-by-category for the stacked chart.
  const categoryTotals = new Map<string, { name: string; amount: number }>()
  const monthCategory = new Map<string, Record<string, string>>(months.map((m) => [m, {}]))
  for (const row of expenseCategoryMonth) {
    const bucket = monthCategory.get(row.month)
    if (bucket) bucket[row.name] = fromMinor(money(row.total))
  }
  const rangeCategories = await prisma.$queryRaw<{ category_id: string; name: string; total: string }[]>`
    SELECT c.id AS category_id, c.name, SUM(e.amount)::text AS total
    FROM expenses e JOIN expense_categories c ON c.id = e.category_id
    WHERE e.expense_date BETWEEN ${d(from)} AND ${d(to)} AND ${expenseWhere(scope)}
    GROUP BY 1, 2 ORDER BY SUM(e.amount) DESC`
  for (const row of rangeCategories) categoryTotals.set(row.category_id, { name: row.name, amount: money(row.total) })

  const distribution = new Map<ObligationStatus, { count: number; amount: number }>()
  for (const row of dueInRange) {
    const { status } = statusOf(row, today)
    const entry = distribution.get(status) ?? { count: 0, amount: 0 }
    entry.count += 1
    entry.amount += minorOf(row.expectedAmount)
    distribution.set(status, entry)
  }

  const tenantPerformance = auth.permissions.has('analytics.view')
    ? (await tenantSummaries(auth, { propertyIds: scope.propertyIds, tenantId: scope.tenantId }, today))
        .filter((s) => s.reliabilityScore !== null)
        .sort((a, b) => (a.reliabilityScore ?? 0) - (b.reliabilityScore ?? 0) || a.fullName.localeCompare(b.fullName))
        .slice(0, 10)
    : []

  return {
    filter,
    monthly,
    propertyIncome: byProperty.map((row) => {
      const collected = money(row.collected)
      const expenses = money(row.expenses)
      return { propertyId: row.id, name: row.name, expected: fromMinor(money(row.expected)), collected: fromMinor(collected), expenses: fromMinor(expenses), net: fromMinor(collected - expenses) }
    }),
    expenseByCategory: [...categoryTotals.entries()].map(([categoryId, v]) => ({ categoryId, name: v.name, amount: fromMinor(v.amount) })),
    monthlyExpenseByCategory: months.map((month) => ({ month, byCategory: monthCategory.get(month) ?? {} })),
    occupancy: occupancy.map((row) => ({
      propertyId: row.id,
      name: row.name,
      total: row.total,
      occupied: row.occupied,
      vacant: row.vacant,
      rate: row.total === 0 ? 0 : Math.round((row.occupied / row.total) * 1000) / 10,
    })),
    statusDistribution: OBLIGATION_STATUSES.flatMap((status) => {
      const entry = distribution.get(status)
      return entry ? [{ status, count: entry.count, amount: fromMinor(entry.amount) }] : []
    }),
    tenantPerformance,
  }
}

/** Unpaid rent at each month end (or today, for the current month), counting only payments received by then. */
function outstandingAtMonthEnds(
  rows: { id: string; due: string; expected: string; paid_on: string | null; amount: string | null }[],
  months: string[],
  today: LocalDate,
): Map<string, number> {
  const obligations = new Map<string, { due: string; expected: number; payments: { on: string; amount: number }[] }>()
  for (const row of rows) {
    const entry = obligations.get(row.id) ?? { due: row.due, expected: money(row.expected), payments: [] }
    if (row.paid_on && row.amount) entry.payments.push({ on: row.paid_on, amount: money(row.amount) })
    obligations.set(row.id, entry)
  }
  const result = new Map<string, number>()
  for (const month of months) {
    const asOf = minLocalDate(addDays(addMonths(`${month}-01`, 1), -1), today)
    let total = 0
    for (const o of obligations.values()) {
      if (o.due > asOf) continue
      const paid = o.payments.reduce((sum, p) => (p.on <= asOf ? sum + p.amount : sum), 0)
      total += Math.max(0, o.expected - paid)
    }
    result.set(month, total)
  }
  return result
}

// ───────────────────────── Tenant analytics ─────────────────────────

/**
 * Payment behaviour for every tenant in scope. Each figure is computed by
 * `summariseBehaviour` from that tenant's recorded obligations and payment
 * dates — nothing here is estimated.
 */
export async function tenantSummaries(
  auth: AuthContext,
  filter: { propertyIds?: string[] | null; tenantId?: string | null },
  today: LocalDate,
): Promise<TenantAnalyticsDto[]> {
  const allowed = propertyIdFilter(auth)
  const propertyIds = filter.propertyIds ?? (allowed ? allowed.in : null)
  const leaseWhere: Prisma.LeaseWhereInput = { status: { not: 'DRAFT' }, ...(propertyIds ? { unit: { propertyId: { in: propertyIds } } } : {}) }

  const tenants = await prisma.tenant.findMany({
    where: { deletedAt: null, ...(filter.tenantId ? { id: filter.tenantId } : {}), leases: { some: leaseWhere } },
    select: {
      id: true,
      fullName: true,
      phone: true,
      isActive: true,
      obligations: {
        where: { lease: leaseWhere },
        select: { dueDate: true, graceDays: true, expectedAmount: true, paidAmount: true, settledOn: true, override: true },
      },
    },
    orderBy: { fullName: 'asc' },
  })

  return tenants.map((tenant) => {
    const s = summariseBehaviour(
      tenant.obligations.map((o) => ({
        dueDate: dateOut(o.dueDate),
        graceDays: o.graceDays,
        expectedMinor: minorOf(o.expectedAmount),
        paidMinor: minorOf(o.paidAmount),
        settledOn: dateOutOpt(o.settledOn),
        override: o.override,
      })),
      today,
    )
    return {
      tenantId: tenant.id,
      fullName: tenant.fullName,
      phone: tenant.phone,
      isActive: tenant.isActive,
      totalObligations: s.totalObligations,
      totalExpected: fromMinor(s.totalExpectedMinor),
      totalPaid: fromMinor(s.totalPaidMinor),
      outstanding: fromMinor(s.outstandingMinor),
      overdue: fromMinor(s.overdueMinor),
      overdueCount: s.overdueCount,
      assessedCount: s.assessedCount,
      onTimeCount: s.onTimeCount,
      lateCount: s.lateCount,
      earlyCount: s.earlyCount,
      averageDelayDays: s.averageDelayDays,
      consecutiveLate: s.consecutiveLate,
      reliabilityScore: s.reliabilityScore,
      components: s.components,
      trend: s.trend,
      labels: s.labels,
    }
  })
}

export async function listTenantAnalytics(query: ListAnalyticsQuery, auth: AuthContext): Promise<Paginated<TenantAnalyticsDto>> {
  if (query.propertyId && !canAccessProperty(auth, query.propertyId)) throw notFound('Property')
  await ensureObligationsGenerated()
  let rows = await tenantSummaries(auth, { propertyIds: query.propertyId ? [query.propertyId] : null }, await getToday())

  if (query.search) {
    const needle = query.search.toLowerCase()
    rows = rows.filter((r) => r.fullName.toLowerCase().includes(needle) || r.phone.includes(needle))
  }
  if (query.label) rows = rows.filter((r) => r.labels.includes(query.label!))

  // Tenants without a score sort after those with one, whichever direction is chosen.
  const score = (r: TenantAnalyticsDto, missing: number) => r.reliabilityScore ?? missing
  const sorters: Record<ListAnalyticsQuery['sort'], (a: TenantAnalyticsDto, b: TenantAnalyticsDto) => number> = {
    score: (a, b) => score(a, 101) - score(b, 101),
    '-score': (a, b) => score(b, -1) - score(a, -1),
    outstanding: (a, b) => toMinor(b.outstanding) - toMinor(a.outstanding),
    name: (a, b) => a.fullName.localeCompare(b.fullName),
  }
  rows.sort((a, b) => sorters[query.sort](a, b) || a.fullName.localeCompare(b.fullName))

  const start = (query.page - 1) * query.pageSize
  return { data: rows.slice(start, start + query.pageSize), meta: pageMeta(rows.length, query.page, query.pageSize) }
}

export async function getTenantAnalytics(tenantId: string, auth: AuthContext): Promise<TenantAnalyticsDto> {
  await ensureObligationsGenerated()
  const [row] = await tenantSummaries(auth, { tenantId }, await getToday())
  if (!row) throw notFound('Tenant')
  return row
}

// ───────────────────────── Property report ─────────────────────────

export async function getPropertyReport(propertyId: string, input: ReportFilter, auth: AuthContext): Promise<PropertyReportDto> {
  await ensureObligationsGenerated()
  const { filter } = await resolveFilter({ ...input, propertyId }, auth)
  const { from, to, today } = filter
  const asOf = minLocalDate(to, today)

  const property = await prisma.property.findFirst({ where: { id: propertyId, deletedAt: null }, select: { id: true, name: true } })
  if (!property) throw notFound('Property')

  const [units, categories, propertyLevel] = await Promise.all([
    prisma.$queryRaw<{ id: string; name: string; unit_number: string; status: string; tenant_name: string | null; expected: string; collected: string; outstanding: string; expenses: string }[]>`
      SELECT u.id, u.name, u.unit_number, u.status::text AS status,
        (SELECT t.full_name FROM leases l JOIN tenants t ON t.id = l.tenant_id
          WHERE l.unit_id = u.id AND l.status = 'ACTIVE' ORDER BY l.start_date LIMIT 1) AS tenant_name,
        (SELECT COALESCE(SUM(CASE WHEN o.override = 'WAIVED' THEN o.paid_amount ELSE o.expected_amount END), 0) FROM rent_obligations o
          WHERE o.unit_id = u.id AND (o.override IS NULL OR o.override = 'WAIVED') AND o.due_date BETWEEN ${d(from)} AND ${d(to)})::text AS expected,
        (SELECT COALESCE(SUM(p.amount), 0) FROM payments p
          WHERE p.unit_id = u.id AND p.status = 'POSTED' AND p.payment_date BETWEEN ${d(from)} AND ${d(to)})::text AS collected,
        (SELECT COALESCE(SUM(o.expected_amount - o.paid_amount), 0) FROM rent_obligations o
          WHERE o.unit_id = u.id AND o.override IS NULL AND o.due_date <= ${d(asOf)})::text AS outstanding,
        (SELECT COALESCE(SUM(e.amount), 0) FROM expenses e
          WHERE e.unit_id = u.id AND e.status = 'POSTED' AND e.expense_date BETWEEN ${d(from)} AND ${d(to)})::text AS expenses
      FROM units u WHERE u.property_id = ${propertyId}::uuid AND u.deleted_at IS NULL
      ORDER BY u.unit_number`,
    prisma.$queryRaw<{ name: string; total: string }[]>`
      SELECT c.name, SUM(e.amount)::text AS total FROM expenses e JOIN expense_categories c ON c.id = e.category_id
      WHERE e.property_id = ${propertyId}::uuid AND e.status = 'POSTED' AND e.expense_date BETWEEN ${d(from)} AND ${d(to)}
      GROUP BY c.name ORDER BY SUM(e.amount) DESC`,
    prisma.$queryRaw<{ total: string }[]>`
      SELECT COALESCE(SUM(e.amount), 0)::text AS total FROM expenses e
      WHERE e.property_id = ${propertyId}::uuid AND e.status = 'POSTED' AND e.expense_date BETWEEN ${d(from)} AND ${d(to)}`,
  ])

  const sum = (key: 'expected' | 'collected' | 'outstanding') => units.reduce((total, u) => total + money(u[key]), 0)
  const collected = sum('collected')
  // Property-level expenses (not tied to a unit) are part of the total, though no unit row carries them.
  const expenses = money(propertyLevel[0]?.total)

  return {
    filter,
    property,
    totals: {
      expectedRent: fromMinor(sum('expected')),
      collectedRent: fromMinor(collected),
      outstandingRent: fromMinor(sum('outstanding')),
      expenses: fromMinor(expenses),
      netCashFlow: fromMinor(collected - expenses),
    },
    units: units.map((u) => ({
      unitId: u.id,
      name: u.name,
      unitNumber: u.unit_number,
      status: u.status,
      tenantName: u.tenant_name,
      expected: fromMinor(money(u.expected)),
      collected: fromMinor(money(u.collected)),
      outstanding: fromMinor(money(u.outstanding)),
      expenses: fromMinor(money(u.expenses)),
    })),
    expenseByCategory: categories.map((c) => ({ name: c.name, amount: fromMinor(money(c.total)) })),
  }
}

// ───────────────────────── Rent roll ─────────────────────────

/** Every active lease: who is in which unit, what they pay, what they owe and when it is next due. */
export async function getRentRoll(auth: AuthContext, propertyId?: string): Promise<RentRollRowDto[]> {
  if (propertyId && !canAccessProperty(auth, propertyId)) throw notFound('Property')
  await ensureObligationsGenerated()
  const today = await getToday()
  const allowed = propertyIdFilter(auth)

  const leases = await prisma.lease.findMany({
    where: { status: 'ACTIVE', unit: { ...(propertyId ? { propertyId } : allowed ? { propertyId: allowed } : {}) } },
    include: {
      tenant: { select: { fullName: true, phone: true } },
      unit: { select: { name: true, unitNumber: true, property: { select: { name: true } } } },
      revisions: { orderBy: { effectiveDate: 'asc' } },
      schedules: { orderBy: { effectiveFrom: 'asc' } },
      obligations: {
        where: { override: null },
        select: { dueDate: true, graceDays: true, expectedAmount: true, paidAmount: true, settledOn: true, override: true },
        orderBy: { dueDate: 'asc' },
      },
      deposit: { select: { transactions: { where: { status: 'POSTED' }, select: { type: true, amount: true } } } },
    },
    orderBy: [{ unit: { property: { name: 'asc' } } }, { unit: { unitNumber: 'asc' } }],
  })

  return leases.map((lease) => {
    let outstanding = 0
    let overdue = 0
    let nextDue: LocalDate | null = null
    for (const o of lease.obligations) {
      const s = statusOf(o, today)
      const due = dateOut(o.dueDate)
      if (due <= today) outstanding += s.outstandingMinor
      if (s.isOverdue) overdue += s.outstandingMinor
      if (nextDue === null && s.outstandingMinor > 0 && due >= today) nextDue = due
    }
    let rent = lease.revisions[0]
    for (const revision of lease.revisions) if (dateOut(revision.effectiveDate) <= today) rent = revision
    const schedule = lease.schedules.find((s) => s.effectiveTo === null) ?? lease.schedules.at(-1)
    const deposit = (lease.deposit?.transactions ?? []).reduce((sum, txn) => sum + (txn.type === 'RECEIVED' ? 1 : -1) * minorOf(txn.amount), 0)

    return {
      leaseId: lease.id,
      propertyName: lease.unit.property.name,
      unitName: lease.unit.name,
      unitNumber: lease.unit.unitNumber,
      tenantName: lease.tenant.fullName,
      tenantPhone: lease.tenant.phone,
      startDate: dateOut(lease.startDate),
      endDate: dateOutOpt(lease.endDate),
      currentRent: rent ? moneyOut(rent.amount) : '0.00',
      frequency: schedule ? describeFrequency(schedule) : '',
      nextDueDate: nextDue,
      outstanding: fromMinor(outstanding),
      overdue: fromMinor(overdue),
      depositHeld: fromMinor(deposit),
    }
  })
}

function describeFrequency(s: { frequency: string; intervalUnit: string; intervalCount: number }): string {
  if (s.frequency === 'WEEKLY') return 'Weekly'
  if (s.frequency === 'MONTHLY') return 'Monthly'
  if (s.frequency === 'EVERY_15_DAYS') return 'Every 15 days'
  const unit = s.intervalUnit.toLowerCase()
  return `Every ${s.intervalCount} ${unit}${s.intervalCount === 1 ? '' : 's'}`
}
