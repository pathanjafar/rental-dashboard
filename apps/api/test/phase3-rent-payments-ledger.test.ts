import { randomUUID } from 'node:crypto'
import { OBLIGATION_STATUSES, fromMinor, toMinor } from '@rental/shared'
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
  setNow,
  setToday,
  standardTenancy,
  url,
  type Session,
} from './helpers'

let t: Awaited<ReturnType<typeof createStaffTrio>>
let owner: Session
let admin: Session
let staff: Session

beforeEach(async () => {
  await resetDb()
  setToday('2026-11-15')
  t = await createStaffTrio()
  owner = t.ownerSession
  admin = t.adminSession
  staff = t.staffSession
})

afterAll(async () => {
  await prisma.$disconnect()
})

/** The obligation of a lease whose period starts on the given day. */
async function due(leaseId: string, periodStart: string) {
  const found = (await obligationsOf(owner, leaseId)).find((o) => o.periodStart === periodStart)
  if (!found) throw new Error(`no obligation starting ${periodStart}`)
  return found
}

const ledgerOf = async (tenantId: string, query = '') => (await api().get(url(`/tenants/${tenantId}/ledger${query}`)).set(as(owner))).body

describe('rent obligations are generated from the lease', () => {
  it('each obligation carries the tenant, lease, unit, period, due date and amounts', async () => {
    const { lease, tenant, unit, property } = await standardTenancy(owner)
    const [first] = await obligationsOf(owner, lease.id)
    expect(first).toMatchObject({
      leaseId: lease.id,
      tenant: { id: tenant.id, fullName: 'Ravi Kumar' },
      unit: { id: unit.id },
      property: { id: property.id },
      periodStart: '2026-09-01',
      periodEnd: '2026-09-30',
      dueDate: '2026-09-05',
      graceDays: 3,
      graceEndDate: '2026-09-08',
      expectedAmount: '10000.00',
      paidAmount: '0.00',
      outstandingAmount: '10000.00',
      status: 'OVERDUE',
      isProrated: false,
    })
  })

  it('generating again creates nothing: no duplicates, ever', async () => {
    const { lease } = await standardTenancy(owner)
    const before = await prisma.rentObligation.findMany({ orderBy: { periodStart: 'asc' } })
    expect(before).toHaveLength(5)

    for (let i = 0; i < 3; i++) {
      const res = await api().post(url(`/leases/${lease.id}/generate-obligations`)).set(as(owner))
      expect(res.body).toEqual({ created: 0 })
    }
    // Listing dues also triggers generation; it must be equally harmless.
    await obligationsOf(owner, lease.id)
    await Promise.all([1, 2, 3, 4].map(() => api().post(url(`/leases/${lease.id}/generate-obligations`)).set(as(owner))))

    const after = await prisma.rentObligation.findMany({ orderBy: { periodStart: 'asc' } })
    expect(after.map((o) => o.id)).toEqual(before.map((o) => o.id))
    expect(after.map((o) => o.updatedAt.toISOString())).toEqual(before.map((o) => o.updatedAt.toISOString()))
  })

  it('new obligations appear as time passes; existing ones are left exactly as they were', async () => {
    const { lease } = await standardTenancy(owner)
    const nov = await due(lease.id, '2026-11-01')
    await pay(owner, { leaseId: lease.id, amount: '4000', paymentDate: '2026-11-10', allocations: [{ obligationId: nov.id, amount: '4000' }] })
    const before = await prisma.rentObligation.findMany({ orderBy: { periodStart: 'asc' } })

    setToday('2027-01-20') // two months on: the horizon now reaches 21 March
    const dues = await obligationsOf(owner, lease.id)
    expect(dues.map((o) => o.periodStart)).toEqual([
      '2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01', '2027-01-01', '2027-02-01', '2027-03-01',
    ])

    const after = await prisma.rentObligation.findMany({ where: { id: { in: before.map((o) => o.id) } }, orderBy: { periodStart: 'asc' } })
    expect(after.map((o) => [o.expectedAmount.toFixed(2), o.paidAmount.toFixed(2), o.updatedAt.toISOString()])).toEqual(
      before.map((o) => [o.expectedAmount.toFixed(2), o.paidAmount.toFixed(2), o.updatedAt.toISOString()]),
    )
  })

  it('stops at the lease end date and prorates the final period', async () => {
    const { lease } = await standardTenancy(owner, { endDate: '2026-12-15' })
    const dues = await obligationsOf(owner, lease.id)
    expect(dues.map((o) => [o.periodStart, o.periodEnd, o.expectedAmount, o.isProrated])).toEqual([
      ['2026-09-01', '2026-09-30', '10000.00', false],
      ['2026-10-01', '2026-10-31', '10000.00', false],
      ['2026-11-01', '2026-11-30', '10000.00', false],
      ['2026-12-01', '2026-12-15', '4838.71', true], // 15 of 31 days
    ])
  })

  it('a mid-cycle move-in is billed a prorated first period', async () => {
    const property = await mkProperty(owner)
    const unit = await mkUnit(owner, property.id)
    const tenant = await mkTenant(owner)
    const lease = await mkLease(owner, tenant.id, unit.id, { startDate: '2026-10-17', cycleAnchorDate: '2026-11-01', firstDueDate: '2026-11-05' })
    const dues = await obligationsOf(owner, lease.id)
    expect(dues.slice(0, 2).map((o) => [o.periodStart, o.periodEnd, o.dueDate, o.expectedAmount, o.isProrated])).toEqual([
      ['2026-10-17', '2026-10-31', '2026-10-17', '4838.71', true], // 15 of October's 31 days, due on move-in
      ['2026-11-01', '2026-11-30', '2026-11-05', '10000.00', false],
    ])
  })

  it('supports weekly, 15-day and custom schedules for different tenants', async () => {
    const property = await mkProperty(owner)
    const make = async (n: number, terms: Record<string, unknown>) => {
      const unit = await mkUnit(owner, property.id, { unitNumber: String(n) })
      const tenant = await mkTenant(owner, { fullName: `Tenant ${n}`, phone: `900000010${n}` })
      return mkLease(owner, tenant.id, unit.id, { startDate: '2026-11-02', firstDueDate: '2026-11-02', ...terms })
    }
    const weekly = await make(1, { frequency: 'WEEKLY', rentAmount: '2500' })
    const fifteen = await make(2, { frequency: 'EVERY_15_DAYS', rentAmount: '5000' })
    const custom = await make(3, { frequency: 'CUSTOM', intervalUnit: 'DAY', intervalCount: 10, rentAmount: '3000' })

    const starts = async (leaseId: string) => (await obligationsOf(owner, leaseId)).slice(0, 4).map((o) => o.periodStart)
    expect(await starts(weekly.id)).toEqual(['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23'])
    expect(await starts(fifteen.id)).toEqual(['2026-11-02', '2026-11-17', '2026-12-02', '2026-12-17'])
    expect(await starts(custom.id)).toEqual(['2026-11-02', '2026-11-12', '2026-11-22', '2026-12-02'])
  })
})

