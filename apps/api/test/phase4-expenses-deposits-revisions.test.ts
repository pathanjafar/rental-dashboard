import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import {
  api,
  as,
  createStaffTrio,
  mkProperty,
  mkUnit,
  obligationsOf,
  pay,
  prisma,
  resetDb,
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

const amounts = async (leaseId: string) => (await obligationsOf(owner, leaseId)).map((o) => [o.periodStart, o.expectedAmount, o.status])
const leaseDetail = async (id: string) => (await api().get(url(`/leases/${id}`)).set(as(owner))).body

// ════════════════════════ Rent revisions ════════════════════════

describe('rent revisions', () => {
  const revise = (leaseId: string, body: object, session: Session = owner) =>
    api().post(url(`/leases/${leaseId}/revisions`)).set(as(session)).send(body)

  it('a preview shows what would change and saves nothing', async () => {
    const { lease } = await standardTenancy(owner)
    const res = await revise(lease.id, { effectiveDate: '2027-01-01', amount: '11000', dryRun: true })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ applied: false, previousAmount: '10000.00', newAmount: '11000.00', effectiveDate: '2027-01-01', locked: [], repriced: 0 })
    expect(res.body.repriceable.map((r: any) => [r.obligation.periodStart, r.obligation.expectedAmount, r.newExpectedAmount])).toEqual([
      ['2027-01-01', '10000.00', '11000.00'],
    ])
    expect(await prisma.rentRevision.count()).toBe(1)
    expect((await amounts(lease.id)).at(-1)).toEqual(['2027-01-01', '10000.00', 'UPCOMING'])
  })

  it("the brief's example: ₹10,000 → ₹11,000 from 1 January, earlier rent untouched", async () => {
    const { lease } = await standardTenancy(owner)
    const res = await revise(lease.id, { effectiveDate: '2027-01-01', amount: '11000', reason: 'Annual increase', applyToExisting: true }, admin)
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ applied: true, repriced: 1 })
    expect(res.body.revision).toMatchObject({ effectiveDate: '2027-01-01', amount: '11000.00', previousAmount: '10000.00', reason: 'Annual increase', createdBy: { id: t.admin.id } })

    expect(await amounts(lease.id)).toEqual([
      ['2026-09-01', '10000.00', 'OVERDUE'],
      ['2026-10-01', '10000.00', 'OVERDUE'],
      ['2026-11-01', '10000.00', 'OVERDUE'],
      ['2026-12-01', '10000.00', 'UPCOMING'],
      ['2027-01-01', '11000.00', 'UPCOMING'],
    ])

    // Revision history is kept, oldest first.
    const detail = await leaseDetail(lease.id)
    expect(detail.revisions.map((r: any) => [r.effectiveDate, r.amount, r.previousAmount])).toEqual([
      ['2026-09-01', '10000.00', null],
      ['2027-01-01', '11000.00', '10000.00'],
    ])
    expect(detail.currentRent).toBe('10000.00') // still November

    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'rent.revised' } })
    expect(entry.actorId).toBe(t.admin.id)
    expect(entry.before).toEqual({ rent: '10000.00' })
    expect(entry.after).toMatchObject({ rent: '11000.00', effectiveDate: '2027-01-01', reason: 'Annual increase' })
    expect((entry.after as any).repricedObligations).toHaveLength(1)

    setToday('2027-01-02')
    expect((await leaseDetail(lease.id)).currentRent).toBe('11000.00')
  })

  it('without "apply to existing", already-raised rent is left alone and only new periods use the new rent', async () => {
    const { lease } = await standardTenancy(owner)
    const res = await revise(lease.id, { effectiveDate: '2027-01-01', amount: '11000' })
    expect(res.body.repriced).toBe(0)
    expect((await amounts(lease.id)).at(-1)).toEqual(['2027-01-01', '10000.00', 'UPCOMING'])

    setToday('2026-12-20') // horizon now reaches February
    expect((await amounts(lease.id)).slice(-2)).toEqual([
      ['2027-01-01', '10000.00', 'UPCOMING'], // existed before the revision: untouched
      ['2027-02-01', '11000.00', 'UPCOMING'], // generated after: new rent
    ])
  })

  it('never changes a paid or part-paid obligation, or any recorded payment', async () => {
    const { lease } = await standardTenancy(owner)
    const dues = await obligationsOf(owner, lease.id)
    const dec = dues.find((o) => o.periodStart === '2026-12-01')!
    const jan = dues.find((o) => o.periodStart === '2027-01-01')!
    await pay(owner, { leaseId: lease.id, amount: '10000', paymentDate: '2026-11-15', allocations: [{ obligationId: dec.id, amount: '10000' }] })
    await pay(owner, { leaseId: lease.id, amount: '2500', paymentDate: '2026-11-14', allocations: [{ obligationId: jan.id, amount: '2500' }] })
    const paymentsBefore = await prisma.payment.findMany({ orderBy: { receiptNo: 'asc' } })
    const allocationsBefore = await prisma.paymentAllocation.findMany({ orderBy: { createdAt: 'asc' } })

    const res = await revise(lease.id, { effectiveDate: '2026-12-01', amount: '12000', applyToExisting: true })
    expect(res.body.repriced).toBe(0)
    expect(res.body.repriceable).toEqual([])
    expect(res.body.locked.map((o: any) => o.periodStart)).toEqual(['2026-12-01', '2027-01-01'])

    const after = await obligationsOf(owner, lease.id)
    expect(after.find((o) => o.id === dec.id)).toMatchObject({ expectedAmount: '10000.00', paidAmount: '10000.00', status: 'PAID_ON_TIME' })
    expect(after.find((o) => o.id === jan.id)).toMatchObject({ expectedAmount: '10000.00', paidAmount: '2500.00', status: 'PARTIALLY_PAID' })

    expect(await prisma.payment.findMany({ orderBy: { receiptNo: 'asc' } })).toEqual(paymentsBefore)
    expect(await prisma.paymentAllocation.findMany({ orderBy: { createdAt: 'asc' } })).toEqual(allocationsBefore)
  })

  it('a back-dated revision does not re-price rent that is already past due', async () => {
    const { lease } = await standardTenancy(owner)
    const res = await revise(lease.id, { effectiveDate: '2026-10-01', amount: '12000', applyToExisting: true })
    expect(res.body.locked.map((o: any) => o.periodStart)).toEqual(['2026-10-01', '2026-11-01'])
    expect(res.body.repriced).toBe(2)
    expect(await amounts(lease.id)).toEqual([
      ['2026-09-01', '10000.00', 'OVERDUE'],
      ['2026-10-01', '10000.00', 'OVERDUE'], // past due: history
      ['2026-11-01', '10000.00', 'OVERDUE'], // past due: history
      ['2026-12-01', '12000.00', 'UPCOMING'],
      ['2027-01-01', '12000.00', 'UPCOMING'],
    ])
  })

  it('supports several scheduled future increases', async () => {
    const { lease } = await standardTenancy(owner)
    expect((await revise(lease.id, { effectiveDate: '2027-01-01', amount: '11000', applyToExisting: true })).status).toBe(201)
    expect((await revise(lease.id, { effectiveDate: '2027-04-01', amount: '12000', applyToExisting: true })).status).toBe(201)

    setToday('2027-04-10')
    expect((await amounts(lease.id)).map(([start, amount]) => [start, amount])).toEqual([
      ['2026-09-01', '10000.00'],
      ['2026-10-01', '10000.00'],
      ['2026-11-01', '10000.00'],
      ['2026-12-01', '10000.00'],
      ['2027-01-01', '11000.00'],
      ['2027-02-01', '11000.00'],
      ['2027-03-01', '11000.00'],
      ['2027-04-01', '12000.00'],
      ['2027-05-01', '12000.00'],
      ['2027-06-01', '12000.00'],
    ])
    expect((await leaseDetail(lease.id)).currentRent).toBe('12000.00')
  })

  it('a revision starting mid-period is blended by days', async () => {
    const { lease } = await standardTenancy(owner)
    const res = await revise(lease.id, { effectiveDate: '2027-01-16', amount: '11000', applyToExisting: true })
    // January: 15 days at 10,000 + 16 days at 11,000, over 31 days.
    expect(res.body.repriceable[0].newExpectedAmount).toBe('10516.13')
    expect((await amounts(lease.id)).at(-1)).toEqual(['2027-01-01', '10516.13', 'UPCOMING'])
  })

  it('validates and restricts revisions', async () => {
    const { lease, property } = await standardTenancy(owner)
    await api().put(url(`/users/${t.staff.id}/property-access`)).set(as(owner)).send({ propertyIds: [property.id] })

    expect((await revise(lease.id, { effectiveDate: '2026-09-01', amount: '11000' })).body.error.code).toBe('EFFECTIVE_DATE_TOO_EARLY')
    expect((await revise(lease.id, { effectiveDate: '2026-08-01', amount: '11000' })).status).toBe(400)
    expect((await revise(lease.id, { effectiveDate: '2027-01-01', amount: '0' })).status).toBe(400)
    expect((await revise(lease.id, { effectiveDate: '2027-01-01', amount: '11000' }, staff)).status).toBe(403)

    await revise(lease.id, { effectiveDate: '2027-01-01', amount: '11000' })
    const dup = await revise(lease.id, { effectiveDate: '2027-01-01', amount: '11500' })
    expect(dup.status).toBe(409)
    expect(dup.body.error.code).toBe('REVISION_EXISTS')
  })

  it('a future revision that has not been billed can be withdrawn; others cannot', async () => {
    const { lease } = await standardTenancy(owner)
    const future = (await revise(lease.id, { effectiveDate: '2027-06-01', amount: '13000' })).body.revision
    const billed = (await revise(lease.id, { effectiveDate: '2027-01-01', amount: '11000' })).body.revision
    const opening = (await leaseDetail(lease.id)).revisions[0]
    const remove = (id: string) => api().delete(url(`/leases/${lease.id}/revisions/${id}`)).set(as(owner))

    expect((await remove(future.id)).status).toBe(204)
    expect((await remove(billed.id)).body.error.code).toBe('REVISION_BILLED')
    expect((await remove(opening.id)).body.error.code).toBe('OPENING_RENT')
    expect(await prisma.auditLog.count({ where: { action: 'rent.revision_withdrawn' } })).toBe(1)
  })
})

