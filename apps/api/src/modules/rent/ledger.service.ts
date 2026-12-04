import {
  fromMinor,
  isAfter,
  isBefore,
  maxLocalDate,
  minLocalDate,
  toDbDate,
  toMinor,
  todayInTimeZone,
  type AdjustmentDto,
  type CreateAdjustmentInput,
  type CreateDepositTxnInput,
  type DepositDto,
  type DepositTxnDto,
  type LedgerDto,
  type LedgerEntryDto,
  type LedgerEntryType,
  type LedgerQuery,
  type LocalDate,
} from '@rental/shared'
import { canAccessProperty, propertyIdFilter, type AuthContext } from '../../lib/auth-context'
import { dateOut, getToday, minorOf, moneyOut, now } from '../../lib/clock'
import { badRequest, conflict, notFound } from '../../lib/errors'
import type { RequestMeta } from '../../lib/http'
import { prisma, type Db, type Prisma } from '../../lib/prisma'
import { recordAudit } from '../audit/audit.service'
import { depositBalanceMinor, findLease, unallocatedCreditMinor } from '../leases/leases.service'
import { displayMoney, getSettings } from '../settings/settings.service'
import { findTenant } from '../tenants/tenants.service'
import { ensureObligationsGenerated, statusOf } from './obligations.core'
import { formatReceiptNo } from './obligations.service'

// ───────────────────────── Tenant ledger ─────────────────────────

/** Same-day ordering: what was owed first, then what was paid against it. */
const TYPE_ORDER: Record<LedgerEntryType, number> = {
  OPENING_BALANCE: 0,
  RENT: 1,
  CHARGE: 2,
  PAYMENT: 3,
  PAYMENT_REVERSAL: 4,
  WAIVER: 5,
  CREDIT: 6,
}

interface RawEntry {
  date: LocalDate
  type: LedgerEntryType
  description: string
  debitMinor: number
  creditMinor: number
  ref: LedgerEntryDto['ref']
  sequence: number
  status?: LedgerEntryDto['status']
  outstandingMinor?: number
}

const METHOD_LABEL = { CASH: 'Cash', UPI: 'UPI', BANK_TRANSFER: 'Bank transfer', OTHER: 'Other' } as const

/**
 * A tenant's account, oldest entry first, with a running balance.
 *
 *   balance = rent charged + charges − payments received − waivers − credits
 *
 * Positive: the tenant owes. Negative: the tenant is in credit (paid in advance).
 * A rent charge enters the ledger on its due date, so rent that is not yet due
 * is not yet owed. Cancelled obligations never appear. Security deposits are
 * reported separately and never touch this balance.
 */
