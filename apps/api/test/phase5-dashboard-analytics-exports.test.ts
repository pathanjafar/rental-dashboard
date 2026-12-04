import { rm } from 'node:fs/promises'
import { fromMinor, toMinor } from '@rental/shared'
import ExcelJS from 'exceljs'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import {
  api,
  as,
  createStaffTrio,
  mkLease,
  mkProperty,
  mkTenant,
  mkUnit,
  obligationsOf,
  pay,
  prisma,
  resetDb,
  setToday,
  url,
  type Session,
} from './helpers'

let t: Awaited<ReturnType<typeof createStaffTrio>>
let owner: Session
let admin: Session
let staff: Session

/**
 * A small portfolio with a known answer for every figure. Today is 15 Nov 2026.
 *
 *  Alpha   A1  Ravi   ₹10,000 from 1 Sep, due 5th, 3 days grace
 *          A2  Meera  ₹8,000  from 1 Oct, due 5th, 3 days grace
 *          A3  vacant
 *  Beta    B1  Arjun  ₹20,000 from 1 Nov, due 10th, no grace
 */
async function portfolio() {
  const alpha = await mkProperty(owner, { name: 'Alpha' })
  const beta = await mkProperty(owner, { name: 'Beta' })
  const a1 = await mkUnit(owner, alpha.id, { name: 'A1', unitNumber: 'A1' })
  const a2 = await mkUnit(owner, alpha.id, { name: 'A2', unitNumber: 'A2', defaultRent: '8000' })
  await mkUnit(owner, alpha.id, { name: 'A3', unitNumber: 'A3' })
  const b1 = await mkUnit(owner, beta.id, { name: 'B1', unitNumber: 'B1', defaultRent: '20000' })

  const ravi = await mkTenant(owner, { fullName: 'Ravi Kumar', phone: '9000000001' })
  const meera = await mkTenant(owner, { fullName: 'Meera Nair', phone: '9000000002' })
  const arjun = await mkTenant(owner, { fullName: 'Arjun Shah', phone: '9000000003' })

  const l1 = await mkLease(owner, ravi.id, a1.id, { startDate: '2026-09-01', firstDueDate: '2026-09-05', rentAmount: '10000', graceDays: 3, depositAmount: '20000' })
  const l2 = await mkLease(owner, meera.id, a2.id, { startDate: '2026-10-01', firstDueDate: '2026-10-05', rentAmount: '8000', graceDays: 3 })
  const l3 = await mkLease(owner, arjun.id, b1.id, { startDate: '2026-11-01', firstDueDate: '2026-11-10', rentAmount: '20000', graceDays: 0 })

  const dueOf = async (leaseId: string, start: string) => (await obligationsOf(owner, leaseId)).find((o) => o.periodStart === start)!
  const settle = async (leaseId: string, start: string, amount: string, paymentDate: string) => {
    const o = await dueOf(leaseId, start)
    const res = await pay(owner, { leaseId, amount, paymentDate, allocations: [{ obligationId: o.id, amount }] })
    if (res.status !== 201) throw new Error(JSON.stringify(res.body))
    return res.body.payment
  }

  // Ravi: September and October both paid late; November part-paid.
  await settle(l1.id, '2026-09-01', '10000', '2026-10-02')
  await settle(l1.id, '2026-10-01', '10000', '2026-10-20')
  await settle(l1.id, '2026-11-01', '4000', '2026-11-12')
  // Meera: October on time; a November payment that was then reversed.
  await settle(l2.id, '2026-10-01', '8000', '2026-10-04')
  const bounced = await settle(l2.id, '2026-11-01', '8000', '2026-11-06')
  await api().post(url(`/payments/${bounced.id}/reverse`)).set(as(owner)).send({ reason: 'Cheque bounced' })
  // Arjun: November on time.
  await settle(l3.id, '2026-11-01', '20000', '2026-11-10')

  // A deposit, which must never show up as rent.
  await api().post(url(`/leases/${l1.id}/deposit/transactions`)).set(as(owner)).send({ type: 'RECEIVED', amount: '20000', txnDate: '2026-09-01' })

  const category = async (name: string) => (await api().post(url('/expense-categories')).set(as(owner)).send({ name })).body
  const maintenance = await category('Maintenance')
  const repairs = await category('Repairs')
  const other = await category('Other')
  const spend = async (body: object) => (await api().post(url('/expenses')).set(as(owner)).send({ method: 'CASH', ...body })).body
  await spend({ title: 'Lift servicing', amount: '3000', categoryId: maintenance.id, scope: 'PROPERTY', propertyId: alpha.id, expenseDate: '2026-11-03' })
  await spend({ title: 'Geyser repair', amount: '1500', categoryId: repairs.id, scope: 'UNIT', unitId: a1.id, expenseDate: '2026-11-08' })
  await spend({ title: 'Accountant', amount: '2000', categoryId: other.id, scope: 'GENERAL', expenseDate: '2026-11-09' })
  await spend({ title: 'Door lock', amount: '500', categoryId: repairs.id, scope: 'PROPERTY', propertyId: beta.id, expenseDate: '2026-10-15' })
  const mistake = await spend({ title: 'Entered by mistake', amount: '999', categoryId: other.id, scope: 'PROPERTY', propertyId: alpha.id, expenseDate: '2026-11-10' })
  await api().post(url(`/expenses/${mistake.id}/void`)).set(as(owner)).send({ reason: 'Not ours' })

  return { alpha, beta, a1, a2, b1, ravi, meera, arjun, l1, l2, l3 }
}