// ════════════════════════ Schedule changes ════════════════════════

describe('changing the billing schedule', () => {
  const change = (leaseId: string, body: object) => api().post(url(`/leases/${leaseId}/schedules`)).set(as(owner)).send(body)
  const toWeekly = { effectiveFrom: '2026-12-01', frequency: 'WEEKLY', firstDueDate: '2026-12-01' }

  it('a preview lists what would be replaced and what would be raised, and changes nothing', async () => {
    const { lease } = await standardTenancy(owner)
    const res = await change(lease.id, { ...toWeekly, dryRun: true })
    expect(res.status).toBe(200)
    expect(res.body.applied).toBe(false)
    expect(res.body.toCancel.map((o: any) => o.periodStart)).toEqual(['2026-12-01', '2027-01-01'])
    expect(res.body.planned.slice(0, 3).map((p: any) => [p.periodStart, p.periodEnd, p.dueDate])).toEqual([
      ['2026-12-01', '2026-12-07', '2026-12-01'],
      ['2026-12-08', '2026-12-14', '2026-12-08'],
      ['2026-12-15', '2026-12-21', '2026-12-15'],
    ])
    expect(await prisma.rentSchedule.count()).toBe(1)
    expect(await prisma.rentObligation.count({ where: { override: 'CANCELLED' } })).toBe(0)
  })

  it('does not silently alter existing obligations: past ones are untouched, replaced ones are kept as cancelled', async () => {
    const { lease } = await standardTenancy(owner)
    const before = await prisma.rentObligation.findMany({ orderBy: { periodStart: 'asc' } })

    const res = await change(lease.id, toWeekly)
    expect(res.status).toBe(200)
    expect(res.body.applied).toBe(true)

    const all = await prisma.rentObligation.findMany({ orderBy: [{ periodStart: 'asc' }, { createdAt: 'asc' }] })
    // The five monthly rows are all still there.
    for (const old of before) {
      const now = all.find((o) => o.id === old.id)!
      expect(now.periodStart).toEqual(old.periodStart)
      expect(now.periodEnd).toEqual(old.periodEnd)
      expect(now.dueDate).toEqual(old.dueDate)
      expect(now.expectedAmount.toFixed(2)).toBe(old.expectedAmount.toFixed(2))
    }
    expect(all.filter((o) => o.override === 'CANCELLED').map((o) => o.periodStart.toISOString().slice(0, 10))).toEqual(['2026-12-01', '2027-01-01'])
    expect(all.filter((o) => o.override === 'CANCELLED').every((o) => o.overrideReason?.includes('schedule changed'))).toBe(true)

    // Weekly obligations run from 1 Dec to the horizon (14 Jan), with no gap after November.
    const live = (await obligationsOf(owner, lease.id)).filter((o) => o.status !== 'CANCELLED')
    expect(live.map((o) => o.periodStart)).toEqual([
      '2026-09-01', '2026-10-01', '2026-11-01',
      '2026-12-01', '2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29', '2027-01-05', '2027-01-12',
    ])

    const detail = await leaseDetail(lease.id)
    expect(detail.schedules.map((s: any) => [s.frequency, s.effectiveFrom, s.effectiveTo])).toEqual([
      ['MONTHLY', '2026-09-01', '2026-11-30'],
      ['WEEKLY', '2026-12-01', null],
    ])
    expect(await prisma.auditLog.count({ where: { action: 'lease.schedule_changed' } })).toBe(1)
  })

  it('must start on the first day of a billing period', async () => {
    const { lease } = await standardTenancy(owner)
    const res = await change(lease.id, { ...toWeekly, effectiveFrom: '2026-12-15', firstDueDate: '2026-12-15' })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('NOT_A_CYCLE_START')
    expect(res.body.error.details).toEqual({ nearestBefore: '2026-12-01', nearestAfter: '2027-01-01' })
  })

  it('is blocked when a period it would replace already holds a payment', async () => {
    const { lease } = await standardTenancy(owner)
    const dec = (await obligationsOf(owner, lease.id)).find((o) => o.periodStart === '2026-12-01')!
    await pay(owner, { leaseId: lease.id, amount: '10000', paymentDate: '2026-11-15', allocations: [{ obligationId: dec.id, amount: '10000' }] })

    const res = await change(lease.id, toWeekly)
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('SCHEDULE_CHANGE_BLOCKED')
    expect(await prisma.rentSchedule.count()).toBe(1)

    // Starting after the paid period works.
    expect((await change(lease.id, { ...toWeekly, effectiveFrom: '2027-01-01', firstDueDate: '2027-01-01' })).status).toBe(200)
  })
})