describe('payment status follows the date', () => {
  it('reports each status on the right day', async () => {
    const { lease } = await standardTenancy(owner, { startDate: '2026-11-01', firstDueDate: '2026-11-05' })
    const statusOn = async (day: string) => {
      setToday(day)
      return (await due(lease.id, '2026-11-01')).status
    }
    expect(await statusOn('2026-11-04')).toBe('UPCOMING')
    expect(await statusOn('2026-11-05')).toBe('DUE_TODAY')
    expect(await statusOn('2026-11-06')).toBe('PENDING')
    expect(await statusOn('2026-11-08')).toBe('PENDING') // last day of the 3-day grace
    expect(await statusOn('2026-11-09')).toBe('OVERDUE')
  })

  it('rent becomes due at midnight in India, not midnight UTC', async () => {
    const { lease } = await standardTenancy(owner, { startDate: '2026-11-01', firstDueDate: '2026-11-05', graceDays: 0 })
    // 18:29:59 UTC on the 5th is 23:59:59 IST on the 5th.
    setNow('2026-11-05T18:29:59Z')
    expect((await due(lease.id, '2026-11-01')).status).toBe('DUE_TODAY')
    // One second later it is the 6th in India — while still the 5th in UTC.
    setNow('2026-11-05T18:30:00Z')
    expect((await due(lease.id, '2026-11-01')).status).toBe('OVERDUE')
  })

  it('the status filter in SQL agrees with the status engine for every status', async () => {
    const property = await mkProperty(owner)
    const tenant = await mkTenant(owner)
    // Three leases with different grace periods give a spread of situations.
    const leases = []
    for (const [n, graceDays] of [[1, 0], [2, 3], [3, 12]] as const) {
      const unit = await mkUnit(owner, property.id, { unitNumber: String(n) })
      leases.push(await mkLease(owner, tenant.id, unit.id, { graceDays, startDate: '2026-08-01', firstDueDate: '2026-08-05' }))
    }
    const [a, b, c] = leases as [any, any, any]

    // Paid on time, paid late, part-paid, waived, cancelled, plus the untouched ones.
    const first = async (leaseId: string, start: string) => (await obligationsOf(owner, leaseId)).find((o) => o.periodStart === start)!
    const settle = async (leaseId: string, start: string, paymentDate: string, amount = '10000') => {
      const o = await first(leaseId, start)
      const res = await pay(owner, { leaseId, amount, paymentDate, allocations: [{ obligationId: o.id, amount }] })
      expect(res.status).toBe(201)
    }
    await settle(a.id, '2026-08-01', '2026-08-05') // on time
    await settle(a.id, '2026-09-01', '2026-09-20') // late
    await settle(b.id, '2026-08-01', '2026-08-08') // on time, last day of grace
    await settle(b.id, '2026-09-01', '2026-09-09') // late by a day
    await settle(b.id, '2026-10-01', '2026-10-06', '4000') // part-paid, overdue
    await settle(c.id, '2026-11-01', '2026-11-10', '2500') // part-paid, within grace
    await api().post(url(`/obligations/${(await first(a.id, '2026-10-01')).id}/waive`)).set(as(owner)).send({ reason: 'Goodwill gesture' })
    await api().post(url(`/obligations/${(await first(c.id, '2026-08-01')).id}/cancel`)).set(as(owner)).send({ reason: 'Raised in error' })

    for (const day of ['2026-11-05', '2026-11-15', '2026-12-05']) {
      setToday(day)
      const everything = (await api().get(url('/obligations?pageSize=100')).set(as(owner))).body.data as any[]
      expect(everything.length).toBeGreaterThanOrEqual(15)

      let seen = 0
      for (const status of OBLIGATION_STATUSES) {
        const filtered = (await api().get(url(`/obligations?pageSize=100&status=${status}`)).set(as(owner))).body.data as any[]
        const expected = everything.filter((o) => o.status === status)
        expect(filtered.map((o) => o.id).sort(), `${status} on ${day}`).toEqual(expected.map((o) => o.id).sort())
        expect(filtered.every((o) => o.status === status)).toBe(true)
        seen += filtered.length
      }
      expect(seen).toBe(everything.length) // every obligation has exactly one status

      const overdueView = (await api().get(url('/obligations?pageSize=100&view=OVERDUE')).set(as(owner))).body.data as any[]
      expect(overdueView.map((o) => o.id).sort()).toEqual(everything.filter((o) => o.isOverdue).map((o) => o.id).sort())
      const openView = (await api().get(url('/obligations?pageSize=100&view=OPEN')).set(as(owner))).body.data as any[]
      expect(openView.map((o) => o.id).sort()).toEqual(
        everything.filter((o) => toMinor(o.outstandingAmount) > 0).map((o) => o.id).sort(),
      )
    }
  })
})