beforeEach(async () => {
  await resetDb()
  setToday('2026-11-15')
  t = await createStaffTrio()
  owner = t.ownerSession
  admin = t.adminSession
  staff = t.staffSession
})

afterAll(async () => {
  await rm(new URL('../.test-uploads', import.meta.url), { recursive: true, force: true })
  await prisma.$disconnect()
})

const summary = async (query = '', session: Session = owner) => (await api().get(url(`/dashboard/summary${query}`)).set(as(session))).body
const charts = async (query = '') => (await api().get(url(`/dashboard/charts${query}`)).set(as(owner))).body

describe('dashboard summary', () => {
  it('this month: every figure matches the known portfolio', async () => {
    await portfolio()
    const s = await summary()

    expect(s.filter).toMatchObject({ preset: 'this_month', from: '2026-11-01', to: '2026-11-30', today: '2026-11-15' })
    expect(s.portfolio).toEqual({ properties: 2, units: 4, occupiedUnits: 3, vacantUnits: 1, unavailableUnits: 0, occupancyRate: 75, activeTenants: 3 })
    expect(s.money).toEqual({
      expectedRent: '38000.00', // 10,000 + 8,000 + 20,000 falling due in November
      collectedRent: '24000.00', // 4,000 + 20,000 received in November; the reversed 8,000 is not income
      outstandingRent: '14000.00', // Ravi 6,000 + Meera 8,000
      overdueRent: '14000.00',
      expenses: '6500.00', // 3,000 + 1,500 + 2,000; the voided 999 is not counted
      netCashFlow: '17500.00', // 24,000 − 6,500
      collectionRate: 63.2, // 24,000 of 38,000
      depositsHeld: '20000.00',
    })
    expect(s.attention).toEqual({ overdueCount: 2, dueTodayCount: 0, leasesEndingSoon: 0 })
  })

  it('keeps expected rent and collected rent separate', async () => {
    await portfolio()
    const lastMonth = (await summary('?preset=last_month')).money
    // In October ₹18,000 fell due, but ₹28,000 arrived (it included September's late rent).
    expect(lastMonth.expectedRent).toBe('18000.00')
    expect(lastMonth.collectedRent).toBe('28000.00')
    expect(lastMonth.expenses).toBe('500.00')
    expect(lastMonth.netCashFlow).toBe('27500.00')
    expect(lastMonth.outstandingRent).toBe('0.00')
  })

  it('does not count unpaid rent as collected', async () => {
    const alpha = await mkProperty(owner, { name: 'Alpha' })
    const unit = await mkUnit(owner, alpha.id)
    const tenant = await mkTenant(owner)
    await mkLease(owner, tenant.id, unit.id) // three months due, nothing paid
    const s = (await summary('?preset=this_year')).money
    expect(s.expectedRent).toBe('40000.00')
    expect(s.collectedRent).toBe('0.00')
    expect(s.netCashFlow).toBe('0.00')
    expect(s.outstandingRent).toBe('30000.00')
  })

  it('never counts a security deposit as income', async () => {
    const p = await portfolio()
    const before = (await summary('?preset=this_year')).money
    await api().post(url(`/leases/${p.l2.id}/deposit/transactions`)).set(as(owner)).send({ type: 'RECEIVED', amount: '16000', txnDate: '2026-11-15' })
    const after = (await summary('?preset=this_year')).money
    expect(after.collectedRent).toBe(before.collectedRent)
    expect(after.netCashFlow).toBe(before.netCashFlow)
    expect(after.depositsHeld).toBe('36000.00')
  })

  it('supports every date preset and a custom range', async () => {
    await portfolio()
    expect((await summary('?preset=today')).filter).toMatchObject({ from: '2026-11-15', to: '2026-11-15' })
    expect((await summary('?preset=this_week')).filter).toMatchObject({ from: '2026-11-09', to: '2026-11-15' })
    expect((await summary('?preset=this_year')).filter).toMatchObject({ from: '2026-01-01', to: '2026-12-31' })

    const week = (await summary('?preset=this_week')).money
    expect(week.collectedRent).toBe('24000.00') // 20,000 on the 10th and 4,000 on the 12th
    expect(week.expectedRent).toBe('20000.00') // only Arjun's rent fell due this week
    expect(week.expenses).toBe('2000.00')

    const custom = (await summary('?preset=custom&from=2026-10-01&to=2026-10-10')).money
    expect(custom.collectedRent).toBe('18000.00') // 2 Oct and 4 Oct
    expect((await api().get(url('/dashboard/summary?preset=custom&from=2026-10-01')).set(as(owner))).status).toBe(400)
    expect((await api().get(url('/dashboard/summary?preset=custom&from=2026-10-10&to=2026-10-01')).set(as(owner))).status).toBe(400)
  })

  it('filters by property, unit and tenant', async () => {
    const p = await portfolio()

    const alpha = await summary(`?propertyId=${p.alpha.id}`)
    expect(alpha.portfolio).toMatchObject({ properties: 1, units: 3, occupiedUnits: 2, vacantUnits: 1, activeTenants: 2 })
    expect(alpha.money).toMatchObject({
      expectedRent: '18000.00',
      collectedRent: '4000.00',
      outstandingRent: '14000.00',
      expenses: '4500.00', // the general expense belongs to no property
      netCashFlow: '-500.00',
    })

    const unit = (await summary(`?unitId=${p.a1.id}`)).money
    expect(unit).toMatchObject({ expectedRent: '10000.00', collectedRent: '4000.00', outstandingRent: '6000.00', expenses: '1500.00' })

    const tenant = (await summary(`?tenantId=${p.arjun.id}`)).money
    expect(tenant).toMatchObject({ expectedRent: '20000.00', collectedRent: '20000.00', outstandingRent: '0.00' })
  })

  it('reports rent due today', async () => {
    await portfolio()
    setToday('2026-12-05') // December rent for A1 and A2 falls due
    expect((await summary()).attention).toMatchObject({ dueTodayCount: 2 })
  })

  it('is closed to admin until granted, and always to staff by default', async () => {
    await portfolio()
    expect((await api().get(url('/dashboard/summary')).set(as(admin))).status).toBe(403)
    expect((await api().get(url('/dashboard/summary')).set(as(staff))).status).toBe(403)

    await api().put(url(`/users/${t.admin.id}/permissions`)).set(as(owner)).send({ overrides: [{ permission: 'reports.view', granted: true }] })
    expect((await api().get(url('/dashboard/summary')).set(as(admin))).status).toBe(200)
  })

  it('a staff user granted reports sees only their assigned properties', async () => {
    const p = await portfolio()
    await api().put(url(`/users/${t.staff.id}/permissions`)).set(as(owner)).send({ overrides: [{ permission: 'reports.view', granted: true }] })
    await api().put(url(`/users/${t.staff.id}/property-access`)).set(as(owner)).send({ propertyIds: [p.beta.id] })

    const s = await summary('', staff)
    expect(s.portfolio).toMatchObject({ properties: 1, units: 1 })
    expect(s.money).toMatchObject({ expectedRent: '20000.00', collectedRent: '20000.00', expenses: '0.00' })
    expect((await api().get(url(`/dashboard/summary?propertyId=${p.alpha.id}`)).set(as(staff))).status).toBe(404)
  })

  it('reconciles with the tenant ledgers', async () => {
    const p = await portfolio()
    const year = (await summary('?preset=this_year')).money
    const ledgers = await Promise.all([p.ravi, p.meera, p.arjun].map(async (x) => (await api().get(url(`/tenants/${x.id}/ledger`)).set(as(owner))).body))

    const total = (pick: (l: any) => string) => fromMinor(ledgers.reduce((s, l) => s + toMinor(pick(l)), 0))
    expect(year.collectedRent).toBe(total((l) => l.totals.paid))
    expect(year.outstandingRent).toBe(total((l) => l.totals.outstanding))
    expect(year.overdueRent).toBe(total((l) => l.totals.overdue))
    expect(year.collectedRent).toBe('52000.00')
  })
})