// ════════════════════════ Ending and extending a lease ════════════════════════

describe('ending a lease mid-cycle', () => {
  const end = (leaseId: string, body: object) => api().post(url(`/leases/${leaseId}/end`)).set(as(owner)).send(body)

  it('prorates the final period and cancels rent raised for after move-out', async () => {
    const { lease } = await standardTenancy(owner)
    const nov = (await obligationsOf(owner, lease.id)).find((o) => o.periodStart === '2026-11-01')!

    const res = await end(lease.id, { moveOutDate: '2026-11-20', reason: 'Bought a house' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ cancelledObligations: 2, proratedObligationId: nov.id, warnings: [] })

    expect((await obligationsOf(owner, lease.id)).map((o) => [o.periodStart, o.periodEnd, o.expectedAmount, o.status])).toEqual([
      ['2026-09-01', '2026-09-30', '10000.00', 'OVERDUE'],
      ['2026-10-01', '2026-10-31', '10000.00', 'OVERDUE'],
      ['2026-11-01', '2026-11-20', '6666.67', 'OVERDUE'], // 20 of 30 days
      ['2026-12-01', '2026-12-31', '10000.00', 'CANCELLED'],
      ['2027-01-01', '2027-01-31', '10000.00', 'CANCELLED'],
    ])
    // No more rent is ever generated for an ended lease.
    setToday('2027-03-01')
    expect(await obligationsOf(owner, lease.id)).toHaveLength(5)
  })

  it('settles the final period if what was paid already covers the prorated rent', async () => {
    const { lease } = await standardTenancy(owner)
    const nov = (await obligationsOf(owner, lease.id)).find((o) => o.periodStart === '2026-11-01')!
    await pay(owner, { leaseId: lease.id, amount: '6666.67', paymentDate: '2026-11-05', allocations: [{ obligationId: nov.id, amount: '6666.67' }] })

    await end(lease.id, { moveOutDate: '2026-11-20' })
    expect((await obligationsOf(owner, lease.id)).find((o) => o.id === nov.id)).toMatchObject({
      expectedAmount: '6666.67', paidAmount: '6666.67', outstandingAmount: '0.00', status: 'PAID_ON_TIME', settledOn: '2026-11-05',
    })
  })

  it('leaves an over-paid final period alone and tells the user', async () => {
    const { lease } = await standardTenancy(owner)
    const nov = (await obligationsOf(owner, lease.id)).find((o) => o.periodStart === '2026-11-01')!
    await pay(owner, { leaseId: lease.id, amount: '10000', paymentDate: '2026-11-05', allocations: [{ obligationId: nov.id, amount: '10000' }] })

    const res = await end(lease.id, { moveOutDate: '2026-11-20' })
    expect(res.body.proratedObligationId).toBeNull()
    expect(res.body.warnings).toHaveLength(1)
    expect(res.body.warnings[0]).toContain('₹6,666.67')
    expect((await obligationsOf(owner, lease.id)).find((o) => o.id === nov.id)).toMatchObject({ expectedAmount: '10000.00', paidAmount: '10000.00' })
  })

  it('does not cancel a later period that already holds an advance payment', async () => {
    const { lease } = await standardTenancy(owner)
    const dec = (await obligationsOf(owner, lease.id)).find((o) => o.periodStart === '2026-12-01')!
    await pay(owner, { leaseId: lease.id, amount: '10000', paymentDate: '2026-11-15', allocations: [{ obligationId: dec.id, amount: '10000' }] })

    const res = await end(lease.id, { moveOutDate: '2026-11-20' })
    expect(res.body.cancelledObligations).toBe(1) // January only
    expect(res.body.warnings.some((w: string) => w.includes('2026-12-01'))).toBe(true)
    expect((await obligationsOf(owner, lease.id)).find((o) => o.id === dec.id)).toMatchObject({ paidAmount: '10000.00', override: null })
  })

  it('can skip proration when the owner charges the full period', async () => {
    const { lease } = await standardTenancy(owner)
    const res = await end(lease.id, { moveOutDate: '2026-11-20', prorateFinalPeriod: false })
    expect(res.body.proratedObligationId).toBeNull()
    expect((await amounts(lease.id))[2]).toEqual(['2026-11-01', '10000.00', 'OVERDUE'])
  })

  it('rejects a move-out date before the lease began', async () => {
    const { lease } = await standardTenancy(owner)
    expect((await end(lease.id, { moveOutDate: '2026-08-31' })).status).toBe(400)
  })
})