describe('recording a payment', () => {
  it("the brief's example: three part-payments settle one month's rent", async () => {
    const { lease } = await standardTenancy(owner, { startDate: '2026-11-01', firstDueDate: '2026-11-05', graceDays: 0 })
    const nov = await due(lease.id, '2026-11-01')
    const part = (amount: string, paymentDate: string) =>
      pay(owner, { leaseId: lease.id, amount, paymentDate, allocations: [{ obligationId: nov.id, amount }] })

    setToday('2026-11-05')
    expect((await part('5000', '2026-11-05')).status).toBe(201)
    expect(await due(lease.id, '2026-11-01')).toMatchObject({ status: 'PARTIALLY_PAID', paidAmount: '5000.00', outstandingAmount: '5000.00', settledOn: null })

    setToday('2026-11-10')
    await part('3000', '2026-11-10')
    expect(await due(lease.id, '2026-11-01')).toMatchObject({ status: 'PARTIALLY_PAID', paidAmount: '8000.00', outstandingAmount: '2000.00', isOverdue: true })

    setToday('2026-11-15')
    await part('2000', '2026-11-15')
    const final = (await api().get(url(`/obligations/${nov.id}`)).set(as(owner))).body
    expect(final).toMatchObject({
      expectedAmount: '10000.00',
      paidAmount: '10000.00',
      outstandingAmount: '0.00',
      settledOn: '2026-11-15',
      status: 'PAID_LATE', // due on the 5th, completed on the 15th
      lateDays: 10,
    })
    // Payment history: three separate transactions.
    expect(final.payments.map((p: any) => [p.amount, p.paymentDate])).toEqual([
      ['5000.00', '2026-11-05'],
      ['3000.00', '2026-11-10'],
      ['2000.00', '2026-11-15'],
    ])
    expect(await prisma.payment.count()).toBe(3)
    expect(await prisma.paymentAllocation.count()).toBe(3)
  })

  it("the brief's grace example: due 5 Nov, 3 days grace, paid 12 Nov → Paid Late, 4 days beyond grace", async () => {
    const { lease } = await standardTenancy(owner, { startDate: '2026-11-01', firstDueDate: '2026-11-05', graceDays: 3 })
    const nov = await due(lease.id, '2026-11-01')
    await pay(owner, { leaseId: lease.id, amount: '10000', paymentDate: '2026-11-12', allocations: [{ obligationId: nov.id, amount: '10000' }] })

    for (const day of ['2026-11-15', '2027-06-01']) {
      setToday(day)
      expect(await due(lease.id, '2026-11-01')).toMatchObject({
        status: 'PAID_LATE',
        graceEndDate: '2026-11-08',
        lateDays: 7,
        lateDaysBeyondGrace: 4,
        outstandingAmount: '0.00',
      })
    }
  })

  it('a payment inside the grace period is on time', async () => {
    const { lease } = await standardTenancy(owner, { startDate: '2026-11-01', firstDueDate: '2026-11-05', graceDays: 3 })
    const nov = await due(lease.id, '2026-11-01')
    await pay(owner, { leaseId: lease.id, amount: '10000', paymentDate: '2026-11-08', allocations: [{ obligationId: nov.id, amount: '10000' }] })
    expect(await due(lease.id, '2026-11-01')).toMatchObject({ status: 'PAID_ON_TIME', lateDays: 3, lateDaysBeyondGrace: 0 })
  })

  it('records every field and who entered it', async () => {
    const { lease, tenant, unit, property } = await standardTenancy(owner)
    const sep = await due(lease.id, '2026-09-01')
    const res = await pay(admin, {
      leaseId: lease.id,
      amount: '10000',
      paymentDate: '2026-11-14',
      method: 'BANK_TRANSFER',
      reference: 'NEFT-8841',
      notes: 'Paid by brother',
      allocations: [{ obligationId: sep.id, amount: '10000' }],
    })
    expect(res.status).toBe(201)
    expect(res.body.idempotentReplay).toBe(false)
    expect(res.body.payment).toMatchObject({
      receiptNo: 'RCPT-000001',
      tenant: { id: tenant.id },
      unit: { id: unit.id },
      property: { id: property.id },
      amount: '10000.00',
      allocatedAmount: '10000.00',
      unallocatedAmount: '0.00',
      paymentDate: '2026-11-14',
      method: 'BANK_TRANSFER',
      reference: 'NEFT-8841',
      notes: 'Paid by brother',
      status: 'POSTED',
      createdBy: { id: t.admin.id, name: 'Adam Admin' },
    })
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'payment.recorded' } })
    expect(entry).toMatchObject({ actorId: t.admin.id, entityId: res.body.payment.id })
  })

  it.each(['CASH', 'UPI', 'BANK_TRANSFER', 'OTHER'])('accepts payment method %s', async (method) => {
    const { lease } = await standardTenancy(owner)
    const res = await pay(owner, { leaseId: lease.id, amount: '100', paymentDate: '2026-11-15', method })
    expect(res.status).toBe(201)
    expect(res.body.payment.method).toBe(method)
  })

  it('with no obligation chosen, clears the oldest dues first', async () => {
    const { lease } = await standardTenancy(owner)
    const res = await pay(owner, { leaseId: lease.id, amount: '25000', paymentDate: '2026-11-15' })
    expect(res.body.payment.allocations.map((a: any) => [a.periodStart, a.amount])).toEqual([
      ['2026-09-01', '10000.00'],
      ['2026-10-01', '10000.00'],
      ['2026-11-01', '5000.00'],
    ])
    const dues = await obligationsOf(owner, lease.id)
    expect(dues.map((o) => [o.periodStart, o.status, o.outstandingAmount])).toEqual([
      ['2026-09-01', 'PAID_LATE', '0.00'],
      ['2026-10-01', 'PAID_LATE', '0.00'],
      ['2026-11-01', 'PARTIALLY_PAID', '5000.00'],
      ['2026-12-01', 'UPCOMING', '10000.00'],
      ['2027-01-01', 'UPCOMING', '10000.00'],
    ])
  })

  it('paying more than is due keeps the extra as advance credit', async () => {
    const { lease } = await standardTenancy(owner)
    const res = await pay(owner, { leaseId: lease.id, amount: '35000', paymentDate: '2026-11-15' })
    // Sep, Oct and Nov are due; December is not, so it is not touched.
    expect(res.body.payment).toMatchObject({ amount: '35000.00', allocatedAmount: '30000.00', unallocatedAmount: '5000.00' })
    expect((await due(lease.id, '2026-12-01')).paidAmount).toBe('0.00')

    const detail = (await api().get(url(`/leases/${lease.id}`)).set(as(owner))).body
    expect(detail.balances).toMatchObject({ outstanding: '0.00', overdue: '0.00', unallocatedCredit: '5000.00' })
  })

  it('advance credit can be applied to a later rent', async () => {
    const { lease } = await standardTenancy(owner)
    const payment = (await pay(owner, { leaseId: lease.id, amount: '35000', paymentDate: '2026-11-15' })).body.payment
    const dec = await due(lease.id, '2026-12-01')

    const tooMuch = await api().post(url(`/payments/${payment.id}/allocate`)).set(as(owner)).send({ allocations: [{ obligationId: dec.id, amount: '5000.01' }] })
    expect(tooMuch.status).toBe(400)
    expect(tooMuch.body.error.code).toBe('ALLOCATIONS_EXCEED_PAYMENT')

    const res = await api().post(url(`/payments/${payment.id}/allocate`)).set(as(owner)).send({ allocations: [{ obligationId: dec.id, amount: '5000' }] })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ allocatedAmount: '35000.00', unallocatedAmount: '0.00' })
    expect(await due(lease.id, '2026-12-01')).toMatchObject({ paidAmount: '5000.00', outstandingAmount: '5000.00', status: 'PARTIALLY_PAID' })

    const again = await api().post(url(`/payments/${payment.id}/allocate`)).set(as(owner)).send({ allocations: [{ obligationId: dec.id, amount: '1' }] })
    expect(again.status).toBe(409)
  })

  it('can hold a whole payment as advance, or spread it across upcoming rent too', async () => {
    const { lease } = await standardTenancy(owner, { startDate: '2026-11-01', firstDueDate: '2026-11-05' })
    const held = await pay(owner, { leaseId: lease.id, amount: '7000', paymentDate: '2026-11-15', autoAllocate: 'NONE' })
    expect(held.body.payment).toMatchObject({ allocatedAmount: '0.00', unallocatedAmount: '7000.00' })

    const spread = await pay(owner, { leaseId: lease.id, amount: '25000', paymentDate: '2026-11-14', autoAllocate: 'ALL_OPEN' })
    expect(spread.body.payment.allocations.map((a: any) => [a.periodStart, a.amount])).toEqual([
      ['2026-11-01', '10000.00'],
      ['2026-12-01', '10000.00'],
      ['2027-01-01', '5000.00'],
    ])
  })

  it('never allocates more to an obligation than it has outstanding', async () => {
    const { lease } = await standardTenancy(owner)
    const sep = await due(lease.id, '2026-09-01')
    const res = await pay(owner, { leaseId: lease.id, amount: '12000', paymentDate: '2026-11-15', allocations: [{ obligationId: sep.id, amount: '12000' }] })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('ALLOCATION_EXCEEDS_OUTSTANDING')
    expect(await prisma.payment.count()).toBe(0)
    expect(await prisma.paymentAllocation.count()).toBe(0)
  })

  it('rejects allocations that add up to more than the payment', async () => {
    const { lease } = await standardTenancy(owner)
    const [sep, oct] = await obligationsOf(owner, lease.id)
    const res = await pay(owner, {
      leaseId: lease.id, amount: '15000', paymentDate: '2026-11-15',
      allocations: [{ obligationId: sep.id, amount: '10000' }, { obligationId: oct.id, amount: '10000' }],
    })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('ALLOCATIONS_EXCEED_PAYMENT')
  })

  it("cannot be applied to another lease's rent", async () => {
    const { lease, property } = await standardTenancy(owner)
    const unit2 = await mkUnit(owner, property.id, { unitNumber: '102' })
    const tenant2 = await mkTenant(owner, { fullName: 'Other Tenant', phone: '9000000041' })
    const lease2 = await mkLease(owner, tenant2.id, unit2.id)
    const theirs = await due(lease2.id, '2026-09-01')

    const res = await pay(owner, { leaseId: lease.id, amount: '10000', paymentDate: '2026-11-15', allocations: [{ obligationId: theirs.id, amount: '10000' }] })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('OBLIGATION_NOT_OPEN')
  })

  it('rejects a zero, negative, malformed or future-dated payment', async () => {
    const { lease } = await standardTenancy(owner)
    for (const body of [
      { amount: '0', paymentDate: '2026-11-15' },
      { amount: '-500', paymentDate: '2026-11-15' },
      { amount: '100.999', paymentDate: '2026-11-15' },
      { amount: '100', paymentDate: '2026-02-30' },
      { amount: '100', paymentDate: '2026-11-15', method: 'CHEQUE' },
    ]) {
      expect((await pay(owner, { leaseId: lease.id, ...body })).status).toBe(400)
    }
    const future = await pay(owner, { leaseId: lease.id, amount: '100', paymentDate: '2026-11-16' })
    expect(future.status).toBe(400)
    expect(future.body.error.code).toBe('PAYMENT_IN_FUTURE')
    expect(await prisma.payment.count()).toBe(0)
  })
})