describe('dashboard charts', () => {
  it('monthly expected vs collected, expenses and outstanding trend', async () => {
    await portfolio()
    const c = await charts('?preset=this_year')
    expect(c.monthly.map((m: any) => m.month)).toEqual([
      '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12',
    ])
    const month = (m: string) => c.monthly.find((x: any) => x.month === m)

    expect(month('2026-08')).toEqual({ month: '2026-08', expected: '0.00', collected: '0.00', expenses: '0.00', net: '0.00', outstanding: '0.00' })
    // September's rent fell due but was not paid until October: outstanding at month end.
    expect(month('2026-09')).toEqual({ month: '2026-09', expected: '10000.00', collected: '0.00', expenses: '0.00', net: '0.00', outstanding: '10000.00' })
    expect(month('2026-10')).toEqual({ month: '2026-10', expected: '18000.00', collected: '28000.00', expenses: '500.00', net: '27500.00', outstanding: '0.00' })
    expect(month('2026-11')).toEqual({ month: '2026-11', expected: '38000.00', collected: '24000.00', expenses: '6500.00', net: '17500.00', outstanding: '14000.00' })
    // December has not started: rent is expected, nothing is yet outstanding.
    expect(month('2026-12')).toEqual({ month: '2026-12', expected: '38000.00', collected: '0.00', expenses: '0.00', net: '0.00', outstanding: null })
  })

  it('a short range still gets twelve months of trend', async () => {
    await portfolio()
    const c = await charts()
    expect(c.monthly).toHaveLength(12)
    expect(c.monthly[0].month).toBe('2025-12')
    expect(c.monthly.at(-1).month).toBe('2026-11')
  })

  it('income by property, expenses by category, occupancy and status distribution', async () => {
    const p = await portfolio()
    const c = await charts()

    expect(c.propertyIncome).toEqual([
      { propertyId: p.alpha.id, name: 'Alpha', expected: '18000.00', collected: '4000.00', expenses: '4500.00', net: '-500.00' },
      { propertyId: p.beta.id, name: 'Beta', expected: '20000.00', collected: '20000.00', expenses: '0.00', net: '20000.00' },
    ])
    expect(c.expenseByCategory.map((x: any) => [x.name, x.amount])).toEqual([
      ['Maintenance', '3000.00'],
      ['Other', '2000.00'],
      ['Repairs', '1500.00'],
    ])
    expect(c.monthlyExpenseByCategory.find((m: any) => m.month === '2026-11').byCategory).toEqual({ Maintenance: '3000.00', Other: '2000.00', Repairs: '1500.00' })
    expect(c.monthlyExpenseByCategory.find((m: any) => m.month === '2026-10').byCategory).toEqual({ Repairs: '500.00' })

    expect(c.occupancy).toEqual([
      { propertyId: p.alpha.id, name: 'Alpha', total: 3, occupied: 2, vacant: 1, rate: 66.7 },
      { propertyId: p.beta.id, name: 'Beta', total: 1, occupied: 1, vacant: 0, rate: 100 },
    ])
    expect(c.statusDistribution).toEqual([
      { status: 'OVERDUE', count: 1, amount: '8000.00' },
      { status: 'PARTIALLY_PAID', count: 1, amount: '10000.00' },
      { status: 'PAID_ON_TIME', count: 1, amount: '20000.00' },
    ])
    // Sums agree with the summary for the same filter.
    const s = await summary()
    const sumOf = (key: string) => fromMinor(c.propertyIncome.reduce((n: number, x: any) => n + toMinor(x[key]), 0))
    expect(sumOf('expected')).toBe(s.money.expectedRent)
    expect(sumOf('collected')).toBe(s.money.collectedRent)
  })

  it('includes tenant performance for those allowed to see analytics', async () => {
    await portfolio()
    const c = await charts()
    expect(c.tenantPerformance.map((x: any) => [x.fullName, x.reliabilityScore])).toEqual([['Ravi Kumar', 25]])
  })
})