describe('changing the agreed end date', () => {
  it('extending a lease completes the period that had been cut short and carries on billing', async () => {
    const { lease } = await standardTenancy(owner, { endDate: '2026-12-15' })
    expect((await amounts(lease.id)).at(-1)).toEqual(['2026-12-01', '4838.71', 'UPCOMING'])

    const res = await api().patch(url(`/leases/${lease.id}`)).set(as(owner)).send({ endDate: '2027-03-31' })
    expect(res.status).toBe(200)
    expect(res.body.endDate).toBe('2027-03-31')

    const dues = await obligationsOf(owner, lease.id)
    expect(dues.slice(-2).map((o) => [o.periodStart, o.periodEnd, o.expectedAmount, o.isProrated])).toEqual([
      ['2026-12-01', '2026-12-31', '10000.00', false],
      ['2027-01-01', '2027-01-31', '10000.00', false],
    ])
  })

  it('cannot be pulled back to before rent that has already been raised', async () => {
    const { lease } = await standardTenancy(owner, { endDate: '2027-08-31' })
    const res = await api().patch(url(`/leases/${lease.id}`)).set(as(owner)).send({ endDate: '2026-11-30' })
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('BILLED_PAST_NEW_END')
  })

  it('changing the grace period affects only obligations raised afterwards', async () => {
    const { lease } = await standardTenancy(owner)
    await api().patch(url(`/leases/${lease.id}`)).set(as(owner)).send({ graceDays: 10 })
    setToday('2026-12-20')
    const dues = await obligationsOf(owner, lease.id)
    expect(dues.map((o) => [o.periodStart, o.graceDays])).toEqual([
      ['2026-09-01', 3], ['2026-10-01', 3], ['2026-11-01', 3], ['2026-12-01', 3], ['2027-01-01', 3],
      ['2027-02-01', 10],
    ])
  })
})

