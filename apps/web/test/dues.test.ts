import type { ObligationDto } from '@rental/shared'
import { expect, it } from 'vitest'
import { groupByLease } from '../src/lib/dues'

const due = (id: string, leaseId: string, outstandingAmount: string, daysOverdue: number) =>
  ({ id, leaseId, outstandingAmount, daysOverdue, tenant: { id: `t-${leaseId}`, fullName: leaseId }, unit: { name: 'Flat' }, property: { name: 'House' } }) as unknown as ObligationDto

it('adds up each lease exactly and puts the largest sum first', () => {
  const groups = groupByLease([due('a', 'small', '0.10', 90), due('b', 'big', '13000.00', 110), due('c', 'small', '0.20', 30), due('d', 'big', '28000.50', 80)])
  expect(groups.map((g) => [g.leaseId, g.outstanding, g.oldestDays, g.obligationIds])).toEqual([
    ['big', '41000.50', 110, ['b', 'd']],
    ['small', '0.30', 90, ['a', 'c']],
  ])
})

it('keeps two leases of the same tenant apart, since a payment belongs to one lease', () => {
  const one = due('a', 'l1', '100.00', 5)
  const two = { ...due('b', 'l2', '100.00', 9), tenant: one.tenant }
  expect(groupByLease([one, two]).map((g) => g.leaseId)).toEqual(['l2', 'l1'])
})

it('has nothing to say about no dues', () => {
  expect(groupByLease([])).toEqual([])
})