describe('preventing duplicate payments', () => {
  it('requires an idempotency key', async () => {
    const { lease } = await standardTenancy(owner)
    const res = await api().post(url('/payments')).set(as(owner)).send({ leaseId: lease.id, amount: '100', paymentDate: '2026-11-15', method: 'CASH' })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED')
  })

  it('a retried request returns the original payment instead of creating another', async () => {
    const { lease } = await standardTenancy(owner)
    const key = randomUUID()
    const body = { leaseId: lease.id, amount: '10000', paymentDate: '2026-11-15' }

    const first = await pay(owner, body, key)
    const retry = await pay(owner, body, key)
    expect(first.status).toBe(201)
    expect(retry.status).toBe(200)
    expect(retry.body.idempotentReplay).toBe(true)
    expect(retry.body.payment.id).toBe(first.body.payment.id)

    expect(await prisma.payment.count()).toBe(1)
    expect((await due(lease.id, '2026-09-01')).paidAmount).toBe('10000.00')
    expect((await due(lease.id, '2026-10-01')).paidAmount).toBe('0.00')
  })

  it('a double-tap (two identical requests at once) creates exactly one payment', async () => {
    const { lease } = await standardTenancy(owner)
    const key = randomUUID()
    const body = { leaseId: lease.id, amount: '10000', paymentDate: '2026-11-15' }
    const results = await Promise.all([pay(owner, body, key), pay(owner, body, key), pay(owner, body, key)])

    expect(results.every((r) => r.status === 200 || r.status === 201)).toBe(true)
    expect(new Set(results.map((r) => r.body.payment.id)).size).toBe(1)
    expect(await prisma.payment.count()).toBe(1)
    expect(await prisma.paymentAllocation.count()).toBe(1)
  })

  it('warns about a look-alike payment entered separately, and proceeds once confirmed', async () => {
    const { lease } = await standardTenancy(owner)
    const body = { leaseId: lease.id, amount: '10000', paymentDate: '2026-11-15', method: 'CASH' }
    const first = await pay(owner, body)

    const second = await pay(owner, body) // a different key: a separate entry of the same thing
    expect(second.status).toBe(409)
    expect(second.body.error.code).toBe('POSSIBLE_DUPLICATE')
    expect(second.body.error.details.existing.id).toBe(first.body.payment.id)
    expect(await prisma.payment.count()).toBe(1)

    const confirmed = await pay(owner, { ...body, confirmDuplicate: true })
    expect(confirmed.status).toBe(201)
    expect(await prisma.payment.count()).toBe(2)
  })

  it('two simultaneous payments cannot together over-pay one obligation', async () => {
    const { lease } = await standardTenancy(owner)
    const sep = await due(lease.id, '2026-09-01')
    const attempt = (amount: string) =>
      pay(owner, { leaseId: lease.id, amount, paymentDate: '2026-11-15', allocations: [{ obligationId: sep.id, amount }] })

    const results = await Promise.all([attempt('6000'), attempt('6500'), attempt('7000')])
    const succeeded = results.filter((r) => r.status === 201)
    expect(succeeded).toHaveLength(1)
    expect(results.filter((r) => r.status === 400).every((r) => r.body.error.code === 'ALLOCATION_EXCEEDS_OUTSTANDING')).toBe(true)

    const after = await prisma.rentObligation.findUniqueOrThrow({ where: { id: sep.id } })
    expect(after.paidAmount.lte(after.expectedAmount)).toBe(true)
    expect(await prisma.payment.count()).toBe(1)
  })
})