// ════════════════════════ Security deposits ════════════════════════

describe('security deposits', () => {
  const txn = (leaseId: string, body: object, session: Session = owner) =>
    api().post(url(`/leases/${leaseId}/deposit/transactions`)).set(as(session)).send(body)

  it('tracks receipt, deductions with reasons, refund and the balance', async () => {
    const { lease } = await standardTenancy(owner, { depositAmount: '20000' })

    let res = await txn(lease.id, { type: 'RECEIVED', amount: '20000', txnDate: '2026-09-01', method: 'BANK_TRANSFER', reference: 'DEP-1' })
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ agreedAmount: '20000.00', received: '20000.00', deductions: '0.00', refunds: '0.00', balance: '20000.00' })

    res = await txn(lease.id, { type: 'DEDUCTION', amount: '3000', txnDate: '2026-11-10', reason: 'Repainting after damage' })
    expect(res.body).toMatchObject({ deductions: '3000.00', balance: '17000.00' })

    res = await txn(lease.id, { type: 'REFUND', amount: '17000', txnDate: '2026-11-15', method: 'UPI' })
    expect(res.body).toMatchObject({ refunds: '17000.00', balance: '0.00' })
    expect(res.body.transactions.map((x: any) => [x.type, x.amount, x.txnDate, x.reason])).toEqual([
      ['RECEIVED', '20000.00', '2026-09-01', null],
      ['DEDUCTION', '3000.00', '2026-11-10', 'Repainting after damage'],
      ['REFUND', '17000.00', '2026-11-15', null],
    ])
    expect(await prisma.auditLog.count({ where: { action: { startsWith: 'deposit.' } } })).toBe(3)
  })

  it('a deduction needs a reason', async () => {
    const { lease } = await standardTenancy(owner)
    await txn(lease.id, { type: 'RECEIVED', amount: '20000', txnDate: '2026-09-01' })
    expect((await txn(lease.id, { type: 'DEDUCTION', amount: '500', txnDate: '2026-11-01' })).status).toBe(400)
  })

  it('cannot deduct or refund more than is held', async () => {
    const { lease } = await standardTenancy(owner)
    await txn(lease.id, { type: 'RECEIVED', amount: '20000', txnDate: '2026-09-01' })
    for (const type of ['REFUND', 'DEDUCTION']) {
      const res = await txn(lease.id, { type, amount: '20000.01', txnDate: '2026-11-01', reason: 'Too much' })
      expect(res.status).toBe(409)
      expect(res.body.error.code).toBe('EXCEEDS_DEPOSIT_BALANCE')
    }
    // Two refunds at once cannot both draw on the same balance.
    const results = await Promise.all([1, 2, 3].map(() => txn(lease.id, { type: 'REFUND', amount: '15000', txnDate: '2026-11-01' })))
    expect(results.filter((r) => r.status === 201)).toHaveLength(1)
    expect((await api().get(url(`/leases/${lease.id}/deposit`)).set(as(owner))).body.balance).toBe('5000.00')
  })

  it('is never counted as rent or as a payment', async () => {
    const { lease } = await standardTenancy(owner, { depositAmount: '20000' })
    await txn(lease.id, { type: 'RECEIVED', amount: '20000', txnDate: '2026-09-01' })

    expect(await prisma.payment.count()).toBe(0)
    expect((await api().get(url('/payments')).set(as(owner))).body.meta.total).toBe(0)
    const detail = await leaseDetail(lease.id)
    expect(detail.balances).toMatchObject({ depositHeld: '20000.00', outstanding: '30000.00', unallocatedCredit: '0.00' })
    // Rent is still fully owed: the deposit settled nothing.
    expect((await obligationsOf(owner, lease.id)).every((o) => o.paidAmount === '0.00')).toBe(true)
  })

  it('a wrong entry is voided, not deleted, and the balance can never go negative', async () => {
    const { lease } = await standardTenancy(owner)
    const received = (await txn(lease.id, { type: 'RECEIVED', amount: '20000', txnDate: '2026-09-01' })).body.transactions[0]
    const refund = (await txn(lease.id, { type: 'REFUND', amount: '5000', txnDate: '2026-11-01' })).body.transactions[1]
    const voidTxn = (id: string) => api().post(url(`/deposit-transactions/${id}/void`)).set(as(owner)).send({ reason: 'Entered in error' })

    // Voiding the receipt would leave −5,000.
    expect((await voidTxn(received.id)).body.error.code).toBe('EXCEEDS_DEPOSIT_BALANCE')

    const res = await voidTxn(refund.id)
    expect(res.status).toBe(200)
    expect(res.body.balance).toBe('20000.00')
    expect(res.body.transactions.find((x: any) => x.id === refund.id)).toMatchObject({ status: 'VOIDED', voidReason: 'Entered in error' })
    expect(await prisma.securityDepositTransaction.count()).toBe(2)
    expect((await voidTxn(refund.id)).status).toBe(409)
  })

  it('staff cannot see or change deposits', async () => {
    const { lease, property } = await standardTenancy(owner)
    await api().put(url(`/users/${t.staff.id}/property-access`)).set(as(owner)).send({ propertyIds: [property.id] })
    expect((await api().get(url(`/leases/${lease.id}/deposit`)).set(as(staff))).status).toBe(403)
    expect((await txn(lease.id, { type: 'RECEIVED', amount: '1', txnDate: '2026-09-01' }, staff)).status).toBe(403)
  })
})