describe('tenant payment analytics', () => {
  const analytics = async (query = '') => (await api().get(url(`/analytics/tenants${query}`)).set(as(owner))).body

  it('calculates every figure from recorded history', async () => {
    const p = await portfolio()
    const ravi = (await api().get(url(`/analytics/tenants/${p.ravi.id}`)).set(as(owner))).body

    expect(ravi).toMatchObject({
      fullName: 'Ravi Kumar',
      totalObligations: 5,
      totalExpected: '50000.00',
      totalPaid: '24000.00',
      outstanding: '6000.00',
      overdue: '6000.00',
      overdueCount: 1,
      assessedCount: 3,
      onTimeCount: 0,
      lateCount: 3,
      earlyCount: 0,
      consecutiveLate: 3,
      labels: ['CONSISTENTLY_LATE'],
    })
    // Delay from due date: Sep paid 2 Oct (27 days), Oct paid 20 Oct (15), Nov still unpaid at 15 Nov (10).
    expect(ravi.averageDelayDays).toBe(17.3)
    // Days beyond grace: 24, 12 and 7 → mean 14.33 → delay 0.522. Overdue 6,000 of 30,000 → arrears 0.8.
    expect(ravi.components).toEqual({ onTimeRate: 0, delay: 0.522, arrears: 0.8 })
    expect(ravi.reliabilityScore).toBe(25) // 100 × (0.6×0 + 0.25×0.522 + 0.15×0.8)
  })

  it('withholds a score when there is too little history, and still reports the facts', async () => {
    const p = await portfolio()
    const arjun = (await api().get(url(`/analytics/tenants/${p.arjun.id}`)).set(as(owner))).body
    expect(arjun).toMatchObject({ reliabilityScore: null, components: null, labels: ['INSUFFICIENT_HISTORY'], assessedCount: 1, onTimeCount: 1, totalPaid: '20000.00' })
  })

  it('gives a perfect payer 100 and identifies an early payer', async () => {
    const property = await mkProperty(owner)
    const unit = await mkUnit(owner, property.id)
    const tenant = await mkTenant(owner, { fullName: 'Punctual Priya', phone: '9000000009' })
    const lease = await mkLease(owner, tenant.id, unit.id, { startDate: '2026-06-01', firstDueDate: '2026-06-05' })
    for (const o of (await obligationsOf(owner, lease.id)).filter((x) => x.dueDate <= '2026-11-15')) {
      // Each month's rent, three days before it is due.
      const early = `${o.dueDate.slice(0, 8)}02`
      await pay(owner, { leaseId: lease.id, amount: '10000', paymentDate: early, allocations: [{ obligationId: o.id, amount: '10000' }] })
    }
    const result = (await api().get(url(`/analytics/tenants/${tenant.id}`)).set(as(owner))).body
    expect(result).toMatchObject({ reliabilityScore: 100, assessedCount: 6, onTimeCount: 6, earlyCount: 6, lateCount: 0, averageDelayDays: 0, trend: 'STABLE' })
    expect(result.labels).toEqual(['PAYS_EARLY'])
  })

  it('lists tenants, worst score first, with filters', async () => {
    await portfolio()
    const list = await analytics()
    expect(list.meta.total).toBe(3)
    expect(list.data[0].fullName).toBe('Ravi Kumar') // the only one with a score
    expect((await analytics('?label=CONSISTENTLY_LATE')).data.map((x: any) => x.fullName)).toEqual(['Ravi Kumar'])
    expect((await analytics('?label=INSUFFICIENT_HISTORY')).data.map((x: any) => x.fullName)).toEqual(['Arjun Shah', 'Meera Nair'])
    expect((await analytics('?search=meera')).meta.total).toBe(1)
    expect((await analytics('?sort=outstanding')).data.map((x: any) => x.outstanding)).toEqual(['8000.00', '6000.00', '0.00'])
  })

  it('is deterministic: asking twice gives the same answer', async () => {
    await portfolio()
    expect(await analytics()).toEqual(await analytics())
  })

  it('is closed to admin until granted, and to staff', async () => {
    await portfolio()
    expect((await api().get(url('/analytics/tenants')).set(as(admin))).status).toBe(403)
    expect((await api().get(url('/analytics/tenants')).set(as(staff))).status).toBe(403)
    await api().put(url(`/users/${t.admin.id}/permissions`)).set(as(owner)).send({ overrides: [{ permission: 'analytics.view', granted: true }] })
    expect((await api().get(url('/analytics/tenants')).set(as(admin))).status).toBe(200)
  })
})