describe('reversals and corrections', () => {
  it('a reversal restores the balance and keeps the payment on record', async () => {
    const { lease } = await standardTenancy(owner)
    const sep = await due(lease.id, '2026-09-01')
    const payment = (await pay(owner, { leaseId: lease.id, amount: '10000', paymentDate: '2026-11-10', allocations: [{ obligationId: sep.id, amount: '10000' }] })).body.payment
    expect((await due(lease.id, '2026-09-01')).status).toBe('PAID_LATE')

    const res = await api().post(url(`/payments/${payment.id}/reverse`)).set(as(admin)).send({ reason: 'Cheque bounced' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      status: 'REVERSED',
      reversalReason: 'Cheque bounced',
      reversedBy: { id: t.admin.id },
      amount: '10000.00',
      allocatedAmount: '0.00',
      unallocatedAmount: '0.00',
    })
    expect(res.body.allocations[0].reversed).toBe(true)

    expect(await due(lease.id, '2026-09-01')).toMatchObject({ status: 'OVERDUE', paidAmount: '0.00', outstandingAmount: '10000.00', settledOn: null })
    // The transaction is still there, visible and marked.
    expect(await prisma.payment.count()).toBe(1)
    expect(await prisma.paymentAllocation.count()).toBe(1)
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'payment.reversed' } })
    expect(entry).toMatchObject({ actorId: t.admin.id, entityId: payment.id })
    expect((entry.after as { reason: string }).reason).toBe('Cheque bounced')
  })

  it('reversing one of several payments leaves the others applied', async () => {
    const { lease } = await standardTenancy(owner, { startDate: '2026-11-01', firstDueDate: '2026-11-05', graceDays: 0 })
    const nov = await due(lease.id, '2026-11-01')
    const part = async (amount: string, paymentDate: string) =>
      (await pay(owner, { leaseId: lease.id, amount, paymentDate, allocations: [{ obligationId: nov.id, amount }] })).body.payment
    await part('5000', '2026-11-05')
    const second = await part('3000', '2026-11-10')
    await part('2000', '2026-11-15')
    expect((await due(lease.id, '2026-11-01')).status).toBe('PAID_LATE')

    await api().post(url(`/payments/${second.id}/reverse`)).set(as(owner)).send({ reason: 'Entered against the wrong tenant' })
    expect(await due(lease.id, '2026-11-01')).toMatchObject({ status: 'PARTIALLY_PAID', paidAmount: '7000.00', outstandingAmount: '3000.00', settledOn: null })
  })

  it('needs a reason, cannot be done twice, and is not open to staff', async () => {
    const { lease, property } = await standardTenancy(owner)
    await api().put(url(`/users/${t.staff.id}/property-access`)).set(as(owner)).send({ propertyIds: [property.id] })
    const payment = (await pay(staff, { leaseId: lease.id, amount: '10000', paymentDate: '2026-11-10' })).body.payment

    expect((await api().post(url(`/payments/${payment.id}/reverse`)).set(as(staff)).send({ reason: 'Oops, wrong' })).status).toBe(403)
    expect((await api().post(url(`/payments/${payment.id}/reverse`)).set(as(owner)).send({})).status).toBe(400)
    expect((await api().post(url(`/payments/${payment.id}/reverse`)).set(as(owner)).send({ reason: 'Entered twice' })).status).toBe(200)
    const again = await api().post(url(`/payments/${payment.id}/reverse`)).set(as(owner)).send({ reason: 'Entered twice' })
    expect(again.status).toBe(409)
    expect(again.body.error.code).toBe('ALREADY_REVERSED')
  })

  it('a correction reverses the original and records a linked replacement', async () => {
    const { lease } = await standardTenancy(owner)
    const sep = await due(lease.id, '2026-09-01')
    const wrong = (await pay(owner, { leaseId: lease.id, amount: '10000', paymentDate: '2026-11-10', method: 'CASH', allocations: [{ obligationId: sep.id, amount: '10000' }] })).body.payment

    const res = await api()
      .post(url(`/payments/${wrong.id}/correct`))
      .set(as(owner))
      .set('Idempotency-Key', randomUUID())
      .send({ amount: '8000', method: 'UPI', reason: 'Amount was mistyped' })
    expect(res.status).toBe(201)
    const replacement = res.body.payment
    expect(replacement).toMatchObject({ amount: '8000.00', method: 'UPI', paymentDate: '2026-11-10', status: 'POSTED', correctsPaymentId: wrong.id, allocatedAmount: '8000.00' })

    const original = (await api().get(url(`/payments/${wrong.id}`)).set(as(owner))).body
    expect(original).toMatchObject({ status: 'REVERSED', amount: '10000.00', correctedByPaymentId: replacement.id })
    expect(original.reversalReason).toContain('Amount was mistyped')

    expect(await due(lease.id, '2026-09-01')).toMatchObject({ paidAmount: '8000.00', outstandingAmount: '2000.00', status: 'PARTIALLY_PAID' })
    expect(await prisma.payment.count()).toBe(2) // nothing was edited or deleted
    expect(await prisma.auditLog.count({ where: { action: 'payment.corrected' } })).toBe(1)
  })

  it('there is no way to edit or delete a payment through the API', async () => {
    const { lease } = await standardTenancy(owner)
    const payment = (await pay(owner, { leaseId: lease.id, amount: '10000', paymentDate: '2026-11-10' })).body.payment
    expect((await api().patch(url(`/payments/${payment.id}`)).set(as(owner)).send({ amount: '1' })).status).toBe(404)
    expect((await api().put(url(`/payments/${payment.id}`)).set(as(owner)).send({ amount: '1' })).status).toBe(404)
    expect((await api().delete(url(`/payments/${payment.id}`)).set(as(owner))).status).toBe(404)
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).amount.toFixed(2)).toBe('10000.00')
  })
})