// ════════════════════════ Expenses ════════════════════════

describe('expenses', () => {
  let repairs: any
  let tax: any
  let property: any
  let unit: any

  beforeEach(async () => {
    const category = (name: string) => api().post(url('/expense-categories')).set(as(owner)).send({ name })
    repairs = (await category('Repairs')).body
    tax = (await category('Property tax')).body
    property = await mkProperty(owner)
    unit = await mkUnit(owner, property.id)
  })

  const add = (body: object, session: Session = owner) => api().post(url('/expenses')).set(as(session)).send({ method: 'CASH', expenseDate: '2026-11-10', ...body })

  it('records an expense with all its details', async () => {
    const res = await add(
      { title: 'Replace geyser', amount: '6500.50', categoryId: repairs.id, scope: 'UNIT', unitId: unit.id, method: 'UPI', vendor: 'Sharma Electricals', description: 'Old one leaked' },
      admin,
    )
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({
      title: 'Replace geyser',
      amount: '6500.50',
      category: { id: repairs.id, name: 'Repairs' },
      scope: 'UNIT',
      unit: { id: unit.id },
      property: { id: property.id }, // worked out from the unit
      expenseDate: '2026-11-10',
      method: 'UPI',
      vendor: 'Sharma Electricals',
      description: 'Old one leaked',
      status: 'POSTED',
      createdBy: { id: t.admin.id },
    })
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'expense.created' } })
    expect(entry).toMatchObject({ actorId: t.admin.id, entityId: res.body.id })
  })

  it('supports property-level, unit-level and general business expenses', async () => {
    expect((await add({ title: 'Annual tax', amount: '18000', categoryId: tax.id, scope: 'PROPERTY', propertyId: property.id })).body).toMatchObject({ scope: 'PROPERTY', unit: null })
    expect((await add({ title: 'Tap repair', amount: '400', categoryId: repairs.id, scope: 'UNIT', unitId: unit.id })).body.scope).toBe('UNIT')
    expect((await add({ title: 'Accountant fee', amount: '5000', categoryId: tax.id, scope: 'GENERAL' })).body).toMatchObject({ scope: 'GENERAL', property: null, unit: null })
  })

  it('rejects a scope that does not match its target, and bad amounts or dates', async () => {
    const other = await mkProperty(owner, { name: 'Other' })
    const base = { title: 'X', amount: '100', categoryId: repairs.id }
    for (const body of [
      { ...base, scope: 'GENERAL', propertyId: property.id },
      { ...base, scope: 'PROPERTY' },
      { ...base, scope: 'UNIT' },
      { ...base, scope: 'UNIT', unitId: unit.id, propertyId: other.id }, // unit is not in that property
      { ...base, scope: 'GENERAL', amount: '0' },
      { ...base, scope: 'GENERAL', amount: '-5' },
      { ...base, scope: 'GENERAL', expenseDate: '2026-11-16' }, // tomorrow
      { ...base, scope: 'GENERAL', title: '' },
    ]) {
      expect((await add(body)).status).toBe(400)
    }
    expect(await prisma.expense.count()).toBe(0)
  })

  it('an edit keeps the previous values; a void keeps the row', async () => {
    const expense = (await add({ title: 'Painting', amount: '12000', categoryId: repairs.id, scope: 'PROPERTY', propertyId: property.id })).body

    const edited = await api().patch(url(`/expenses/${expense.id}`)).set(as(owner)).send({ amount: '12500', vendor: 'Colour Works' })
    expect(edited.body).toMatchObject({ amount: '12500.00', vendor: 'Colour Works', title: 'Painting' })
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'expense.updated' } })
    expect((entry.before as any).amount).toBe('12000.00')
    expect((entry.after as any).amount).toBe('12500.00')

    const voided = await api().post(url(`/expenses/${expense.id}/void`)).set(as(owner)).send({ reason: 'Paid by the tenant instead' })
    expect(voided.body).toMatchObject({ status: 'VOIDED', voidReason: 'Paid by the tenant instead', amount: '12500.00' })
    expect(await prisma.expense.count()).toBe(1)

    expect((await api().post(url(`/expenses/${expense.id}/void`)).set(as(owner)).send({ reason: 'Again please' })).status).toBe(409)
    expect((await api().patch(url(`/expenses/${expense.id}`)).set(as(owner)).send({ amount: '1' })).status).toBe(409)
    expect((await api().delete(url(`/expenses/${expense.id}`)).set(as(owner))).status).toBe(404) // no delete route exists
  })

  it('filters by date, property, category and status, and searches', async () => {
    await add({ title: 'October tax', amount: '9000', categoryId: tax.id, scope: 'PROPERTY', propertyId: property.id, expenseDate: '2026-10-05' })
    await add({ title: 'Tap repair', amount: '400', categoryId: repairs.id, scope: 'UNIT', unitId: unit.id, vendor: 'Raju Plumber' })
    const general = (await add({ title: 'Stationery', amount: '250', categoryId: repairs.id, scope: 'GENERAL' })).body
    await api().post(url(`/expenses/${general.id}/void`)).set(as(owner)).send({ reason: 'Personal expense' })

    const titles = async (q: string) => (await api().get(url(`/expenses?${q}`)).set(as(owner))).body.data.map((e: any) => e.title)
    expect(await titles('from=2026-11-01&to=2026-11-30')).toEqual(['Stationery', 'Tap repair'])
    expect(await titles(`categoryId=${tax.id}`)).toEqual(['October tax'])
    expect(await titles(`propertyId=${property.id}`)).toEqual(['Tap repair', 'October tax'])
    expect(await titles('scope=GENERAL')).toEqual(['Stationery'])
    expect(await titles('status=POSTED')).toEqual(['Tap repair', 'October tax'])
    expect(await titles('search=plumber')).toEqual(['Tap repair'])
  })

  it('staff record expenses for assigned properties only, and cannot edit, void or see the rest', async () => {
    const other = await mkProperty(owner, { name: 'Other' })
    const otherExpense = (await add({ title: 'Other roof', amount: '900', categoryId: repairs.id, scope: 'PROPERTY', propertyId: other.id })).body
    await add({ title: 'Accountant', amount: '5000', categoryId: tax.id, scope: 'GENERAL' })
    await api().put(url(`/users/${t.staff.id}/property-access`)).set(as(owner)).send({ propertyIds: [property.id] })

    const mine = await add({ title: 'Bulb', amount: '120', categoryId: repairs.id, scope: 'PROPERTY', propertyId: property.id }, staff)
    expect(mine.status).toBe(201)
    expect((await add({ title: 'Sneaky', amount: '1', categoryId: repairs.id, scope: 'PROPERTY', propertyId: other.id }, staff)).status).toBe(404)
    expect((await add({ title: 'General', amount: '1', categoryId: repairs.id, scope: 'GENERAL' }, staff)).status).toBe(403)

    expect((await api().get(url('/expenses')).set(as(staff))).body.data.map((e: any) => e.title)).toEqual(['Bulb'])
    expect((await api().get(url(`/expenses/${otherExpense.id}`)).set(as(staff))).status).toBe(404)
    expect((await api().patch(url(`/expenses/${mine.body.id}`)).set(as(staff)).send({ amount: '9999' })).status).toBe(403)
    expect((await api().post(url(`/expenses/${mine.body.id}/void`)).set(as(staff)).send({ reason: 'Never mind' })).status).toBe(403)
  })

  it('manages categories: unique names, and a retired category cannot be used', async () => {
    const dup = await api().post(url('/expense-categories')).set(as(owner)).send({ name: 'repairs' })
    expect(dup.status).toBe(409)
    expect((await api().post(url('/expense-categories')).set(as(staff)).send({ name: 'Snacks' })).status).toBe(403)

    await api().patch(url(`/expense-categories/${tax.id}`)).set(as(owner)).send({ isActive: false })
    const res = await add({ title: 'Tax', amount: '100', categoryId: tax.id, scope: 'GENERAL' })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('CATEGORY_INACTIVE')
    expect((await api().get(url('/expense-categories')).set(as(owner))).body.map((c: any) => [c.name, c.isActive])).toEqual([
      ['Property tax', false],
      ['Repairs', true],
    ])
  })
})