describe('reports', () => {
  it('property report: totals and a line per unit', async () => {
    const p = await portfolio()
    const report = (await api().get(url(`/reports/property/${p.alpha.id}`)).set(as(owner))).body
    expect(report.property).toEqual({ id: p.alpha.id, name: 'Alpha' })
    expect(report.totals).toEqual({ expectedRent: '18000.00', collectedRent: '4000.00', outstandingRent: '14000.00', expenses: '4500.00', netCashFlow: '-500.00' })
    expect(report.units.map((u: any) => [u.unitNumber, u.status, u.tenantName, u.expected, u.collected, u.outstanding, u.expenses])).toEqual([
      ['A1', 'OCCUPIED', 'Ravi Kumar', '10000.00', '4000.00', '6000.00', '1500.00'],
      ['A2', 'OCCUPIED', 'Meera Nair', '8000.00', '0.00', '8000.00', '0.00'],
      ['A3', 'VACANT', null, '0.00', '0.00', '0.00', '0.00'],
    ])
    expect(report.expenseByCategory).toEqual([{ name: 'Maintenance', amount: '3000.00' }, { name: 'Repairs', amount: '1500.00' }])
  })

  it('rent roll: one line per active lease', async () => {
    await portfolio()
    const roll = (await api().get(url('/reports/rent-roll')).set(as(owner))).body
    expect(roll.map((r: any) => [r.propertyName, r.unitNumber, r.tenantName, r.currentRent, r.frequency, r.nextDueDate, r.outstanding, r.overdue, r.depositHeld])).toEqual([
      ['Alpha', 'A1', 'Ravi Kumar', '10000.00', 'Monthly', '2026-12-05', '6000.00', '6000.00', '20000.00'],
      ['Alpha', 'A2', 'Meera Nair', '8000.00', 'Monthly', '2026-12-05', '8000.00', '8000.00', '0.00'],
      ['Beta', 'B1', 'Arjun Shah', '20000.00', 'Monthly', '2026-12-10', '0.00', '0.00', '0.00'],
    ])
  })
})