describe('waiving and cancelling rent', () => {
  it('a waiver forgives what is left and keeps what was paid', async () => {
    const { lease } = await standardTenancy(owner)
    const sep = await due(lease.id, '2026-09-01')
    await pay(owner, { leaseId: lease.id, amount: '6000', paymentDate: '2026-11-10', allocations: [{ obligationId: sep.id, amount: '6000' }] })

    const res = await api().post(url(`/obligations/${sep.id}/waive`)).set(as(admin)).send({ reason: 'Water damage that month' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ status: 'WAIVED', override: 'WAIVED', overrideReason: 'Water damage that month', paidAmount: '6000.00', outstandingAmount: '0.00', isOverdue: false })
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'obligation.waived' } })
    expect((entry.after as { amountForgiven: string }).amountForgiven).toBe('4000.00')
  })

  it('cancelling is only possible while nothing has been paid', async () => {
    const { lease } = await standardTenancy(owner)
    const [sep, oct] = await obligationsOf(owner, lease.id)
    await pay(owner, { leaseId: lease.id, amount: '100', paymentDate: '2026-11-10', allocations: [{ obligationId: sep.id, amount: '100' }] })

    const blocked = await api().post(url(`/obligations/${sep.id}/cancel`)).set(as(owner)).send({ reason: 'Raised in error' })
    expect(blocked.status).toBe(409)
    expect(blocked.body.error.code).toBe('HAS_PAYMENTS')

    const ok = await api().post(url(`/obligations/${oct.id}/cancel`)).set(as(owner)).send({ reason: 'Raised in error' })
    expect(ok.body).toMatchObject({ status: 'CANCELLED', outstandingAmount: '0.00' })
    expect(await prisma.rentObligation.count()).toBe(5) // kept, not deleted
  })

  it('a waived or cancelled obligation cannot take payments, and can be restored', async () => {
    const { lease } = await standardTenancy(owner)
    const sep = await due(lease.id, '2026-09-01')
    await api().post(url(`/obligations/${sep.id}/waive`)).set(as(owner)).send({ reason: 'Goodwill gesture' })

    const res = await pay(owner, { leaseId: lease.id, amount: '10000', paymentDate: '2026-11-10', allocations: [{ obligationId: sep.id, amount: '10000' }] })
    expect(res.status).toBe(400)

    const restored = await api().post(url(`/obligations/${sep.id}/restore`)).set(as(owner)).send({ reason: 'Waived by mistake' })
    expect(restored.body).toMatchObject({ status: 'OVERDUE', override: null, outstandingAmount: '10000.00' })
  })

  it('needs a reason and is not open to staff', async () => {
    const { lease, property } = await standardTenancy(owner)
    await api().put(url(`/users/${t.staff.id}/property-access`)).set(as(owner)).send({ propertyIds: [property.id] })
    const sep = await due(lease.id, '2026-09-01')
    expect((await api().post(url(`/obligations/${sep.id}/waive`)).set(as(owner)).send({})).status).toBe(400)
    expect((await api().post(url(`/obligations/${sep.id}/waive`)).set(as(staff)).send({ reason: 'Being nice' })).status).toBe(403)
  })
})

