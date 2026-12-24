import type { ObligationDto } from '@rental/shared'
import { describe, expect, it } from 'vitest'
import { buildRegister, cellFor } from '../src/lib/register'

const TODAY = '2026-12-23'
const rent = (over: Partial<ObligationDto> & { dueDate: string }): ObligationDto =>
  ({
    id: over.dueDate,
    leaseId: 'l1',
    tenant: { id: 't1', fullName: 'Ravi Kumar' },
    unit: { id: 'u1', name: 'Flat 101', unitNumber: '101' },
    property: { id: 'p1', name: 'Green Residency' },
    expectedAmount: '1000.00',
    paidAmount: '0.00',
    outstandingAmount: '1000.00',
    settledOn: null,
    status: 'UPCOMING',
    isOverdue: false,
    daysOverdue: 0,
    ...over,
  }) as ObligationDto
const paid = (dueDate: string, settledOn: string, late = false) => rent({ dueDate, settledOn, paidAmount: '1000.00', outstandingAmount: '0.00', status: late ? 'PAID_LATE' : 'PAID_ON_TIME' })
const overdue = (dueDate: string, over: Partial<ObligationDto> = {}) => rent({ dueDate, status: 'OVERDUE', isOverdue: true, daysOverdue: 10, ...over })

describe('one square of the register', () => {
  it('writes the date the money came in', () => {
    expect(cellFor([paid('2026-12-05', '2026-12-06')], TODAY)).toEqual({ kind: 'paid', on: '2026-12-06', late: false, count: 1 })
    expect(cellFor([paid('2026-12-05', '2026-12-19', true)], TODAY)).toMatchObject({ late: true })
  })

  it('shows only what is overdue, even when other weeks of the month are paid or still to come', () => {
    const cell = cellFor([paid('2026-12-03', '2026-12-03'), overdue('2026-12-10', { paidAmount: '400.10', outstandingAmount: '599.90' }), overdue('2026-12-17'), rent({ dueDate: '2026-12-24' })], TODAY)
    expect(cell).toEqual({ kind: 'overdue', amount: '1599.90', partPaid: true, obligationIds: ['2026-12-10', '2026-12-17'] })
  })

  it('tells rent within its grace period from rent that is overdue', () => {
    expect(cellFor([rent({ dueDate: '2026-12-22', status: 'PENDING' })], TODAY)).toEqual({ kind: 'due', amount: '1000.00', dueDate: '2026-12-22', obligationIds: ['2026-12-22'] })
    expect(cellFor([rent({ dueDate: TODAY, status: 'DUE_TODAY' })], TODAY)).toMatchObject({ kind: 'due' })
  })

  it('does not call a month paid while a rent in it is still to come', () => {
    expect(cellFor([paid('2026-12-17', '2026-12-17'), rent({ dueDate: '2026-12-24' })], TODAY)).toEqual({ kind: 'upcoming', dueDate: '2026-12-24', paid: 1, count: 2 })
  })

  it('leaves cancelled rent out and never shows waived rent as paid', () => {
    expect(cellFor([rent({ dueDate: '2026-12-05', status: 'CANCELLED' })], TODAY)).toBeNull()
    expect(cellFor([rent({ dueDate: '2026-12-05', status: 'WAIVED' })], TODAY)).toEqual({ kind: 'waived' })
  })
})

describe('the register', () => {
  const at = (leaseId: string, name: string, over: Partial<ObligationDto> & { dueDate: string }) => rent({ ...over, leaseId, unit: { id: name, name, unitNumber: name } })

  it('orders units as numbers and puts each rent under the month it fell due', () => {
    const rows = buildRegister([at('b', 'Room 10', { dueDate: '2026-12-05' }), at('a', 'Room 2', { dueDate: '2026-11-05' }), at('a', 'Room 2', { dueDate: '2026-12-05' })], [], TODAY)
    expect(rows.map((r) => r.unit.name)).toEqual(['Room 2', 'Room 10'])
    expect(Object.keys(rows[0]!.cells)).toEqual(['2026-11', '2026-12'])
  })

  it('counts arrears from before the first month shown, and keeps a former tenant who still owes', () => {
    const old = [at('a', 'Room 1', { ...overdue('2026-01-05') }), at('gone', 'Room 9', { ...overdue('2026-02-05') })]
    const rows = buildRegister([at('a', 'Room 1', { ...paid('2026-12-05', '2026-12-05') })], old, TODAY)
    expect(rows.map((r) => [r.leaseId, r.owes?.outstanding, Object.keys(r.cells).length])).toEqual([
      ['a', '1000.00', 1],
      ['gone', '1000.00', 0],
    ])
  })
})