describe('PDF and Excel exports', () => {
  const download = (path: string, session: Session = owner) => api().get(url(path)).set(as(session)).responseType('blob')

  /** Reads a workbook back into rows of plain cell values. */
  async function sheetRows(buffer: Buffer): Promise<unknown[][]> {
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer)
    const rows: unknown[][] = []
    workbook.worksheets[0]!.eachRow((row) => rows.push((row.values as unknown[]).slice(1)))
    return rows
  }

  it('downloads the tenant ledger as Excel with the same figures as the ledger', async () => {
    const p = await portfolio()
    const res = await download(`/tenants/${p.ravi.id}/ledger/export?format=xlsx`)
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain('spreadsheetml')
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="ledger-ravi-kumar\.xlsx"/)
    expect(res.headers['cache-control']).toBe('no-store')

    const rows = await sheetRows(res.body)
    const ledger = (await api().get(url(`/tenants/${p.ravi.id}/ledger`)).set(as(owner))).body
    const headerIndex = rows.findIndex((r) => r[0] === 'Date')
    expect(rows[headerIndex]).toEqual(['Date', 'Type', 'Description', 'Debit', 'Credit', 'Balance'])

    const body = rows.slice(headerIndex + 1, headerIndex + 1 + ledger.entries.length)
    expect(body).toHaveLength(ledger.entries.length)
    expect(body.map((r) => [r[0], r[5]])).toEqual(ledger.entries.map((e: any) => [e.date, Number(e.balance)]))
    // Amounts are real numbers, so they can be summed in Excel.
    expect(typeof body[0]![5]).toBe('number')
    expect(rows.at(-1)![5]).toBe(Number(ledger.closingBalance))
    expect(rows.find((r) => r[0] === 'Closing balance')?.[1]).toBe(ledger.closingBalance)
  })

  it('downloads the tenant ledger as PDF', async () => {
    const p = await portfolio()
    const res = await download(`/tenants/${p.ravi.id}/ledger/export?format=pdf&from=2026-10-01`)
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('application/pdf')
    expect(res.headers['content-disposition']).toContain('.pdf')
    expect(res.body.subarray(0, 5).toString()).toBe('%PDF-')
    expect(res.body.subarray(-6).toString()).toContain('%%EOF')
    expect(res.body.length).toBeGreaterThan(1500)
  })

  it.each(['rent-roll', 'payments', 'expenses', 'obligations', 'tenant-analytics'])('exports "%s" as both Excel and PDF', async (type) => {
    await portfolio()
    const xlsx = await download(`/reports/export?type=${type}&format=xlsx`)
    expect(xlsx.status).toBe(200)
    expect(xlsx.body.subarray(0, 2).toString()).toBe('PK')
    expect((await sheetRows(xlsx.body)).length).toBeGreaterThan(3)

    const pdf = await download(`/reports/export?type=${type}&format=pdf`)
    expect(pdf.status).toBe(200)
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-')
  })

  it('export totals match the dashboard', async () => {
    await portfolio()
    const s = await summary()

    const payments = await sheetRows((await download('/reports/export?type=payments&format=xlsx')).body)
    const header = payments.findIndex((r) => r[0] === 'Date')
    const amountCol = (payments[header] as string[]).indexOf('Amount')
    const statusCol = (payments[header] as string[]).indexOf('Status')
    expect(payments.at(-1)![amountCol]).toBe(Number(s.money.collectedRent))
    // The reversed payment is listed, marked, and left out of the total.
    const reversed = payments.filter((r) => r[statusCol] === 'Reversed')
    expect(reversed).toHaveLength(1)
    expect(reversed[0]![amountCol]).toBe(8000)

    const expenses = await sheetRows((await download('/reports/export?type=expenses&format=xlsx')).body)
    const eHeader = expenses.findIndex((r) => r[0] === 'Date')
    expect(expenses.at(-1)![(expenses[eHeader] as string[]).indexOf('Amount')]).toBe(Number(s.money.expenses))
  })

  it('exports the property report and requires a property for it', async () => {
    const p = await portfolio()
    expect((await download('/reports/export?type=property')).status).toBe(400)
    const res = await download(`/reports/export?type=property&format=xlsx&propertyId=${p.alpha.id}`)
    const rows = await sheetRows(res.body)
    expect(rows.find((r) => r[0] === 'Net rental cash flow')?.[1]).toBe('-500.00')
    expect(rows.some((r) => r[0] === 'A1 (A1)')).toBe(true)
  })

  it('neutralises spreadsheet formulas in text', async () => {
    const property = await mkProperty(owner)
    const unit = await mkUnit(owner, property.id)
    const tenant = await mkTenant(owner, { fullName: '=HYPERLINK("http://evil.example","Click")', phone: '9000000077' })
    const lease = await mkLease(owner, tenant.id, unit.id)
    await pay(owner, { leaseId: lease.id, amount: '100', paymentDate: '2026-11-15', reference: '+1+1' })

    const rows = await sheetRows((await download('/reports/export?type=payments&format=xlsx')).body)
    const cells = rows.flat().filter((c): c is string => typeof c === 'string')
    expect(cells.some((c) => c.startsWith('=') || c.startsWith('+'))).toBe(false)
    expect(cells).toContain(`'=HYPERLINK("http://evil.example","Click")`)
  })

  it('respects permissions', async () => {
    const p = await portfolio()
    expect((await download('/reports/export?type=payments', staff)).status).toBe(403)
    expect((await download('/reports/export?type=payments', admin)).status).toBe(403)
    // Staff may give a tenant on their own property a statement, but not anyone else's.
    await api().put(url(`/users/${t.staff.id}/property-access`)).set(as(owner)).send({ propertyIds: [p.beta.id] })
    expect((await download(`/tenants/${p.arjun.id}/ledger/export`, staff)).status).toBe(200)
    expect((await download(`/tenants/${p.ravi.id}/ledger/export`, staff)).status).toBe(404)
    expect((await download('/reports/export?type=nonsense')).status).toBe(400)
  })
})