describe('staff are limited to their assigned properties', () => {
  it('can record payments and see dues only there', async () => {
    const mine = await mkProperty(owner, { name: 'Mine' })
    const theirs = await mkProperty(owner, { name: 'Theirs' })
    const myUnit = await mkUnit(owner, mine.id)
    const theirUnit = await mkUnit(owner, theirs.id)
    const myTenant = await mkTenant(owner, { fullName: 'My Tenant', phone: '9000000051' })
    const theirTenant = await mkTenant(owner, { fullName: 'Their Tenant', phone: '9000000052' })
    const myLease = await mkLease(owner, myTenant.id, myUnit.id)
    const theirLease = await mkLease(owner, theirTenant.id, theirUnit.id)
    const theirPayment = (await pay(owner, { leaseId: theirLease.id, amount: '500', paymentDate: '2026-11-10' })).body.payment
    await api().put(url(`/users/${t.staff.id}/property-access`)).set(as(owner)).send({ propertyIds: [mine.id] })

    expect((await pay(staff, { leaseId: myLease.id, amount: '10000', paymentDate: '2026-11-15' })).status).toBe(201)
    expect((await pay(staff, { leaseId: theirLease.id, amount: '10000', paymentDate: '2026-11-15' })).status).toBe(404)

    const dues = (await api().get(url('/obligations?pageSize=100')).set(as(staff))).body.data
    expect(dues.length).toBe(5)
    expect(dues.every((o: any) => o.property.id === mine.id)).toBe(true)

    const payments = (await api().get(url('/payments')).set(as(staff))).body.data
    expect(payments.every((p: any) => p.property.id === mine.id)).toBe(true)
    expect((await api().get(url(`/payments/${theirPayment.id}`)).set(as(staff))).status).toBe(404)
    expect((await api().get(url(`/leases/${theirLease.id}`)).set(as(staff))).status).toBe(404)
    expect((await api().get(url(`/tenants/${theirTenant.id}/ledger`)).set(as(staff))).status).toBe(404)
    expect((await api().get(url(`/tenants/${myTenant.id}/ledger`)).set(as(staff))).status).toBe(200)
  })
})

