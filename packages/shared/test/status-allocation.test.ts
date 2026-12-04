import { describe, expect, it } from 'vitest'
import { allocateOldestFirst, settle } from '../src/allocation'
import { DATE_PRESETS, monthsInRange, resolveDateRange } from '../src/date-range'
import { fromMinor, toMinor } from '../src/money'
import { computeObligationStatus, type StatusInput } from '../src/obligation-status'

const RENT = toMinor('10000')

const obligation = (overrides: Partial<StatusInput> = {}): StatusInput => ({
  dueDate: '2026-11-05',
  graceDays: 0,
  expectedMinor: RENT,
  paidMinor: 0,
  settledOn: null,
  override: null,
  ...overrides,
})

describe('status of an unpaid obligation, by date', () => {
  it.each([
    ['2026-11-01', 'UPCOMING'],
    ['2026-11-04', 'UPCOMING'],
    ['2026-11-05', 'DUE_TODAY'],
    ['2026-11-06', 'OVERDUE'],
    ['2027-03-01', 'OVERDUE'],
  ])('no grace period: on %s it is %s', (today, status) => {
    expect(computeObligationStatus(obligation(), today).status).toBe(status)
  })

  it.each([
    ['2026-11-04', 'UPCOMING', false],
    ['2026-11-05', 'DUE_TODAY', false],
    ['2026-11-06', 'PENDING', false],
    ['2026-11-08', 'PENDING', false], // last day of grace
    ['2026-11-09', 'OVERDUE', true],
    ['2026-11-12', 'OVERDUE', true],
  ])('3 days grace: on %s it is %s', (today, status, isOverdue) => {
    const result = computeObligationStatus(obligation({ graceDays: 3 }), today)
    expect(result.status).toBe(status)
    expect(result.isOverdue).toBe(isOverdue)
    expect(result.graceEndDate).toBe('2026-11-08')
  })

  it('counts days overdue from the end of grace', () => {
    expect(computeObligationStatus(obligation({ graceDays: 3 }), '2026-11-12').daysOverdue).toBe(4)
    expect(computeObligationStatus(obligation({ graceDays: 3 }), '2026-11-08').daysOverdue).toBe(0)
    expect(computeObligationStatus(obligation(), '2026-11-06').daysOverdue).toBe(1)
  })

  it('reports the full amount outstanding', () => {
    expect(computeObligationStatus(obligation(), '2026-11-01').outstandingMinor).toBe(RENT)
  })
})

describe('paid obligations', () => {
  it("the brief's example: due 5 Nov, 3 days grace, paid 12 Nov → Paid Late, 4 days beyond grace", () => {
    const result = computeObligationStatus(obligation({ graceDays: 3, paidMinor: RENT, settledOn: '2026-11-12' }), '2026-11-20')
    expect(result).toMatchObject({
      status: 'PAID_LATE',
      graceEndDate: '2026-11-08',
      lateDays: 7,
      lateDaysBeyondGrace: 4,
      outstandingMinor: 0,
      isOverdue: false,
    })
  })

  it('stays Paid Late however much later it is looked at', () => {
    const late = obligation({ graceDays: 3, paidMinor: RENT, settledOn: '2026-11-12' })
    for (const today of ['2026-11-12', '2027-01-01', '2035-06-30']) {
      expect(computeObligationStatus(late, today).status).toBe('PAID_LATE')
    }
  })

  it.each([
    ['2026-11-01', 'PAID_ON_TIME', 0, 0, 4], // early
    ['2026-11-05', 'PAID_ON_TIME', 0, 0, 0], // on the due date
    ['2026-11-07', 'PAID_ON_TIME', 2, 0, 0], // after due, inside grace
    ['2026-11-08', 'PAID_ON_TIME', 3, 0, 0], // last day of grace
    ['2026-11-09', 'PAID_LATE', 4, 1, 0], // first day past grace
  ])('settled on %s → %s', (settledOn, status, lateDays, beyondGrace, daysEarly) => {
    const result = computeObligationStatus(obligation({ graceDays: 3, paidMinor: RENT, settledOn }), '2026-12-01')
    expect(result).toMatchObject({ status, lateDays, lateDaysBeyondGrace: beyondGrace, daysEarly })
  })

  it('with no grace period, one day late is late', () => {
    expect(computeObligationStatus(obligation({ paidMinor: RENT, settledOn: '2026-11-06' }), '2026-11-06').status).toBe('PAID_LATE')
    expect(computeObligationStatus(obligation({ paidMinor: RENT, settledOn: '2026-11-05' }), '2026-11-06').status).toBe('PAID_ON_TIME')
  })
})