export async function getLedger(tenantId: string, query: LedgerQuery, auth: AuthContext): Promise<LedgerDto> {
  const tenant = await findTenant(prisma, tenantId, auth)
  await ensureObligationsGenerated()
  const [settings, today] = await Promise.all([getSettings(), getToday()])
  const localDate = (instant: Date): LocalDate => todayInTimeZone(settings.businessTimezone, instant)

  const scope = propertyIdFilter(auth)
  const leases = await prisma.lease.findMany({
    where: {
      tenantId,
      status: { not: 'DRAFT' },
      ...(query.leaseId ? { id: query.leaseId } : {}),
      ...(scope ? { unit: { propertyId: scope } } : {}),
    },
    select: { id: true, unit: { select: { name: true, unitNumber: true } } },
  })
  if (query.leaseId && leases.length === 0) throw notFound('Lease')
  const leaseIds = leases.map((l) => l.id)
  const unitLabel = new Map(leases.map((l) => [l.id, `${l.unit.name} (${l.unit.unitNumber})`]))
  const multiUnit = leases.length > 1

  const [obligations, payments, adjustments] = await Promise.all([
    prisma.rentObligation.findMany({
      where: { leaseId: { in: leaseIds }, OR: [{ override: null }, { override: 'WAIVED' }] },
      orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
    }),
    prisma.payment.findMany({ where: { leaseId: { in: leaseIds } }, orderBy: { receiptNo: 'asc' } }),
    prisma.ledgerAdjustment.findMany({
      where: { tenantId, status: 'POSTED', ...(query.leaseId ? { leaseId: query.leaseId } : { OR: [{ leaseId: null }, { leaseId: { in: leaseIds } }] }) },
      orderBy: { createdAt: 'asc' },
    }),
  ])

  const raw: RawEntry[] = []
  let sequence = 0
  let outstanding = 0
  let overdue = 0

  for (const o of obligations) {
    const due = dateOut(o.dueDate)
    if (isAfter(due, today)) continue // not yet owed
    const s = statusOf(o, today)
    const expected = minorOf(o.expectedAmount)
    const where = multiUnit ? ` · ${unitLabel.get(o.leaseId)}` : ''
    raw.push({
      date: due,
      type: 'RENT',
      description: `Rent ${dateOut(o.periodStart)} to ${dateOut(o.periodEnd)}${o.isProrated ? ' (prorated)' : ''}${where}`,
      debitMinor: expected,
      creditMinor: 0,
      ref: { kind: 'obligation', id: o.id },
      sequence: sequence++,
      status: s.status,
      outstandingMinor: s.outstandingMinor,
    })
    outstanding += s.outstandingMinor
    if (s.isOverdue) overdue += s.outstandingMinor

    if (o.override === 'WAIVED') {
      const forgiven = expected - minorOf(o.paidAmount)
      if (forgiven > 0) {
        const waivedOn = o.overrideAt ? minLocalDate(maxLocalDate(localDate(o.overrideAt), due), today) : due
        raw.push({
          date: waivedOn,
          type: 'WAIVER',
          description: `Waived: ${o.overrideReason ?? 'no reason given'}`,
          debitMinor: 0,
          creditMinor: forgiven,
          ref: { kind: 'obligation', id: o.id },
          sequence: sequence++,
        })
      }
    }
  }

  for (const p of payments) {
    const amount = minorOf(p.amount)
    const receipt = formatReceiptNo(p.receiptNo)
    raw.push({
      date: dateOut(p.paymentDate),
      type: 'PAYMENT',
      description: `Payment ${receipt} · ${METHOD_LABEL[p.method]}${p.reference ? ` · ${p.reference}` : ''}`,
      debitMinor: 0,
      creditMinor: amount,
      ref: { kind: 'payment', id: p.id },
      sequence: sequence++,
    })
    if (p.status === 'REVERSED' && p.reversedAt) {
      // The payment and its reversal both stay visible; together they net to zero.
      raw.push({
        date: maxLocalDate(localDate(p.reversedAt), dateOut(p.paymentDate)),
        type: 'PAYMENT_REVERSAL',
        description: `Reversal of ${receipt}: ${p.reversalReason ?? 'no reason given'}`,
        debitMinor: amount,
        creditMinor: 0,
        ref: { kind: 'payment', id: p.id },
        sequence: sequence++,
      })
    }
  }

  for (const a of adjustments) {
    const amount = minorOf(a.amount)
    const isCredit = a.type === 'CREDIT'
    raw.push({
      date: dateOut(a.adjustmentDate),
      type: a.type,
      description: `${a.type === 'OPENING_BALANCE' ? 'Opening balance' : isCredit ? 'Credit' : 'Charge'}: ${a.reason}`,
      debitMinor: isCredit ? 0 : amount,
      creditMinor: isCredit ? amount : 0,
      ref: { kind: 'adjustment', id: a.id },
      sequence: sequence++,
    })
  }

  raw.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : TYPE_ORDER[x.type] - TYPE_ORDER[y.type] || x.sequence - y.sequence))

  let balance = 0
  let openingBalance = 0
  let charged = 0
  let paid = 0
  const entries: LedgerEntryDto[] = []
  for (const entry of raw) {
    if (query.to && isAfter(entry.date, query.to)) break
    balance += entry.debitMinor - entry.creditMinor
    if (query.from && isBefore(entry.date, query.from)) {
      openingBalance = balance
      continue
    }
    if (entry.type === 'RENT' || entry.type === 'CHARGE' || entry.type === 'OPENING_BALANCE') charged += entry.debitMinor
    if (entry.type === 'PAYMENT') paid += entry.creditMinor
    if (entry.type === 'PAYMENT_REVERSAL') paid -= entry.debitMinor
    entries.push({
      date: entry.date,
      type: entry.type,
      description: entry.description,
      debit: entry.debitMinor > 0 ? fromMinor(entry.debitMinor) : null,
      credit: entry.creditMinor > 0 ? fromMinor(entry.creditMinor) : null,
      balance: fromMinor(balance),
      ref: entry.ref,
      ...(entry.status ? { status: entry.status } : {}),
      ...(entry.outstandingMinor !== undefined ? { outstanding: fromMinor(entry.outstandingMinor) } : {}),
    })
  }

  const [credit, deposits] = await Promise.all([
    leaseIds.length ? unallocatedCreditMinor(prisma, { leaseId: { in: leaseIds } }) : 0,
    Promise.all(leaseIds.map((leaseId) => buildDeposit(prisma, leaseId))),
  ])

  return {
    tenant: { id: tenant.id, fullName: tenant.fullName, phone: tenant.phone },
    from: query.from ?? null,
    to: query.to ?? null,
    openingBalance: fromMinor(openingBalance),
    entries,
    closingBalance: fromMinor(balance),
    totals: {
      charged: fromMinor(charged),
      paid: fromMinor(paid),
      outstanding: fromMinor(outstanding),
      overdue: fromMinor(overdue),
      unallocatedCredit: fromMinor(credit),
    },
    deposits: deposits.filter((d): d is DepositDto => d !== null),
    generatedAt: now().toISOString(),
  }
}