describe('tenant ledger', () => {
  it('lists rent, payments, reversals and waivers in date order with a running balance', async () => {
    const { lease, tenant } = await standardTenancy(owner)
    const [sep, oct, nov] = await obligationsOf(owner, lease.id)
    await pay(owner, { leaseId: lease.id, amount: '10000', paymentDate: '2026-09-04', method: 'CASH', allocations: [{ obligationId: sep.id, amount: '10000' }] })
    const bounced = (await pay(owner, { leaseId: lease.id, amount: '10000', paymentDate: '2026-10-06', method: 'BANK_TRANSFER', reference: 'CHQ-77', allocations: [{ obligationId: oct.id, amount: '10000' }] })).body.payment
    await api().post(url(`/payments/${bounced.id}/reverse`)).set(as(owner)).send({ reason: 'Cheque bounced' })
    await pay(owner, { leaseId: lease.id, amount: '4000', paymentDate: '2026-11-12', allocations: [{ obligationId: nov.id, amount: '4000' }] })
    await api().post(url(`/obligations/${oct.id}/waive`)).set(as(owner)).send({ reason: 'Agreed with tenant' })

    const ledger = await ledgerOf(tenant.id)
    expect(ledger.tenant).toMatchObject({ id: tenant.id, fullName: 'Ravi Kumar' })
    expect(ledger.entries.map((e: any) => [e.date, e.type, e.debit, e.credit, e.balance])).toEqual([
      ['2026-09-04', 'PAYMENT', null, '10000.00', '-10000.00'], // paid a day early: in credit
      ['2026-09-05', 'RENT', '10000.00', null, '0.00'],
      ['2026-10-05', 'RENT', '10000.00', null, '10000.00'],
      ['2026-10-06', 'PAYMENT', null, '10000.00', '0.00'],
      ['2026-11-05', 'RENT', '10000.00', null, '10000.00'],
      ['2026-11-12', 'PAYMENT', null, '4000.00', '6000.00'],
      ['2026-11-15', 'PAYMENT_REVERSAL', '10000.00', null, '16000.00'],
      ['2026-11-15', 'WAIVER', null, '10000.00', '6000.00'],
    ])
    expect(ledger.entries[3].description).toContain('RCPT-000002')
    expect(ledger.entries[3].description).toContain('CHQ-77')
    expect(ledger.entries[6].description).toContain('Cheque bounced')
    expect(ledger.entries[0].date <= ledger.entries.at(-1).date).toBe(true)

    expect(ledger.closingBalance).toBe('6000.00')
    expect(ledger.openingBalance).toBe('0.00')
    expect(ledger.totals).toMatchObject({ outstanding: '6000.00', overdue: '6000.00', unallocatedCredit: '0.00', paid: '14000.00', charged: '30000.00' })
    // Rent not yet due (December, January) is not in the ledger.
    expect(ledger.entries.some((e: any) => e.date > '2026-11-15')).toBe(false)
  })

  it('the closing balance always reconciles with obligations and payments', async () => {
    const { lease, tenant } = await standardTenancy(owner)
    const check = async () => {
      const ledger = await ledgerOf(tenant.id)
      const dues = await obligationsOf(owner, lease.id)
      const dueOutstanding = dues.filter((o) => o.dueDate <= '2026-11-15').reduce((s, o) => s + toMinor(o.outstandingAmount), 0)
      const prepaid = dues.filter((o) => o.dueDate > '2026-11-15').reduce((s, o) => s + toMinor(o.paidAmount), 0)
      const credit = toMinor(ledger.totals.unallocatedCredit)
      // What is owed = unpaid rent that is due − money held in advance.
      expect(ledger.closingBalance).toBe(fromMinor(dueOutstanding - prepaid - credit))
      expect(ledger.totals.outstanding).toBe(fromMinor(dueOutstanding))
      // And the running balance of the last line is the closing balance.
      if (ledger.entries.length) expect(ledger.entries.at(-1).balance).toBe(ledger.closingBalance)
      return ledger
    }

    expect((await check()).closingBalance).toBe('30000.00') // Sep, Oct, Nov unpaid

    await pay(owner, { leaseId: lease.id, amount: '12500.50', paymentDate: '2026-10-20' })
    expect((await check()).closingBalance).toBe('17499.50')

    const big = (await pay(owner, { leaseId: lease.id, amount: '30000', paymentDate: '2026-11-15' })).body.payment
    expect((await check()).closingBalance).toBe('-12500.50') // now in credit

    const dec = await due(lease.id, '2026-12-01')
    await api().post(url(`/payments/${big.id}/allocate`)).set(as(owner)).send({ allocations: [{ obligationId: dec.id, amount: '10000' }] })
    expect((await check()).closingBalance).toBe('-12500.50') // applying credit moves nothing in or out

    await api().post(url(`/payments/${big.id}/reverse`)).set(as(owner)).send({ reason: 'Entered twice' })
    expect((await check()).closingBalance).toBe('17499.50')
  })

  it('carries an opening balance into a date range', async () => {
    const { lease, tenant } = await standardTenancy(owner)
    await pay(owner, { leaseId: lease.id, amount: '4000', paymentDate: '2026-09-20' })

    const ledger = await ledgerOf(tenant.id, '?from=2026-10-01&to=2026-10-31')
    expect(ledger.openingBalance).toBe('6000.00') // September: 10,000 charged, 4,000 paid
    expect(ledger.entries.map((e: any) => [e.date, e.type, e.balance])).toEqual([['2026-10-05', 'RENT', '16000.00']])
    expect(ledger.closingBalance).toBe('16000.00')
    expect(ledger.totals).toMatchObject({ charged: '10000.00', paid: '0.00' })
  })

  it('includes manual adjustments, and drops voided ones', async () => {
    const { tenant } = await standardTenancy(owner, { startDate: '2026-11-01', firstDueDate: '2026-11-05' })
    const adjust = (body: object) => api().post(url(`/tenants/${tenant.id}/adjustments`)).set(as(owner)).send(body)

    const opening = await adjust({ type: 'OPENING_BALANCE', amount: '3500', adjustmentDate: '2026-11-01', reason: 'Arrears carried over from the old register' })
    expect(opening.status).toBe(201)
    const charge = await adjust({ type: 'CHARGE', amount: '800', adjustmentDate: '2026-11-08', reason: 'Broken window pane' })
    await adjust({ type: 'CREDIT', amount: '300', adjustmentDate: '2026-11-09', reason: 'Tenant paid the plumber directly' })

    let ledger = await ledgerOf(tenant.id)
    expect(ledger.entries.map((e: any) => [e.date, e.type, e.balance])).toEqual([
      ['2026-11-01', 'OPENING_BALANCE', '3500.00'],
      ['2026-11-05', 'RENT', '13500.00'],
      ['2026-11-08', 'CHARGE', '14300.00'],
      ['2026-11-09', 'CREDIT', '14000.00'],
    ])

    const voided = await api().post(url(`/adjustments/${charge.body.id}/void`)).set(as(owner)).send({ reason: 'Charged to the wrong tenant' })
    expect(voided.body.status).toBe('VOIDED')
    ledger = await ledgerOf(tenant.id)
    expect(ledger.closingBalance).toBe('13200.00')
    expect(await prisma.ledgerAdjustment.count()).toBe(3) // the voided row is kept

    expect((await api().post(url(`/tenants/${tenant.id}/adjustments`)).set(as(staff)).send({ type: 'CREDIT', amount: '1', adjustmentDate: '2026-11-09', reason: 'Trying it on' })).status).toBe(403)
  })

  it("covers all of a tenant's units", async () => {
    const property = await mkProperty(owner)
    const tenant = await mkTenant(owner)
    const u1 = await mkUnit(owner, property.id, { unitNumber: '1' })
    const u2 = await mkUnit(owner, property.id, { unitNumber: '2' })
    const l1 = await mkLease(owner, tenant.id, u1.id, { startDate: '2026-11-01', firstDueDate: '2026-11-05', rentAmount: '10000' })
    await mkLease(owner, tenant.id, u2.id, { startDate: '2026-11-01', firstDueDate: '2026-11-10', rentAmount: '4000' })

    expect((await ledgerOf(tenant.id)).closingBalance).toBe('14000.00')
    expect((await ledgerOf(tenant.id, `?leaseId=${l1.id}`)).closingBalance).toBe('10000.00')
  })

  it('shows the security deposit separately, never in the rent balance', async () => {
    const { lease, tenant } = await standardTenancy(owner, { startDate: '2026-11-01', firstDueDate: '2026-11-05', depositAmount: '20000' })
    await api().post(url(`/leases/${lease.id}/deposit/transactions`)).set(as(owner)).send({ type: 'RECEIVED', amount: '20000', txnDate: '2026-11-01', method: 'UPI' })

    const ledger = await ledgerOf(tenant.id)
    expect(ledger.closingBalance).toBe('10000.00') // the deposit did not pay the rent
    expect(ledger.entries.map((e: any) => e.type)).toEqual(['RENT'])
    expect(ledger.deposits).toHaveLength(1)
    expect(ledger.deposits[0]).toMatchObject({ agreedAmount: '20000.00', received: '20000.00', balance: '20000.00' })
  })
})