describe('partial payments', () => {
  it('a part-paid obligation is never treated as paid', () => {
    const result = computeObligationStatus(obligation({ paidMinor: toMinor('9999.99') }), '2026-11-05')
    expect(result.status).toBe('PARTIALLY_PAID')
    expect(result.outstandingMinor).toBe(1)
  })

  it('keeps the outstanding balance and flags overdue once grace has passed', () => {
    const partial = obligation({ graceDays: 3, paidMinor: toMinor('5000') })
    const within = computeObligationStatus(partial, '2026-11-08')
    const past = computeObligationStatus(partial, '2026-11-10')
    expect(within).toMatchObject({ status: 'PARTIALLY_PAID', isOverdue: false, outstandingMinor: toMinor('5000') })
    expect(past).toMatchObject({ status: 'PARTIALLY_PAID', isOverdue: true, daysOverdue: 2, outstandingMinor: toMinor('5000') })
  })

  it("the brief's example: 5,000 + 3,000 + 2,000 against 10,000", () => {
    const facts = [
      { amountMinor: toMinor('5000'), paymentDate: '2026-11-05' },
      { amountMinor: toMinor('3000'), paymentDate: '2026-11-10' },
      { amountMinor: toMinor('2000'), paymentDate: '2026-11-15' },
    ]
    const statusAfter = (count: number, today: string) => {
      const { paidMinor, settledOn } = settle(RENT, facts.slice(0, count))
      return { ...computeObligationStatus(obligation({ paidMinor, settledOn }), today), paidMinor, settledOn }
    }

    expect(statusAfter(1, '2026-11-05')).toMatchObject({ status: 'PARTIALLY_PAID', outstandingMinor: toMinor('5000'), settledOn: null })
    expect(statusAfter(2, '2026-11-10')).toMatchObject({ status: 'PARTIALLY_PAID', outstandingMinor: toMinor('2000'), settledOn: null })

    const final = statusAfter(3, '2026-11-15')
    expect(fromMinor(final.paidMinor)).toBe('10000.00')
    expect(final.outstandingMinor).toBe(0)
    expect(final.settledOn).toBe('2026-11-15')
    // Due on the 5th with no grace, completed on the 15th.
    expect(final).toMatchObject({ status: 'PAID_LATE', lateDays: 10 })
  })

  it('the same three payments count as on time when the grace period covers them', () => {
    const { paidMinor, settledOn } = settle(RENT, [
      { amountMinor: toMinor('5000'), paymentDate: '2026-11-05' },
      { amountMinor: toMinor('3000'), paymentDate: '2026-11-10' },
      { amountMinor: toMinor('2000'), paymentDate: '2026-11-15' },
    ])
    expect(computeObligationStatus(obligation({ graceDays: 10, paidMinor, settledOn }), '2026-11-20').status).toBe('PAID_ON_TIME')
  })
})

describe('waived and cancelled', () => {
  it('override everything else and owe nothing', () => {
    for (const override of ['WAIVED', 'CANCELLED'] as const) {
      const result = computeObligationStatus(obligation({ override, paidMinor: toMinor('2000') }), '2027-01-01')
      expect(result.status).toBe(override)
      expect(result.outstandingMinor).toBe(0)
      expect(result.isOverdue).toBe(false)
    }
  })
})

describe('settlement date', () => {
  it('is the payment date on which the running total first covers the rent', () => {
    const result = settle(RENT, [
      { amountMinor: toMinor('4000'), paymentDate: '2026-11-03' },
      { amountMinor: toMinor('6000'), paymentDate: '2026-11-09' },
    ])
    expect(result).toEqual({ paidMinor: RENT, settledOn: '2026-11-09' })
  })

  it('goes by payment date, not the order the payments were entered', () => {
    // The owner back-enters an earlier cash payment after recording a later one.
    const result = settle(RENT, [
      { amountMinor: toMinor('6000'), paymentDate: '2026-11-09', sequence: 1 },
      { amountMinor: toMinor('4000'), paymentDate: '2026-11-03', sequence: 2 },
    ])
    expect(result.settledOn).toBe('2026-11-09')
  })

  it('is null while anything is outstanding, and after a reversal removes a payment', () => {
    const all = [
      { amountMinor: toMinor('5000'), paymentDate: '2026-11-05' },
      { amountMinor: toMinor('5000'), paymentDate: '2026-11-07' },
    ]
    expect(settle(RENT, all).settledOn).toBe('2026-11-07')
    // Reverse the second payment: only the first allocation is still live.
    expect(settle(RENT, all.slice(0, 1))).toEqual({ paidMinor: toMinor('5000'), settledOn: null })
    expect(settle(RENT, [])).toEqual({ paidMinor: 0, settledOn: null })
  })

  it('same-day payments are ordered by sequence', () => {
    const result = settle(RENT, [
      { amountMinor: toMinor('5000'), paymentDate: '2026-11-05', sequence: 2 },
      { amountMinor: toMinor('5000'), paymentDate: '2026-11-05', sequence: 1 },
    ])
    expect(result.settledOn).toBe('2026-11-05')
  })
})