describe('attachments', () => {
  const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n')
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)])

  const upload = (session: Session, fields: Record<string, string>, data: Buffer, filename: string, contentType = 'application/pdf') => {
    let req = api().post(url('/attachments')).set(as(session))
    for (const [key, value] of Object.entries(fields)) req = req.field(key, value)
    return req.attach('file', data, { filename, contentType })
  }

  it('attaches an agreement to a lease and downloads it back unchanged', async () => {
    const p = await portfolio()
    const res = await upload(owner, { entityType: 'lease', entityId: p.l1.id, kind: 'AGREEMENT' }, PDF, 'Rent agreement 2026.pdf')
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ entityType: 'lease', entityId: p.l1.id, kind: 'AGREEMENT', fileName: 'Rent agreement 2026.pdf', mimeType: 'application/pdf', sizeBytes: PDF.length, uploadedBy: { id: t.owner.id } })
    expect(JSON.stringify(res.body)).not.toContain('storageKey')

    const list = (await api().get(url(`/attachments?entityType=lease&entityId=${p.l1.id}`)).set(as(owner))).body
    expect(list).toHaveLength(1)

    const file = await api().get(url(`/attachments/${res.body.id}/download`)).set(as(owner)).responseType('blob')
    expect(file.status).toBe(200)
    expect(file.headers['content-type']).toBe('application/pdf')
    expect(file.headers['content-disposition']).toMatch(/^attachment;/) // never rendered inline
    expect(Buffer.compare(file.body, PDF)).toBe(0)
    expect(await prisma.auditLog.count({ where: { action: 'attachment.uploaded' } })).toBe(1)
  })

  it('attaches receipts to payments and expenses', async () => {
    const p = await portfolio()
    const payment = (await api().get(url('/payments')).set(as(owner))).body.data[0]
    const expense = (await api().get(url('/expenses')).set(as(owner))).body.data[0]
    expect((await upload(owner, { entityType: 'payment', entityId: payment.id, kind: 'RECEIPT' }, PNG, 'receipt.png', 'image/png')).status).toBe(201)
    expect((await upload(owner, { entityType: 'expense', entityId: expense.id, kind: 'RECEIPT' }, PDF, 'bill.pdf')).status).toBe(201)
    expect((await upload(owner, { entityType: 'tenant', entityId: p.ravi.id, kind: 'ID_PROOF' }, PNG, 'id.png', 'image/png')).body.kind).toBe('ID_PROOF')
  })

  it('judges a file by its contents, not its name or declared type', async () => {
    const p = await portfolio()
    const script = Buffer.from('<html><script>alert(1)</script></html>')
    const disguised = await upload(owner, { entityType: 'lease', entityId: p.l1.id }, script, 'agreement.pdf', 'application/pdf')
    expect(disguised.status).toBe(400)
    expect(disguised.body.error.code).toBe('UNSUPPORTED_FILE_TYPE')

    const exe = await upload(owner, { entityType: 'lease', entityId: p.l1.id }, Buffer.from('MZ\x90\x00binary'), 'photo.png', 'image/png')
    expect(exe.status).toBe(400)
    expect(await prisma.attachment.count()).toBe(0)

    // A real PNG mislabelled as a PDF is stored as what it is.
    const honest = await upload(owner, { entityType: 'lease', entityId: p.l1.id }, PNG, 'scan.pdf', 'application/pdf')
    expect(honest.body.mimeType).toBe('image/png')
  })

  it('never lets an upload choose where it is stored', async () => {
    const p = await portfolio()
    const res = await upload(owner, { entityType: 'lease', entityId: p.l1.id }, PDF, '../../../etc/passwd.pdf')
    expect(res.status).toBe(201)
    expect(res.body.fileName).toBe('passwd.pdf')
    const row = await prisma.attachment.findUniqueOrThrow({ where: { id: res.body.id } })
    expect(row.storageKey).toMatch(new RegExp(`^lease/${p.l1.id}/[0-9a-f-]{36}\\.pdf$`))
  })

  it('rejects a file over 10 MB and a request with no file', async () => {
    const p = await portfolio()
    const big = Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)])
    const res = await upload(owner, { entityType: 'lease', entityId: p.l1.id }, big, 'huge.pdf')
    expect(res.status).toBe(413)
    expect(res.body.error.code).toBe('FILE_TOO_LARGE')

    const none = await api().post(url('/attachments')).set(as(owner)).field('entityType', 'lease').field('entityId', p.l1.id)
    expect(none.status).toBe(400)
    expect(none.body.error.code).toBe('FILE_REQUIRED')
  })

  it("follows the permissions and property scope of the record it is attached to", async () => {
    const p = await portfolio()
    const attached = (await upload(owner, { entityType: 'lease', entityId: p.l1.id }, PDF, 'a.pdf')).body
    await api().put(url(`/users/${t.staff.id}/property-access`)).set(as(owner)).send({ propertyIds: [p.beta.id] })

    // Alpha is not this staff user's property.
    expect((await api().get(url(`/attachments/${attached.id}/download`)).set(as(staff))).status).toBe(404)
    expect((await api().get(url(`/attachments?entityType=lease&entityId=${p.l1.id}`)).set(as(staff))).status).toBe(404)
    // Beta is, but staff cannot manage leases.
    expect((await upload(staff, { entityType: 'lease', entityId: p.l3.id }, PDF, 'b.pdf')).status).toBe(403)
    // They can attach a receipt to a payment there.
    const payment = (await api().get(url('/payments')).set(as(staff))).body.data[0]
    expect((await upload(staff, { entityType: 'payment', entityId: payment.id, kind: 'RECEIPT' }, PNG, 'r.png', 'image/png')).status).toBe(201)
    expect((await api().get(url(`/attachments/${attached.id}/download`))).status).toBe(401)
  })

  it('removing an attachment hides it and keeps the record', async () => {
    const p = await portfolio()
    const attached = (await upload(owner, { entityType: 'lease', entityId: p.l1.id }, PDF, 'a.pdf')).body
    expect((await api().delete(url(`/attachments/${attached.id}`)).set(as(owner))).status).toBe(204)
    expect((await api().get(url(`/attachments?entityType=lease&entityId=${p.l1.id}`)).set(as(owner))).body).toEqual([])
    expect((await api().get(url(`/attachments/${attached.id}/download`)).set(as(owner))).status).toBe(404)
    expect(await prisma.attachment.count()).toBe(1)
  })
})
