/**
 * What goes into the Google Sheet: one tab per kind of record, a header row,
 * then every row. Amounts are written as numbers so the owner can sum and filter
 * them in Sheets; dates as YYYY-MM-DD text so Google cannot shift them by timezone.
 *
 * Tenant identity-document numbers are deliberately left out: a spreadsheet is
 * easy to share by mistake.
 */
import { OBLIGATION_STATUS_LABELS, currencyInfo, toMinor, type LocalDate } from '@rental/shared'
import { dateOut, dateOutOpt, moneyOut } from '../../lib/clock'
import { prisma } from '../../lib/prisma'
import { obligationInclude, toObligationDto } from '../rent/obligations.core'
import { formatReceiptNo } from '../rent/obligations.service'
import type { Cell } from './sheets.client'

export const TAB_TITLES = ['Summary', 'Properties', 'Units', 'Tenants', 'Leases', 'Rent due', 'Payments', 'Expenses', 'Deposits'] as const

export interface Tab {
  title: (typeof TAB_TITLES)[number]
  rows: Cell[][]
}

const num = (decimal: { toFixed(n: number): string } | string): number => toMinor(typeof decimal === 'string' ? decimal : decimal.toFixed(2)) / 100
const METHOD = { CASH: 'Cash', UPI: 'UPI', BANK_TRANSFER: 'Bank transfer', OTHER: 'Other' } as const
const title = (text: string): string => text.charAt(0) + text.slice(1).toLowerCase().replace(/_/g, ' ')