describe('allocating a payment oldest-first', () => {
  const open = [
    { id: 'dec', dueDate: '2026-12-05', outstandingMinor: toMinor('10000') },
    { id: 'oct', dueDate: '2026-10-05', outstandingMinor: toMinor('4000') },
    { id: 'nov', dueDate: '2026-11-05', outstandingMinor: toMinor('10000') },
  ]

  it('clears the oldest dues first', () => {
    const result = allocateOldestFirst(toMinor('12000'), open)
    expect(result.allocations).toEqual([
      { obligationId: 'oct', amountMinor: toMinor('4000') },
      { obligationId: 'nov', amountMinor: toMinor('8000') },
    ])
    expect(result.unallocatedMinor).toBe(0)
  })

  it('never allocates more than an obligation has outstanding; the rest is credit', () => {
    const result = allocateOldestFirst(toMinor('30000'), open)
    expect(result.allocations.map((a) => a.amountMinor)).toEqual([toMinor('4000'), toMinor('10000'), toMinor('10000')])
    expect(fromMinor(result.unallocatedMinor)).toBe('6000.00')
  })

  it('allocations plus credit always equal the payment', () => {
    for (const amount of ['0.01', '3999.99', '4000', '4000.01', '14000', '24000', '99999.99']) {
      const minor = toMinor(amount)
      const result = allocateOldestFirst(minor, open)
      expect(result.allocations.reduce((s, a) => s + a.amountMinor, 0) + result.unallocatedMinor).toBe(minor)
      expect(result.allocations.every((a) => a.amountMinor > 0)).toBe(true)
    }
  })

  it('skips settled obligations and holds everything as credit when nothing is owed', () => {
    const result = allocateOldestFirst(toMinor('5000'), [{ id: 'paid', dueDate: '2026-10-05', outstandingMinor: 0 }])
    expect(result).toEqual({ allocations: [], unallocatedMinor: toMinor('5000') })
    expect(allocateOldestFirst(toMinor('5000'), []).unallocatedMinor).toBe(toMinor('5000'))
  })

  it('rejects a negative or fractional amount', () => {
    expect(() => allocateOldestFirst(-1, open)).toThrow(RangeError)
    expect(() => allocateOldestFirst(10.5, open)).toThrow(RangeError)
  })
})

describe('date presets', () => {
  const today = '2026-11-15' // a Sunday

  it.each([
    ['today', '2026-11-15', '2026-11-15'],
    ['this_week', '2026-11-09', '2026-11-15'], // Monday to Sunday
    ['this_month', '2026-11-01', '2026-11-30'],
    ['last_month', '2026-10-01', '2026-10-31'],
    ['this_year', '2026-01-01', '2026-12-31'],
  ] as const)('%s → %s to %s', (preset, from, to) => {
    expect(resolveDateRange(preset, today)).toEqual({ from, to })
  })

  it('a week starts on Monday whichever day today is', () => {
    expect(resolveDateRange('this_week', '2026-11-09')).toEqual({ from: '2026-11-09', to: '2026-11-15' })
    expect(resolveDateRange('this_week', '2026-11-11')).toEqual({ from: '2026-11-09', to: '2026-11-15' })
  })

  it('last month works across a year end and from a 31st', () => {
    expect(resolveDateRange('last_month', '2027-01-10')).toEqual({ from: '2026-12-01', to: '2026-12-31' })
    expect(resolveDateRange('last_month', '2026-03-31')).toEqual({ from: '2026-02-01', to: '2026-02-28' })
    expect(resolveDateRange('last_month', '2024-03-31')).toEqual({ from: '2024-02-01', to: '2024-02-29' })
  })

  it('custom needs both ends', () => {
    expect(resolveDateRange('custom', today, { from: '2026-04-01', to: '2026-09-30' })).toEqual({ from: '2026-04-01', to: '2026-09-30' })
    expect(() => resolveDateRange('custom', today, { from: '2026-04-01' })).toThrow(RangeError)
  })

  it('lists the months a range touches', () => {
    expect(monthsInRange({ from: '2026-11-15', to: '2027-02-03' })).toEqual(['2026-11', '2026-12', '2027-01', '2027-02'])
    expect(monthsInRange({ from: '2026-11-15', to: '2026-11-15' })).toEqual(['2026-11'])
    expect(DATE_PRESETS).toContain('custom')
  })
})