// ───────────────────────── Adjustments ─────────────────────────

const toAdjustmentDto = (a: Prisma.LedgerAdjustmentGetPayload<object>): AdjustmentDto => ({
  id: a.id,
  tenantId: a.tenantId,
  leaseId: a.leaseId,
  type: a.type,
  amount: moneyOut(a.amount),
  adjustmentDate: dateOut(a.adjustmentDate),
  reason: a.reason,
  status: a.status,
  createdAt: a.createdAt.toISOString(),
})

/** A manual ledger entry: a balance brought over from paper records, an extra charge, or a credit. */
export async function createAdjustment(tenantId: string, input: CreateAdjustmentInput, auth: AuthContext, meta: RequestMeta): Promise<AdjustmentDto> {
  await findTenant(prisma, tenantId, auth)
  if (input.leaseId) {
    const lease = await findLease(prisma, input.leaseId, auth)
    if (lease.tenantId !== tenantId) throw badRequest('LEASE_TENANT_MISMATCH', 'That lease belongs to a different tenant')
  }
  if (isAfter(input.adjustmentDate, await getToday())) throw badRequest('DATE_IN_FUTURE', 'An adjustment cannot be dated in the future')

  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.ledgerAdjustment.create({
      data: {
        tenantId,
        leaseId: input.leaseId ?? null,
        type: input.type,
        amount: input.amount,
        adjustmentDate: toDbDate(input.adjustmentDate),
        reason: input.reason,
        createdById: auth.userId,
      },
    })
    await recordAudit(tx, { actorId: auth.userId, action: 'adjustment.created', entityType: 'ledger_adjustment', entityId: row.id, after: toAdjustmentDto(row), meta })
    return row
  })
  return toAdjustmentDto(created)
}

export async function voidAdjustment(id: string, reason: string, auth: AuthContext, meta: RequestMeta): Promise<AdjustmentDto> {
  const existing = await prisma.ledgerAdjustment.findUnique({ where: { id } })
  if (!existing) throw notFound('Adjustment')
  await findTenant(prisma, existing.tenantId, auth)
  if (existing.status === 'VOIDED') throw conflict('ALREADY_VOIDED', 'This adjustment has already been voided')

  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.ledgerAdjustment.update({ where: { id }, data: { status: 'VOIDED', voidReason: reason, voidedById: auth.userId, voidedAt: now() } })
    await recordAudit(tx, { actorId: auth.userId, action: 'adjustment.voided', entityType: 'ledger_adjustment', entityId: id, before: toAdjustmentDto(existing), after: { status: 'VOIDED', reason }, meta })
    return row
  })
  return toAdjustmentDto(updated)
}

// ───────────────────────── Security deposits ─────────────────────────

const depositTxnInclude = { createdBy: { select: { id: true, name: true } } } satisfies Prisma.SecurityDepositTransactionInclude
type DepositTxnRow = Prisma.SecurityDepositTransactionGetPayload<{ include: typeof depositTxnInclude }>

const toDepositTxnDto = (t: DepositTxnRow): DepositTxnDto => ({
  id: t.id,
  type: t.type,
  amount: moneyOut(t.amount),
  txnDate: dateOut(t.txnDate),
  method: t.method,
  reference: t.reference,
  reason: t.reason,
  status: t.status,
  voidReason: t.voidReason,
  createdBy: t.createdBy,
  createdAt: t.createdAt.toISOString(),
})

