import {
  BEHAVIOUR_LABELS,
  currencyInfo,
  OBLIGATION_STATUS_LABELS,
  fromMinor,
  toDbDate,
  toMinor,
  type ExportQuery,
  type LedgerDto,
  type LedgerEntryType,
  type ReportFilter,
} from '@rental/shared'
import type { AuthContext } from '../../lib/auth-context'
import { dateOut, minorOf, moneyOut } from '../../lib/clock'
import { badRequest, forbidden } from '../../lib/errors'
import { prisma } from '../../lib/prisma'
import { obligationInclude, toObligationDto } from '../rent/obligations.core'
import { formatReceiptNo } from '../rent/obligations.service'
import { getSettings } from '../settings/settings.service'
import type { ExportTable } from './export.render'
import { getPropertyReport, getRentRoll, resolveFilter, tenantSummaries } from './reports.service'

/** "Indian rupee (INR)" — every export says which currency its amounts are in. */
const currencyName = (code: string): string => `${currencyInfo(code).name} (${code})`

/** Exports are capped so a careless "all time" request cannot exhaust memory. */
const MAX_ROWS = 10_000

const METHOD = { CASH: 'Cash', UPI: 'UPI', BANK_TRANSFER: 'Bank transfer', OTHER: 'Other' } as const
const LEDGER_TYPE: Record<LedgerEntryType, string> = {
  OPENING_BALANCE: 'Opening balance',
  RENT: 'Rent',
  PAYMENT: 'Payment',
  PAYMENT_REVERSAL: 'Reversal',
  WAIVER: 'Waiver',
  CHARGE: 'Charge',
  CREDIT: 'Credit',
}

const sum = (values: string[]): string => fromMinor(values.reduce((total, v) => total + toMinor(v), 0))
const period = (from: string | null, to: string | null): string => (from || to ? `${from ?? 'start'} to ${to ?? 'today'}` : 'All dates')

export function ledgerTable(ledger: LedgerDto, cur: string): ExportTable {
  const depositHeld = sum(ledger.deposits.map((dep) => dep.balance))
  return {
    fileName: `ledger-${ledger.tenant.fullName.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`,
    title: 'Tenant ledger',
    subtitle: `Generated ${ledger.generatedAt.slice(0, 10)}. Amounts in ${currencyName(cur)}. Positive balance = tenant owes.`,
    meta: [
      ['Tenant', `${ledger.tenant.fullName} (${ledger.tenant.phone})`],
      ['Period', period(ledger.from, ledger.to)],
      ['Opening balance', ledger.openingBalance],
      ['Closing balance', ledger.closingBalance],
      ['Outstanding rent', ledger.totals.outstanding],
      ['Of which overdue', ledger.totals.overdue],
      ['Advance credit', ledger.totals.unallocatedCredit],
      ['Security deposit held (not rent)', depositHeld],
    ],
    columns: [
      { key: 'date', header: 'Date', width: 1.1 },
      { key: 'type', header: 'Type', width: 1.2 },
      { key: 'description', header: 'Description', width: 4.2 },
      { key: 'debit', header: 'Debit', width: 1.3, kind: 'money' },
      { key: 'credit', header: 'Credit', width: 1.3, kind: 'money' },
      { key: 'balance', header: 'Balance', width: 1.4, kind: 'money' },
    ],
    rows: ledger.entries.map((e) => ({ date: e.date, type: LEDGER_TYPE[e.type], description: e.description, debit: e.debit, credit: e.credit, balance: e.balance })),
    totals: {
      description: 'Totals for the period',
      debit: sum(ledger.entries.map((e) => e.debit ?? '0')),
      credit: sum(ledger.entries.map((e) => e.credit ?? '0')),
      balance: ledger.closingBalance,
    },
  }
}

