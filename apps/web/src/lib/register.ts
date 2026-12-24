import { fromMinor, toMinor, type ObligationDto } from '@rental/shared'
import { groupByLease, type LeaseDues } from './dues'

/**
 * The rent register: a row for each tenancy, a column for each month, and in the
 * square where they meet what a landlord would write there by hand. The date the
 * rent came in, or the sum still owed.
 */
export type RegisterCell =
  /** Everything due that month is settled. `on` is the last date money came in. */
  | { kind: 'paid'; on: string | null; late: boolean; count: number }
  /** Rent past its grace period. */
  | { kind: 'overdue'; amount: string; partPaid: boolean; obligationIds: string[] }
  /** Fallen due, still within grace. */
  | { kind: 'due'; amount: string; dueDate: string; obligationIds: string[] }
  /** Nothing is owed yet; `paid` of `count` rents are already settled. */
  | { kind: 'upcoming'; dueDate: string; paid: number; count: number }
  | { kind: 'waived' }

export interface RegisterRow {
  leaseId: string
  tenant: ObligationDto['tenant']
  unit: ObligationDto['unit']
  property: ObligationDto['property']
  cells: Record<string, RegisterCell>
  /** Everything overdue on the lease, including from before the first month shown. */
  owes: LeaseDues | null
}

const sum = (rents: ObligationDto[]) => fromMinor(rents.reduce((total, o) => total + toMinor(o.outstandingAmount), 0))
const ids = (rents: ObligationDto[]) => rents.map((o) => o.id)

/** What to write for one tenancy in one month. The most urgent thing wins: a weekly tenant can have several rents in a month. */
export function cellFor(rents: ObligationDto[], today: string): RegisterCell | null {
  const live = rents.filter((o) => o.status !== 'CANCELLED').sort((a, b) => a.dueDate.localeCompare(b.dueDate))
  if (live.length === 0) return null

  const overdue = live.filter((o) => o.isOverdue)
  if (overdue.length > 0) return { kind: 'overdue', amount: sum(overdue), partPaid: overdue.some((o) => toMinor(o.paidAmount) > 0), obligationIds: ids(overdue) }

  const open = live.filter((o) => o.status !== 'WAIVED' && toMinor(o.outstandingAmount) > 0)
  const due = open.filter((o) => o.dueDate <= today)
  if (due.length > 0) return { kind: 'due', amount: sum(due), dueDate: due[0]!.dueDate, obligationIds: ids(due) }
  if (open.length > 0) return { kind: 'upcoming', dueDate: open[0]!.dueDate, paid: live.length - open.length, count: live.length }

  const paid = live.filter((o) => o.status !== 'WAIVED')
  if (paid.length === 0) return { kind: 'waived' }
  const dates = paid.flatMap((o) => (o.settledOn ? [o.settledOn] : [])).sort()
  return { kind: 'paid', on: dates.at(-1) ?? null, late: paid.some((o) => o.status === 'PAID_LATE'), count: paid.length }
}

/** Rows in the order of the building, property by property and unit by unit, so a tenant is always found in the same place. */
export function buildRegister(rents: ObligationDto[], overdue: ObligationDto[], today: string): RegisterRow[] {
  const owes = new Map(groupByLease(overdue).map((g) => [g.leaseId, g]))
  const byLease = new Map<string, ObligationDto[]>()
  for (const o of rents) byLease.set(o.leaseId, [...(byLease.get(o.leaseId) ?? []), o])

  const rows: RegisterRow[] = [...byLease.entries()].map(([leaseId, list]) => {
    const byMonth = new Map<string, ObligationDto[]>()
    for (const o of list) byMonth.set(o.dueDate.slice(0, 7), [...(byMonth.get(o.dueDate.slice(0, 7)) ?? []), o])
    const cells: Record<string, RegisterCell> = {}
    for (const [month, inMonth] of byMonth) {
      const cell = cellFor(inMonth, today)
      if (cell) cells[month] = cell
    }
    const { tenant, unit, property } = list[0]!
    return { leaseId, tenant, unit, property, cells, owes: owes.get(leaseId) ?? null }
  })
  // Someone who left long ago may still owe: they stay in the book until it is settled.
  for (const [leaseId, g] of owes) if (!byLease.has(leaseId)) rows.push({ leaseId, tenant: g.tenant, unit: g.unit, property: g.property, cells: {}, owes: g })

  const by = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })
  return rows
    .filter((row) => row.owes !== null || Object.keys(row.cells).length > 0)
    .sort((a, b) => by(a.property.name, b.property.name) || by(a.unit.name, b.unit.name) || by(a.tenant.fullName, b.tenant.fullName))
}
