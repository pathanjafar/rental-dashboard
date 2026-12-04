/**
 * The database is the last line of defence for financial data. These tests go
 * straight to it — bypassing the API — to prove the rules hold even if
 * application code has a bug. Each rule is shown to accept a valid row first,
 * so a rejection cannot be passing for an unrelated reason.
 */
import {
  ADJUSTMENT_TYPES,
  ATTACHMENT_KINDS,
  DEPOSIT_TXN_TYPES,
  ENTRY_STATUSES,
  EXPENSE_SCOPES,
  INTERVAL_UNITS,
  LEASE_STATUSES,
  OBLIGATION_OVERRIDES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  PROPERTY_TYPES,
  RENT_FREQUENCIES,
  ROLES,
  UNIT_STATUSES,
  fromDbDate,
} from '@rental/shared'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import * as generated from '../src/generated/prisma/enums'
import { createTenancyFixture, createUser, date, prisma, resetDb } from './helpers'

type Fixture = Awaited<ReturnType<typeof createTenancyFixture>>
let fx: Fixture

beforeEach(async () => {
  await resetDb()
  fx = await createTenancyFixture()
})

afterAll(async () => {
  await prisma.$disconnect()
})

const lease = (
  overrides: Partial<{
    unitId: string
    tenantId: string
    startDate: string
    endDate: string | null
    moveOutDate: string | null
    status: 'DRAFT' | 'ACTIVE' | 'ENDED' | 'TERMINATED'
    graceDays: number
  }> = {},
) =>
  prisma.lease.create({
    data: {
      tenantId: overrides.tenantId ?? fx.tenant.id,
      unitId: overrides.unitId ?? fx.unit.id,
      startDate: date(overrides.startDate ?? '2026-01-01'),
      endDate: overrides.endDate === null ? null : date(overrides.endDate ?? '2026-12-31'),
      moveOutDate: overrides.moveOutDate ? date(overrides.moveOutDate) : null,
      status: overrides.status ?? 'ACTIVE',
      graceDays: overrides.graceDays ?? 0,
    },
  })

/** A lease with a schedule and one ₹10,000 obligation due 5 Nov 2026. */
async function obligationFixture() {
  const l = await lease()
  const schedule = await prisma.rentSchedule.create({
    data: {
      leaseId: l.id,
      frequency: 'MONTHLY',
      intervalUnit: 'MONTH',
      intervalCount: 1,
      cycleAnchorDate: date('2026-01-01'),
      firstDueDate: date('2026-01-05'),
      effectiveFrom: date('2026-01-01'),
    },
  })
  const base = {
    leaseId: l.id,
    tenantId: fx.tenant.id,
    unitId: fx.unit.id,
    scheduleId: schedule.id,
    periodStart: date('2026-11-01'),
    periodEnd: date('2026-11-30'),
    dueDate: date('2026-11-05'),
    expectedAmount: '10000.00',
  }
  const obligation = await prisma.rentObligation.create({ data: base })
  return { lease: l, schedule, obligation, base }
}

const payment = (overrides: Partial<{ amount: string; idempotencyKey: string; leaseId: string }> = {}) =>
  prisma.payment.create({
    data: {
      tenantId: fx.tenant.id,
      propertyId: fx.property.id,
      unitId: fx.unit.id,
      leaseId: overrides.leaseId ?? null,
      amount: overrides.amount ?? '5000.00',
      paymentDate: date('2026-11-05'),
      method: 'UPI',
      idempotencyKey: overrides.idempotencyKey ?? crypto.randomUUID(),
    },
  })

describe('shared enums match the database enums', () => {
  it.each([
    ['Role', ROLES],
    ['PropertyType', PROPERTY_TYPES],
    ['UnitStatus', UNIT_STATUSES],
    ['LeaseStatus', LEASE_STATUSES],
    ['RentFrequency', RENT_FREQUENCIES],
    ['IntervalUnit', INTERVAL_UNITS],
    ['ObligationOverride', OBLIGATION_OVERRIDES],
    ['PaymentMethod', PAYMENT_METHODS],
    ['PaymentStatus', PAYMENT_STATUSES],
    ['EntryStatus', ENTRY_STATUSES],
    ['AdjustmentType', ADJUSTMENT_TYPES],
    ['DepositTxnType', DEPOSIT_TXN_TYPES],
    ['ExpenseScope', EXPENSE_SCOPES],
    ['AttachmentKind', ATTACHMENT_KINDS],
  ] as const)('%s', (name, shared) => {
    const db = Object.values((generated as Record<string, Record<string, string>>)[name]!)
    expect([...db].sort()).toEqual([...shared].sort())
  })
})

