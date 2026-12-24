import { fromMinor, toMinor, type ObligationDto } from '@rental/shared'

/** Everything one lease owes, as one line: a tenant three months behind is one conversation, not three. */
export interface LeaseDues {
  leaseId: string
  tenant: ObligationDto['tenant']
  unit: ObligationDto['unit']
  property: ObligationDto['property']
  obligationIds: string[]
  outstanding: string
  /** Days overdue of the oldest rent in the group. */
  oldestDays: number
}

/** Groups rents by lease, the largest sum owed first. */
export function groupByLease(obligations: ObligationDto[]): LeaseDues[] {
  const groups = new Map<string, { first: ObligationDto; ids: string[]; minor: number; oldestDays: number }>()
  for (const o of obligations) {
    const group = groups.get(o.leaseId) ?? { first: o, ids: [], minor: 0, oldestDays: 0 }
    group.ids.push(o.id)
    group.minor += toMinor(o.outstandingAmount)
    group.oldestDays = Math.max(group.oldestDays, o.daysOverdue)
    groups.set(o.leaseId, group)
  }
  return [...groups.entries()]
    .sort(([, a], [, b]) => b.minor - a.minor || b.oldestDays - a.oldestDays)
    .map(([leaseId, { first, ids, minor, oldestDays }]) => ({
      leaseId,
      tenant: first.tenant,
      unit: first.unit,
      property: first.property,
      obligationIds: ids,
      outstanding: fromMinor(minor),
      oldestDays,
    }))
}