export async function buildTabs(today: LocalDate, currency: string, syncedAt: Date): Promise<Tab[]> {
  const [properties, units, tenants, leases, obligations, payments, expenses, deposits] = await Promise.all([
    prisma.property.findMany({ where: { deletedAt: null }, orderBy: { name: 'asc' } }),
    prisma.unit.findMany({ where: { deletedAt: null, property: { deletedAt: null } }, include: { property: { select: { name: true } } }, orderBy: [{ property: { name: 'asc' } }, { unitNumber: 'asc' }] }),
    prisma.tenant.findMany({ where: { deletedAt: null }, orderBy: { fullName: 'asc' } }),
    prisma.lease.findMany({
      where: { status: { not: 'DRAFT' } },
      include: {
        tenant: { select: { fullName: true } },
        unit: { select: { name: true, unitNumber: true, property: { select: { name: true } } } },
        revisions: { orderBy: { effectiveDate: 'asc' } },
        schedules: { orderBy: { effectiveFrom: 'asc' } },
      },
      orderBy: { startDate: 'asc' },
    }),
    prisma.rentObligation.findMany({ include: obligationInclude, orderBy: [{ dueDate: 'asc' }, { id: 'asc' }] }),
    prisma.payment.findMany({
      include: { tenant: { select: { fullName: true } }, property: { select: { name: true } }, unit: { select: { name: true } }, createdBy: { select: { name: true } } },
      orderBy: [{ paymentDate: 'asc' }, { receiptNo: 'asc' }],
    }),
    prisma.expense.findMany({ include: { category: { select: { name: true } }, property: { select: { name: true } }, unit: { select: { name: true } } }, orderBy: [{ expenseDate: 'asc' }, { createdAt: 'asc' }] }),
    prisma.securityDepositTransaction.findMany({
      include: { deposit: { include: { lease: { include: { tenant: { select: { fullName: true } }, unit: { select: { name: true } } } } } } },
      orderBy: [{ txnDate: 'asc' }, { createdAt: 'asc' }],
    }),
  ])

  const dues = obligations.map((o) => toObligationDto(o, today))
  const live = dues.filter((o) => o.status !== 'CANCELLED')
  const sum = (values: string[]) => values.reduce((total, v) => total + toMinor(v), 0) / 100
  const postedPayments = payments.filter((p) => p.status === 'POSTED')
  const postedExpenses = expenses.filter((e) => e.status === 'POSTED')
  const depositHeld = deposits.filter((d) => d.status === 'POSTED').reduce((total, d) => total + (d.type === 'RECEIVED' ? 1 : -1) * num(d.amount), 0)

  const rentInForce = (lease: (typeof leases)[number]) => {
    let current = lease.revisions[0]
    for (const r of lease.revisions) if (dateOut(r.effectiveDate) <= today) current = r
    return current ? num(current.amount) : 0
  }

  const info = currencyInfo(currency)
  return [
    {
      title: 'Summary',
      rows: [
        ['Rent Register', ''],
        ['Last updated (UTC)', syncedAt.toISOString().replace('T', ' ').slice(0, 19)],
        ['Business date', today],
        ['Currency', `${info.name} (${info.code})`],
        ['', ''],
        ['Properties', properties.length],
        ['Units', units.length],
        ['Occupied units', units.filter((u) => u.status === 'OCCUPIED').length],
        ['Vacant units', units.filter((u) => u.status === 'VACANT').length],
        ['Active tenants', new Set(leases.filter((l) => l.status === 'ACTIVE').map((l) => l.tenantId)).size],
        ['', ''],
        ['Rent raised to date (due on or before today)', sum(live.filter((o) => o.dueDate <= today && o.status !== 'WAIVED').map((o) => o.expectedAmount))],
        ['Rent collected, all time', sum(postedPayments.map((p) => moneyOut(p.amount)))],
        ['Outstanding rent (due, unpaid)', sum(live.filter((o) => o.dueDate <= today).map((o) => o.outstandingAmount))],
        ['Overdue rent (past grace)', sum(live.filter((o) => o.isOverdue).map((o) => o.outstandingAmount))],
        ['Expenses paid, all time', sum(postedExpenses.map((e) => moneyOut(e.amount)))],
        ['Security deposits held (not income)', Math.round(depositHeld * 100) / 100],
        ['', ''],
        ['These tabs are rewritten by the app on every sync. Edit data in the app, not here. Other tabs you add are left alone.', ''],
      ],
    },
    {
      title: 'Properties',
      rows: [
        ['Name', 'Type', 'Address', 'City', 'State', 'PIN', 'Units', 'Occupied', 'Vacant'],
        ...properties.map((p) => {
          const own = units.filter((u) => u.propertyId === p.id)
          return [
            p.name,
            p.type === 'CUSTOM' ? (p.customType ?? 'Other') : title(p.type),
            [p.addressLine1, p.addressLine2].filter(Boolean).join(', '),
            p.city,
            p.state,
            p.postalCode,
            own.length,
            own.filter((u) => u.status === 'OCCUPIED').length,
            own.filter((u) => u.status === 'VACANT').length,
          ]
        }),
      ],
    },
    {
      title: 'Units',
      rows: [
        ['Property', 'Unit', 'Unit no.', 'Status', `Default rent (${info.code})`, 'Current tenant'],
        ...units.map((u) => {
          const current = leases.find((l) => l.unitId === u.id && l.status === 'ACTIVE')
          return [u.property.name, u.name, u.unitNumber, title(u.status), num(u.defaultRent), current?.tenant.fullName ?? '']
        }),
      ],
    },
    {
      title: 'Tenants',
      rows: [
        ['Name', 'Phone', 'Email', 'Address', 'Active', 'Current units'],
        ...tenants.map((t) => [
          t.fullName,
          t.phone,
          t.email,
          t.address,
          t.isActive ? 'Yes' : 'No',
          leases
            .filter((l) => l.tenantId === t.id && l.status === 'ACTIVE')
            .map((l) => `${l.unit.name}, ${l.unit.property.name}`)
            .join('; '),
        ]),
      ],
    },
    {
      title: 'Leases',
      rows: [
        ['Tenant', 'Property', 'Unit', 'Status', 'Start', 'End', 'Moved out', `Current rent (${info.code})`, 'Billed', 'Grace days', `Deposit agreed (${info.code})`],
        ...leases.map((l) => {
          const schedule = l.schedules.find((s) => s.effectiveTo === null) ?? l.schedules.at(-1)
          return [
            l.tenant.fullName,
            l.unit.property.name,
            l.unit.name,
            title(l.status),
            dateOut(l.startDate),
            dateOutOpt(l.endDate),
            dateOutOpt(l.moveOutDate),
            rentInForce(l),
            schedule ? (schedule.frequency === 'CUSTOM' ? `Every ${schedule.intervalCount} ${schedule.intervalUnit.toLowerCase()}(s)` : title(schedule.frequency)) : '',
            l.graceDays,
            num(l.depositAmount),
          ]
        }),
      ],
    },
    {
      title: 'Rent due',
      rows: [
        ['Due date', 'Tenant', 'Property', 'Unit', 'Period start', 'Period end', `Rent (${info.code})`, `Paid (${info.code})`, `Outstanding (${info.code})`, 'Status', 'Paid in full on', 'Days late (beyond grace)'],
        ...dues.map((o) => [
          o.dueDate,
          o.tenant.fullName,
          o.property.name,
          o.unit.name,
          o.periodStart,
          o.periodEnd,
          num(o.expectedAmount),
          num(o.paidAmount),
          num(o.outstandingAmount),
          OBLIGATION_STATUS_LABELS[o.status],
          o.settledOn,
          o.lateDaysBeyondGrace ?? (o.daysOverdue > 0 ? o.daysOverdue : null),
        ]),
      ],
    },
    {
      title: 'Payments',
      rows: [
        ['Received on', 'Receipt', 'Tenant', 'Property', 'Unit', `Amount (${info.code})`, 'Method', 'Reference', 'Status', 'Reversal reason', 'Entered by'],
        ...payments.map((p) => [
          dateOut(p.paymentDate),
          formatReceiptNo(p.receiptNo),
          p.tenant.fullName,
          p.property.name,
          p.unit.name,
          num(p.amount),
          METHOD[p.method],
          p.reference,
          p.status === 'POSTED' ? 'Posted' : 'Reversed',
          p.reversalReason,
          p.createdBy?.name ?? '',
        ]),
      ],
    },
    {
      title: 'Expenses',
      rows: [
        ['Paid on', 'Title', 'Category', 'Property', 'Unit', `Amount (${info.code})`, 'Method', 'Vendor', 'Status'],
        ...expenses.map((e) => [
          dateOut(e.expenseDate),
          e.title,
          e.category.name,
          e.property?.name ?? 'General',
          e.unit?.name ?? '',
          num(e.amount),
          METHOD[e.method],
          e.vendor,
          e.status === 'POSTED' ? 'Posted' : 'Voided',
        ]),
      ],
    },
    {
      title: 'Deposits',
      rows: [
        ['Date', 'Tenant', 'Unit', 'Entry', `Amount (${info.code})`, 'Reason', 'Status'],
        ...deposits.map((d) => [
          dateOut(d.txnDate),
          d.deposit.lease.tenant.fullName,
          d.deposit.lease.unit.name,
          title(d.type),
          num(d.amount),
          d.reason,
          d.status === 'POSTED' ? 'Posted' : 'Voided',
        ]),
      ],
    },
  ]
}