describe('calendar dates survive the database unchanged', () => {
  const awkwardDates = ['2024-02-29', '2026-01-01', '2026-12-31', '2026-03-08', '2026-11-05', '2025-02-28']

  it.each(awkwardDates)('%s round-trips through a DATE column', async (day) => {
    const created = await lease({ startDate: day, endDate: null, status: 'DRAFT' })
    const read = await prisma.lease.findUniqueOrThrow({ where: { id: created.id } })
    expect(fromDbDate(read.startDate)).toBe(day)

    // What PostgreSQL itself holds, independent of any driver conversion.
    const [raw] = await prisma.$queryRaw<{ d: string }[]>`
      SELECT start_date::text AS d FROM leases WHERE id = ${created.id}::uuid`
    expect(raw!.d).toBe(day)
  })

  it.each(['Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Kiritimati', 'UTC'])(
    'is the same date when the database session timezone is %s',
    async (zone) => {
      const created = await lease({ startDate: '2026-11-05', endDate: null, status: 'DRAFT' })
      const result = await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE '${zone}'`)
        const row = await tx.lease.findUniqueOrThrow({ where: { id: created.id } })
        const [raw] = await tx.$queryRaw<{ d: string }[]>`
          SELECT start_date::text AS d FROM leases WHERE id = ${created.id}::uuid`
        return { viaClient: fromDbDate(row.startDate), viaSql: raw!.d }
      })
      expect(result).toEqual({ viaClient: '2026-11-05', viaSql: '2026-11-05' })
    },
  )

  it('filters by date without an off-by-one', async () => {
    const { obligation } = await obligationFixture()
    const on = await prisma.rentObligation.findMany({ where: { dueDate: date('2026-11-05') } })
    const before = await prisma.rentObligation.findMany({ where: { dueDate: { lt: date('2026-11-05') } } })
    const upTo = await prisma.rentObligation.findMany({ where: { dueDate: { lte: date('2026-11-05') } } })
    expect(on.map((o) => o.id)).toEqual([obligation.id])
    expect(before).toHaveLength(0)
    expect(upTo).toHaveLength(1)
  })

  it('stores timestamps as exact instants', async () => {
    const instant = new Date('2026-11-14T19:00:00.123Z')
    const user = await createUser({ role: 'STAFF' })
    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: instant } })
    const read = await prisma.user.findUniqueOrThrow({ where: { id: user.id } })
    expect(read.lastLoginAt?.toISOString()).toBe('2026-11-14T19:00:00.123Z')
  })
})

describe('money is exact', () => {
  it('keeps two decimal places with no floating-point drift', async () => {
    const { base } = await obligationFixture()
    const row = await prisma.rentObligation.create({
      data: { ...base, periodStart: date('2026-12-01'), periodEnd: date('2026-12-31'), expectedAmount: '4666.67' },
    })
    expect(row.expectedAmount.toFixed(2)).toBe('4666.67')

    // 0.1 + 0.2 !== 0.3 in floating point. In NUMERIC it does.
    const [sum] = await prisma.$queryRaw<{ total: string }[]>`SELECT (0.10::numeric(14,2) + 0.20::numeric(14,2))::text AS total`
    expect(sum!.total).toBe('0.30')
  })

  it('sums three part-payments to exactly the rent', async () => {
    const { obligation } = await obligationFixture()
    for (const amount of ['5000.00', '3000.00', '2000.00']) {
      const p = await payment({ amount })
      await prisma.paymentAllocation.create({ data: { paymentId: p.id, obligationId: obligation.id, amount } })
    }
    const total = await prisma.paymentAllocation.aggregate({ where: { obligationId: obligation.id }, _sum: { amount: true } })
    expect(total._sum.amount?.toFixed(2)).toBe('10000.00')
    expect(total._sum.amount?.equals(obligation.expectedAmount)).toBe(true)
  })
})

describe('a unit cannot hold two tenancies at once', () => {
  it('rejects a second active lease that overlaps the first', async () => {
    await lease({ startDate: '2026-01-01', endDate: '2026-12-31' })
    const other = await prisma.tenant.create({ data: { fullName: 'Second Tenant', phone: '9000000000' } })

    await expect(lease({ tenantId: other.id, startDate: '2026-06-01', endDate: '2027-05-31' })).rejects.toThrow()
    // Even a single shared day counts.
    await expect(lease({ tenantId: other.id, startDate: '2026-12-31', endDate: '2027-12-30' })).rejects.toThrow()
    expect(await prisma.lease.count()).toBe(1)
  })

  it('allows the next tenant from the day after the previous lease ends', async () => {
    await lease({ startDate: '2026-01-01', endDate: '2026-12-31', status: 'ENDED' })
    const other = await prisma.tenant.create({ data: { fullName: 'Second Tenant', phone: '9000000000' } })

    await expect(lease({ tenantId: other.id, startDate: '2027-01-01', endDate: null })).resolves.toBeDefined()
    expect(await prisma.lease.count({ where: { unitId: fx.unit.id } })).toBe(2)
  })

  it('an early move-out frees the unit from the next day', async () => {
    // Agreed to 31 Dec, actually left 30 June.
    await lease({ startDate: '2026-01-01', endDate: '2026-12-31', moveOutDate: '2026-06-30', status: 'TERMINATED' })
    const other = await prisma.tenant.create({ data: { fullName: 'Second Tenant', phone: '9000000000' } })

    await expect(lease({ tenantId: other.id, startDate: '2026-06-30', endDate: null })).rejects.toThrow()
    await expect(lease({ tenantId: other.id, startDate: '2026-07-01', endDate: null })).resolves.toBeDefined()
  })

  it('an open-ended lease blocks every later lease', async () => {
    await lease({ startDate: '2026-01-01', endDate: null })
    const other = await prisma.tenant.create({ data: { fullName: 'Second Tenant', phone: '9000000000' } })
    await expect(lease({ tenantId: other.id, startDate: '2035-01-01', endDate: null })).rejects.toThrow()
  })

  it('lets a draft be prepared while the unit is still occupied, but not activated', async () => {
    await lease({ startDate: '2026-01-01', endDate: '2026-12-31' })
    const other = await prisma.tenant.create({ data: { fullName: 'Second Tenant', phone: '9000000000' } })

    const draft = await lease({ tenantId: other.id, startDate: '2026-06-01', endDate: null, status: 'DRAFT' })
    await expect(prisma.lease.update({ where: { id: draft.id }, data: { status: 'ACTIVE' } })).rejects.toThrow()
    expect((await prisma.lease.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe('DRAFT')
  })

  it('does not stop the same tenant renting a different unit at the same time', async () => {
    const unit2 = await prisma.unit.create({
      data: { propertyId: fx.property.id, name: 'Flat 102', unitNumber: '102', defaultRent: '12000.00' },
    })
    await lease()
    await expect(lease({ unitId: unit2.id })).resolves.toBeDefined()
  })

  it('rejects an end date before the start date', async () => {
    await expect(lease({ startDate: '2026-06-01', endDate: '2026-05-31', status: 'DRAFT' })).rejects.toThrow()
    await expect(lease({ startDate: '2026-06-01', endDate: '2026-06-01', status: 'DRAFT' })).resolves.toBeDefined()
  })
})

describe('units', () => {
  it('unit numbers are unique within a property but may repeat across properties', async () => {
    await expect(
      prisma.unit.create({ data: { propertyId: fx.property.id, name: 'Dup', unitNumber: '101', defaultRent: '1.00' } }),
    ).rejects.toThrow()

    const other = await prisma.property.create({ data: { name: 'Other', type: 'SHOP', addressLine1: 'x' } })
    await expect(
      prisma.unit.create({ data: { propertyId: other.id, name: 'Shop', unitNumber: '101', defaultRent: '1.00' } }),
    ).resolves.toBeDefined()
  })

  it('rejects a negative rent', async () => {
    await expect(
      prisma.unit.create({ data: { propertyId: fx.property.id, name: 'Neg', unitNumber: 'N1', defaultRent: '-1.00' } }),
    ).rejects.toThrow()
  })
})

describe('rent obligations', () => {
  it('cannot be created twice for the same lease and period', async () => {
    const { base } = await obligationFixture()
    await expect(prisma.rentObligation.create({ data: base })).rejects.toThrow()
    expect(await prisma.rentObligation.count()).toBe(1)
  })

  it('insert-if-absent generation is idempotent', async () => {
    const { base } = await obligationFixture()
    const december = { ...base, periodStart: date('2026-12-01'), periodEnd: date('2026-12-31'), dueDate: date('2026-12-05') }

    const first = await prisma.rentObligation.createMany({ data: [base, december], skipDuplicates: true })
    const second = await prisma.rentObligation.createMany({ data: [base, december], skipDuplicates: true })

    expect(first.count).toBe(1) // November already existed
    expect(second.count).toBe(0)
    expect(await prisma.rentObligation.count()).toBe(2)
  })

  it('can never be recorded as over-paid', async () => {
    const { obligation } = await obligationFixture()
    await expect(
      prisma.rentObligation.update({ where: { id: obligation.id }, data: { paidAmount: '10000.00' } }),
    ).resolves.toBeDefined()
    await expect(
      prisma.rentObligation.update({ where: { id: obligation.id }, data: { paidAmount: '10000.01' } }),
    ).rejects.toThrow()
    await expect(
      prisma.rentObligation.update({ where: { id: obligation.id }, data: { paidAmount: '-0.01' } }),
    ).rejects.toThrow()
  })

  it('cannot be marked settled while money is still outstanding', async () => {
    const { obligation } = await obligationFixture()
    await expect(
      prisma.rentObligation.update({
        where: { id: obligation.id },
        data: { paidAmount: '8000.00', settledOn: date('2026-11-10') },
      }),
    ).rejects.toThrow()
    await expect(
      prisma.rentObligation.update({
        where: { id: obligation.id },
        data: { paidAmount: '10000.00', settledOn: date('2026-11-15') },
      }),
    ).resolves.toBeDefined()
  })

  it('cannot be deleted', async () => {
    const { obligation } = await obligationFixture()
    await expect(prisma.rentObligation.delete({ where: { id: obligation.id } })).rejects.toThrow()
    expect(await prisma.rentObligation.count()).toBe(1)
  })
})

describe('payments', () => {
  it('must be for a positive amount', async () => {
    await expect(payment({ amount: '0.01' })).resolves.toBeDefined()
    await expect(payment({ amount: '0.00' })).rejects.toThrow()
    await expect(payment({ amount: '-500.00' })).rejects.toThrow()
  })

  it('a repeated idempotency key cannot create a second payment', async () => {
    await payment({ idempotencyKey: 'tap-save-once' })
    await expect(payment({ idempotencyKey: 'tap-save-once' })).rejects.toThrow()
    expect(await prisma.payment.count()).toBe(1)
  })

  it('receipt numbers are assigned in sequence', async () => {
    const a = await payment()
    const b = await payment()
    expect(b.receiptNo).toBe(a.receiptNo + 1)
  })

  it('cannot be deleted — only reversed', async () => {
    const p = await payment()
    await expect(prisma.payment.delete({ where: { id: p.id } })).rejects.toThrow()
    await expect(prisma.payment.deleteMany()).rejects.toThrow()
    expect(await prisma.payment.count()).toBe(1)

    const reversed = await prisma.payment.update({
      where: { id: p.id },
      data: { status: 'REVERSED', reversedAt: new Date(), reversalReason: 'entered twice' },
    })
    expect(reversed.status).toBe('REVERSED')
    expect(await prisma.payment.count()).toBe(1)
  })

  it('a reversal must be stamped, and a stamp means reversed', async () => {
    const p = await payment()
    await expect(prisma.payment.update({ where: { id: p.id }, data: { status: 'REVERSED' } })).rejects.toThrow()
    await expect(prisma.payment.update({ where: { id: p.id }, data: { reversedAt: new Date() } })).rejects.toThrow()
  })

  it('allocations must be positive, unique per payment and obligation, and cannot be deleted', async () => {
    const { obligation } = await obligationFixture()
    const p = await payment()
    const allocation = await prisma.paymentAllocation.create({
      data: { paymentId: p.id, obligationId: obligation.id, amount: '5000.00' },
    })

    await expect(
      prisma.paymentAllocation.create({ data: { paymentId: p.id, obligationId: obligation.id, amount: '1.00' } }),
    ).rejects.toThrow()
    const p2 = await payment()
    await expect(
      prisma.paymentAllocation.create({ data: { paymentId: p2.id, obligationId: obligation.id, amount: '0.00' } }),
    ).rejects.toThrow()
    await expect(prisma.paymentAllocation.delete({ where: { id: allocation.id } })).rejects.toThrow()
  })
})

describe('expenses and deposits', () => {
  const expense = async (data: { scope: 'PROPERTY' | 'UNIT' | 'GENERAL'; propertyId?: string; unitId?: string; amount?: string }) => {
    const category = await prisma.expenseCategory.upsert({ where: { name: 'Repairs' }, create: { name: 'Repairs' }, update: {} })
    return prisma.expense.create({
      data: {
        title: 'Fix tap',
        amount: data.amount ?? '750.00',
        categoryId: category.id,
        scope: data.scope,
        propertyId: data.propertyId ?? null,
        unitId: data.unitId ?? null,
        expenseDate: date('2026-11-10'),
        method: 'CASH',
      },
    })
  }

  it('accepts the three valid scopes', async () => {
    await expect(expense({ scope: 'GENERAL' })).resolves.toBeDefined()
    await expect(expense({ scope: 'PROPERTY', propertyId: fx.property.id })).resolves.toBeDefined()
    await expect(expense({ scope: 'UNIT', propertyId: fx.property.id, unitId: fx.unit.id })).resolves.toBeDefined()
  })

  it('rejects a scope that disagrees with its target', async () => {
    await expect(expense({ scope: 'GENERAL', propertyId: fx.property.id })).rejects.toThrow()
    await expect(expense({ scope: 'PROPERTY' })).rejects.toThrow()
    await expect(expense({ scope: 'PROPERTY', propertyId: fx.property.id, unitId: fx.unit.id })).rejects.toThrow()
    await expect(expense({ scope: 'UNIT', propertyId: fx.property.id })).rejects.toThrow()
  })

  it('rejects a zero amount and cannot be deleted', async () => {
    await expect(expense({ scope: 'GENERAL', amount: '0.00' })).rejects.toThrow()
    const e = await expense({ scope: 'GENERAL' })
    await expect(prisma.expense.delete({ where: { id: e.id } })).rejects.toThrow()
  })

  it('a deposit deduction needs a reason', async () => {
    const l = await lease()
    const deposit = await prisma.securityDeposit.create({ data: { leaseId: l.id, agreedAmount: '20000.00' } })
    const txn = (type: 'RECEIVED' | 'DEDUCTION' | 'REFUND', reason?: string) =>
      prisma.securityDepositTransaction.create({
        data: { depositId: deposit.id, type, amount: '1000.00', txnDate: date('2026-11-10'), reason: reason ?? null },
      })

    await expect(txn('RECEIVED')).resolves.toBeDefined()
    await expect(txn('DEDUCTION')).rejects.toThrow()
    await expect(txn('DEDUCTION', 'Broken window')).resolves.toBeDefined()
  })
})

describe('the audit log is append-only', () => {
  it('rows cannot be edited or removed', async () => {
    const entry = await prisma.auditLog.create({ data: { action: 'test.event', entityType: 'test' } })

    await expect(prisma.auditLog.update({ where: { id: entry.id }, data: { action: 'tampered' } })).rejects.toThrow()
    await expect(prisma.auditLog.delete({ where: { id: entry.id } })).rejects.toThrow()

    const read = await prisma.auditLog.findUniqueOrThrow({ where: { id: entry.id } })
    expect(read.action).toBe('test.event')
  })
})

describe('users', () => {
  it('emails are unique and must be lower-case', async () => {
    await createUser({ email: 'one@test.local' })
    await expect(createUser({ email: 'one@test.local' })).rejects.toThrow()
    await expect(createUser({ email: 'Mixed@Test.Local' })).rejects.toThrow()
  })
})