export async function buildExport(query: ExportQuery, auth: AuthContext): Promise<ExportTable> {
  const filterInput: ReportFilter = {
    preset: query.preset,
    ...(query.from ? { from: query.from } : {}),
    ...(query.to ? { to: query.to } : {}),
    ...(query.propertyId ? { propertyId: query.propertyId } : {}),
    ...(query.unitId ? { unitId: query.unitId } : {}),
    ...(query.tenantId ? { tenantId: query.tenantId } : {}),
  }
  const { filter, scope } = await resolveFilter(filterInput, auth)
  const cur = (await getSettings()).currency
  const range = `${filter.from} to ${filter.to}`
  const propertyWhere = scope.propertyIds ? { in: scope.propertyIds } : undefined

  switch (query.type) {
    case 'rent-roll': {
      const rows = await getRentRoll(auth, query.propertyId)
      return {
        fileName: 'rent-roll',
        title: 'Rent roll',
        subtitle: `Active leases as of ${filter.today}. Amounts in ${currencyName(cur)}.`,
        columns: [
          { key: 'propertyName', header: 'Property', width: 2 },
          { key: 'unit', header: 'Unit', width: 1.6 },
          { key: 'tenantName', header: 'Tenant', width: 2 },
          { key: 'tenantPhone', header: 'Phone', width: 1.5 },
          { key: 'startDate', header: 'Start', width: 1.2 },
          { key: 'endDate', header: 'End', width: 1.2 },
          { key: 'frequency', header: 'Frequency', width: 1.3 },
          { key: 'currentRent', header: 'Rent', width: 1.3, kind: 'money' },
          { key: 'nextDueDate', header: 'Next due', width: 1.2 },
          { key: 'outstanding', header: 'Outstanding', width: 1.4, kind: 'money' },
          { key: 'overdue', header: 'Overdue', width: 1.3, kind: 'money' },
          { key: 'depositHeld', header: 'Deposit', width: 1.3, kind: 'money' },
        ],
        rows: rows.map((r) => ({ ...r, unit: `${r.unitName} (${r.unitNumber})` })),
        totals: {
          propertyName: `${rows.length} lease(s)`,
          currentRent: sum(rows.map((r) => r.currentRent)),
          outstanding: sum(rows.map((r) => r.outstanding)),
          overdue: sum(rows.map((r) => r.overdue)),
          depositHeld: sum(rows.map((r) => r.depositHeld)),
        },
      }
    }

    case 'payments': {
      const payments = await prisma.payment.findMany({
        where: {
          paymentDate: { gte: toDbDate(filter.from), lte: toDbDate(filter.to) },
          ...(propertyWhere ? { propertyId: propertyWhere } : {}),
          ...(scope.unitId ? { unitId: scope.unitId } : {}),
          ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
        },
        include: { tenant: { select: { fullName: true } }, property: { select: { name: true } }, unit: { select: { name: true, unitNumber: true } } },
        orderBy: [{ paymentDate: 'asc' }, { receiptNo: 'asc' }],
        take: MAX_ROWS,
      })
      const posted = payments.filter((p) => p.status === 'POSTED')
      return {
        fileName: `payments-${filter.from}-to-${filter.to}`,
        title: 'Payments received',
        subtitle: `${range}, by payment date. Amounts in ${currencyName(cur)}. Reversed payments are listed but not totalled.`,
        columns: [
          { key: 'date', header: 'Date', width: 1.2 },
          { key: 'receipt', header: 'Receipt', width: 1.4 },
          { key: 'tenant', header: 'Tenant', width: 2.2 },
          { key: 'property', header: 'Property', width: 2 },
          { key: 'unit', header: 'Unit', width: 1.6 },
          { key: 'method', header: 'Method', width: 1.3 },
          { key: 'reference', header: 'Reference', width: 1.6 },
          { key: 'amount', header: 'Amount', width: 1.4, kind: 'money' },
          { key: 'status', header: 'Status', width: 1.1 },
        ],
        rows: payments.map((p) => ({
          date: dateOut(p.paymentDate),
          receipt: formatReceiptNo(p.receiptNo),
          tenant: p.tenant.fullName,
          property: p.property.name,
          unit: `${p.unit.name} (${p.unit.unitNumber})`,
          method: METHOD[p.method],
          reference: p.reference,
          amount: moneyOut(p.amount),
          status: p.status === 'POSTED' ? 'Posted' : 'Reversed',
        })),
        totals: { tenant: `${posted.length} posted payment(s)`, amount: fromMinor(posted.reduce((s, p) => s + minorOf(p.amount), 0)) },
      }
    }

    case 'expenses': {
      const expenses = await prisma.expense.findMany({
        where: {
          expenseDate: { gte: toDbDate(filter.from), lte: toDbDate(filter.to) },
          ...(propertyWhere ? { propertyId: propertyWhere } : {}),
          ...(scope.unitId ? { unitId: scope.unitId } : {}),
        },
        include: { category: { select: { name: true } }, property: { select: { name: true } }, unit: { select: { name: true, unitNumber: true } } },
        orderBy: [{ expenseDate: 'asc' }, { createdAt: 'asc' }],
        take: MAX_ROWS,
      })
      const posted = expenses.filter((e) => e.status === 'POSTED')
      return {
        fileName: `expenses-${filter.from}-to-${filter.to}`,
        title: 'Expenses paid',
        subtitle: `${range}, by expense date. Amounts in ${currencyName(cur)}. Voided expenses are listed but not totalled.`,
        columns: [
          { key: 'date', header: 'Date', width: 1.2 },
          { key: 'title', header: 'Title', width: 2.4 },
          { key: 'category', header: 'Category', width: 1.5 },
          { key: 'property', header: 'Property', width: 1.9 },
          { key: 'unit', header: 'Unit', width: 1.5 },
          { key: 'vendor', header: 'Vendor', width: 1.6 },
          { key: 'method', header: 'Method', width: 1.2 },
          { key: 'amount', header: 'Amount', width: 1.4, kind: 'money' },
          { key: 'status', header: 'Status', width: 1 },
        ],
        rows: expenses.map((e) => ({
          date: dateOut(e.expenseDate),
          title: e.title,
          category: e.category.name,
          property: e.property?.name ?? 'General',
          unit: e.unit ? `${e.unit.name} (${e.unit.unitNumber})` : null,
          vendor: e.vendor,
          method: METHOD[e.method],
          amount: moneyOut(e.amount),
          status: e.status === 'POSTED' ? 'Posted' : 'Voided',
        })),
        totals: { title: `${posted.length} posted expense(s)`, amount: fromMinor(posted.reduce((s, e) => s + minorOf(e.amount), 0)) },
      }
    }

    case 'obligations': {
      const rows = await prisma.rentObligation.findMany({
        where: {
          dueDate: { gte: toDbDate(filter.from), lte: toDbDate(filter.to) },
          ...(scope.unitId ? { unitId: scope.unitId } : {}),
          ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
          ...(propertyWhere ? { unit: { propertyId: propertyWhere } } : {}),
        },
        include: obligationInclude,
        orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
        take: MAX_ROWS,
      })
      const dtos = rows.map((row) => toObligationDto(row, filter.today))
      const counted = dtos.filter((o) => o.status !== 'CANCELLED')
      return {
        fileName: `rent-due-${filter.from}-to-${filter.to}`,
        title: 'Rent due',
        subtitle: `${range}, by due date. Status as of ${filter.today}. Amounts in ${currencyName(cur)}. Cancelled rent is listed but not totalled.`,
        columns: [
          { key: 'dueDate', header: 'Due', width: 1.2 },
          { key: 'tenant', header: 'Tenant', width: 2.1 },
          { key: 'property', header: 'Property', width: 1.9 },
          { key: 'unit', header: 'Unit', width: 1.5 },
          { key: 'period', header: 'Period', width: 2.3 },
          { key: 'expected', header: 'Expected', width: 1.3, kind: 'money' },
          { key: 'paid', header: 'Paid', width: 1.3, kind: 'money' },
          { key: 'outstanding', header: 'Outstanding', width: 1.4, kind: 'money' },
          { key: 'status', header: 'Status', width: 1.4 },
        ],
        rows: dtos.map((o) => ({
          dueDate: o.dueDate,
          tenant: o.tenant.fullName,
          property: o.property.name,
          unit: `${o.unit.name} (${o.unit.unitNumber})`,
          period: `${o.periodStart} to ${o.periodEnd}`,
          expected: o.expectedAmount,
          paid: o.paidAmount,
          outstanding: o.outstandingAmount,
          status: OBLIGATION_STATUS_LABELS[o.status],
        })),
        totals: {
          tenant: `${counted.length} obligation(s)`,
          expected: sum(counted.map((o) => o.expectedAmount)),
          paid: sum(counted.map((o) => o.paidAmount)),
          outstanding: sum(counted.map((o) => o.outstandingAmount)),
        },
      }
    }

    case 'property': {
      if (!query.propertyId) throw badRequest('PROPERTY_REQUIRED', 'Choose a property for the property report')
      const report = await getPropertyReport(query.propertyId, filterInput, auth)
      return {
        fileName: `property-${report.property.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${filter.from}-to-${filter.to}`,
        title: `Property report: ${report.property.name}`,
        subtitle: `${range}. Amounts in ${currencyName(cur)}.`,
        meta: [
          ['Expected rent', report.totals.expectedRent],
          ['Rent collected', report.totals.collectedRent],
          ['Outstanding rent', report.totals.outstandingRent],
          ['Expenses (all, including property-level)', report.totals.expenses],
          ['Net rental cash flow', report.totals.netCashFlow],
          ...report.expenseByCategory.map((c): [string, string] => [`Expense: ${c.name}`, c.amount]),
        ],
        columns: [
          { key: 'unit', header: 'Unit', width: 2 },
          { key: 'status', header: 'Status', width: 1.2 },
          { key: 'tenantName', header: 'Tenant', width: 2 },
          { key: 'expected', header: 'Expected', width: 1.4, kind: 'money' },
          { key: 'collected', header: 'Collected', width: 1.4, kind: 'money' },
          { key: 'outstanding', header: 'Outstanding', width: 1.4, kind: 'money' },
          { key: 'expenses', header: 'Unit expenses', width: 1.4, kind: 'money' },
        ],
        rows: report.units.map((u) => ({ ...u, unit: `${u.name} (${u.unitNumber})`, status: u.status.charAt(0) + u.status.slice(1).toLowerCase() })),
        totals: {
          unit: `${report.units.length} unit(s)`,
          expected: report.totals.expectedRent,
          collected: report.totals.collectedRent,
          outstanding: report.totals.outstandingRent,
          expenses: sum(report.units.map((u) => u.expenses)),
        },
      }
    }

    case 'tenant-analytics': {
      if (!auth.permissions.has('analytics.view')) throw forbidden()
      const rows = await tenantSummaries(auth, { propertyIds: scope.propertyIds, tenantId: scope.tenantId }, filter.today)
      return {
        fileName: 'tenant-payment-behaviour',
        title: 'Tenant payment behaviour',
        subtitle: `As of ${filter.today}. Score = 60% on-time rate + 25% delay + 15% arrears, over each tenant's last 12 settled or overdue rents.`,
        columns: [
          { key: 'fullName', header: 'Tenant', width: 2.2 },
          { key: 'reliabilityScore', header: 'Score', width: 0.8, kind: 'number' },
          { key: 'onTimeCount', header: 'On time', width: 0.9, kind: 'number' },
          { key: 'lateCount', header: 'Late', width: 0.8, kind: 'number' },
          { key: 'averageDelayDays', header: 'Avg delay (days)', width: 1.2, kind: 'number' },
          { key: 'consecutiveLate', header: 'Late in a row', width: 1.1, kind: 'number' },
          { key: 'totalPaid', header: 'Total paid', width: 1.4, kind: 'money' },
          { key: 'outstanding', header: 'Outstanding', width: 1.4, kind: 'money' },
          { key: 'labels', header: 'Assessment', width: 2.6 },
        ],
        rows: rows.map((r) => ({
          fullName: r.fullName,
          reliabilityScore: r.reliabilityScore,
          onTimeCount: r.onTimeCount,
          lateCount: r.lateCount,
          averageDelayDays: r.averageDelayDays,
          consecutiveLate: r.consecutiveLate,
          totalPaid: r.totalPaid,
          outstanding: r.outstanding,
          labels: r.labels.map((l) => BEHAVIOUR_LABELS[l]).join(', '),
        })),
      }
    }
  }
}