async function buildDeposit(db: Db, leaseId: string): Promise<DepositDto | null> {
  const deposit = await db.securityDeposit.findUnique({
    where: { leaseId },
    include: { transactions: { include: depositTxnInclude, orderBy: [{ txnDate: 'asc' }, { createdAt: 'asc' }] } },
  })
  if (!deposit) return null
  const totals = await depositBalanceMinor(db, leaseId)
  return {
    leaseId,
    agreedAmount: moneyOut(deposit.agreedAmount),
    received: fromMinor(totals.received),
    deductions: fromMinor(totals.deductions),
    refunds: fromMinor(totals.refunds),
    balance: fromMinor(totals.balance),
    transactions: deposit.transactions.map(toDepositTxnDto),
  }
}

export async function getDeposit(leaseId: string, auth: AuthContext): Promise<DepositDto> {
  await findLease(prisma, leaseId, auth)
  const deposit = await buildDeposit(prisma, leaseId)
  if (!deposit) throw notFound('Security deposit')
  return deposit
}

/**
 * Records money moving into or out of a security deposit. A deposit is held on
 * the tenant's behalf: it lives in its own tables and is never rental income.
 */
export async function addDepositTransaction(leaseId: string, input: CreateDepositTxnInput, auth: AuthContext, meta: RequestMeta): Promise<DepositDto> {
  const lease = await findLease(prisma, leaseId, auth)
  if (lease.status === 'DRAFT') throw conflict('LEASE_IS_DRAFT', 'Activate the lease before recording its deposit')
  if (isAfter(input.txnDate, await getToday())) throw badRequest('DATE_IN_FUTURE', 'A deposit transaction cannot be dated in the future')

  await prisma.$transaction(async (tx) => {
    // Lock the header row so two refunds cannot both draw on the same balance.
    await tx.$queryRaw`SELECT id FROM security_deposits WHERE lease_id = ${leaseId}::uuid FOR UPDATE`
    const deposit = await tx.securityDeposit.findUnique({ where: { leaseId } })
    if (!deposit) throw notFound('Security deposit')

    if (input.type !== 'RECEIVED') {
      const { balance } = await depositBalanceMinor(tx, leaseId)
      if (toMinor(input.amount) > balance) {
        throw conflict('EXCEEDS_DEPOSIT_BALANCE', `Only ${displayMoney(balance)} of deposit is held; a ${input.type.toLowerCase()} cannot exceed it`)
      }
    }
    const row = await tx.securityDepositTransaction.create({
      data: {
        depositId: deposit.id,
        type: input.type,
        amount: input.amount,
        txnDate: toDbDate(input.txnDate),
        method: input.method ?? null,
        reference: input.reference ?? null,
        reason: input.reason ?? null,
        createdById: auth.userId,
      },
    })
    await recordAudit(tx, {
      actorId: auth.userId,
      action: `deposit.${input.type.toLowerCase()}`,
      entityType: 'security_deposit',
      entityId: deposit.id,
      after: { transactionId: row.id, leaseId, ...input },
      meta,
    })
  })
  return getDeposit(leaseId, auth)
}

export async function voidDepositTransaction(id: string, reason: string, auth: AuthContext, meta: RequestMeta): Promise<DepositDto> {
  const existing = await prisma.securityDepositTransaction.findUnique({ where: { id }, include: { deposit: { include: { lease: { include: { unit: { select: { propertyId: true } } } } } } } })
  if (!existing || !canAccessProperty(auth, existing.deposit.lease.unit.propertyId)) throw notFound('Deposit transaction')
  if (existing.status === 'VOIDED') throw conflict('ALREADY_VOIDED', 'This transaction has already been voided')
  const leaseId = existing.deposit.leaseId

  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM security_deposits WHERE lease_id = ${leaseId}::uuid FOR UPDATE`
    if (existing.type === 'RECEIVED') {
      const { balance } = await depositBalanceMinor(tx, leaseId)
      if (minorOf(existing.amount) > balance) {
        throw conflict('EXCEEDS_DEPOSIT_BALANCE', 'Voiding this receipt would leave less deposit than has already been deducted or refunded. Void those first')
      }
    }
    await tx.securityDepositTransaction.update({ where: { id }, data: { status: 'VOIDED', voidReason: reason, voidedById: auth.userId, voidedAt: now() } })
    await recordAudit(tx, {
      actorId: auth.userId,
      action: 'deposit.transaction_voided',
      entityType: 'security_deposit',
      entityId: existing.depositId,
      before: { transactionId: id, type: existing.type, amount: moneyOut(existing.amount), txnDate: dateOut(existing.txnDate) },
      after: { status: 'VOIDED', reason },
      meta,
    })
  })
  return getDeposit(leaseId, auth)
}
