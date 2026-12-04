import { describe, expect, it } from 'vitest'
import { addDays } from '../src/local-date'
import { fromMinor, toMinor } from '../src/money'
import {
  cycleIndexContaining,
  cycleStartAt,
  frequencyToInterval,
  planObligations,
  rentForPeriod,
  type PlanInput,
  type ScheduleTerms,
} from '../src/schedule'

const RENT = toMinor('10000.00')

const monthly = (anchor: string, firstDue: string, extra: Partial<ScheduleTerms> = {}): ScheduleTerms => ({
  intervalUnit: 'MONTH',
  intervalCount: 1,
  cycleAnchorDate: anchor,
  firstDueDate: firstDue,
  effectiveFrom: anchor,
  ...extra,
})

const plan = (input: Partial<PlanInput> & Pick<PlanInput, 'leaseStart' | 'schedules' | 'through'>) =>
  planObligations({ revisions: [{ id: 'r0', effectiveDate: input.leaseStart, amountMinor: RENT }], ...input })

/** Compact view for assertions: "start..end due amount". */
const rows = (list: ReturnType<typeof planObligations>) =>
  list.map((o) => `${o.periodStart}..${o.periodEnd} due ${o.dueDate} ${fromMinor(o.expectedMinor)}${o.isProrated ? ' (prorated)' : ''}`)

/** Every day of the tenancy belongs to exactly one period. */
function expectContiguous(list: ReturnType<typeof planObligations>) {
  for (let i = 1; i < list.length; i++) {
    expect(list[i]!.periodStart).toBe(addDays(list[i - 1]!.periodEnd, 1))
  }
  expect(new Set(list.map((o) => o.periodStart)).size).toBe(list.length)
}

describe('monthly rent', () => {
  it('bills each calendar month and keeps the due day', () => {
    const result = plan({ leaseStart: '2026-11-01', schedules: [monthly('2026-11-01', '2026-11-05')], through: '2027-02-28' })
    expect(rows(result)).toEqual([
      '2026-11-01..2026-11-30 due 2026-11-05 10000.00',
      '2026-12-01..2026-12-31 due 2026-12-05 10000.00',
      '2027-01-01..2027-01-31 due 2027-01-05 10000.00',
      '2027-02-01..2027-02-28 due 2027-02-05 10000.00',
    ])
    expectContiguous(result)
  })

  it('a mid-month start bills month-to-month from that day', () => {
    const result = plan({ leaseStart: '2026-11-17', schedules: [monthly('2026-11-17', '2026-11-17')], through: '2027-01-31' })
    expect(rows(result)).toEqual([
      '2026-11-17..2026-12-16 due 2026-11-17 10000.00',
      '2026-12-17..2027-01-16 due 2026-12-17 10000.00',
      '2027-01-17..2027-02-16 due 2027-01-17 10000.00',
    ])
  })

  it('supports rent in arrears: due after the period it covers', () => {
    const result = plan({ leaseStart: '2026-11-01', schedules: [monthly('2026-11-01', '2026-12-01')], through: '2026-12-31' })
    expect(rows(result)).toEqual([
      '2026-11-01..2026-11-30 due 2026-12-01 10000.00',
      '2026-12-01..2026-12-31 due 2027-01-01 10000.00',
    ])
  })

  it('supports rent due before the period starts, but never before the tenancy', () => {
    // Rent for each month is due on the 25th of the month before.
    const result = plan({ leaseStart: '2026-12-01', schedules: [monthly('2026-12-01', '2026-11-25')], through: '2027-02-01' })
    expect(result.map((o) => o.dueDate)).toEqual(['2026-12-01', '2026-12-25', '2027-01-25'])
  })
})

describe('month-end handling', () => {
  it('a lease starting on the 31st follows each month end and returns to the 31st', () => {
    const result = plan({ leaseStart: '2026-01-31', schedules: [monthly('2026-01-31', '2026-01-31')], through: '2026-06-30' })
    expect(result.map((o) => o.periodStart)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30'])
    expect(result.map((o) => o.dueDate)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30'])
    expect(result.every((o) => o.expectedMinor === RENT && !o.isProrated)).toBe(true)
    expectContiguous(result)
  })

  it('uses 29 February in a leap year', () => {
    const result = plan({ leaseStart: '2024-01-31', schedules: [monthly('2024-01-31', '2024-01-31')], through: '2024-03-31' })
    expect(result.map((o) => o.periodStart)).toEqual(['2024-01-31', '2024-02-29', '2024-03-31'])
    expect(result[0]!.periodEnd).toBe('2024-02-28')
    expect(result[1]!.periodEnd).toBe('2024-03-30')
  })

  it('a due date on the 30th clamps in February and recovers in March', () => {
    const result = plan({ leaseStart: '2025-12-01', schedules: [monthly('2025-12-01', '2025-12-30')], through: '2026-04-01' })
    expect(result.map((o) => o.dueDate)).toEqual(['2025-12-30', '2026-01-30', '2026-02-28', '2026-03-30', '2026-04-30'])
  })

  it('February periods are full periods, not prorated, whatever their length', () => {
    for (const year of [2024, 2025]) {
      const result = plan({ leaseStart: `${year}-01-01`, schedules: [monthly(`${year}-01-01`, `${year}-01-01`)], through: `${year}-03-01` })
      const feb = result[1]!
      expect(feb.billedDays).toBe(year === 2024 ? 29 : 28)
      expect(feb.isProrated).toBe(false)
      expect(feb.expectedMinor).toBe(RENT)
    }
  })

  it('stays aligned over ten years without drifting', () => {
    const result = plan({ leaseStart: '2020-01-31', schedules: [monthly('2020-01-31', '2020-01-31')], through: '2030-01-31' })
    expect(result).toHaveLength(121)
    expect(result.at(-1)!.periodStart).toBe('2030-01-31')
    expect(result.filter((o) => o.periodStart.endsWith('-31'))).toHaveLength(71) // every 31-day month
    expectContiguous(result)
  })
})

describe('weekly rent', () => {
  const weekly: ScheduleTerms = { intervalUnit: 'WEEK', intervalCount: 1, cycleAnchorDate: '2026-11-02', firstDueDate: '2026-11-02', effectiveFrom: '2026-11-02' }

  it('bills seven-day periods on the same weekday', () => {
    const result = plan({ leaseStart: '2026-11-02', schedules: [weekly], through: '2026-11-30', revisions: [{ effectiveDate: '2026-11-02', amountMinor: toMinor('2500') }] })
    expect(rows(result)).toEqual([
      '2026-11-02..2026-11-08 due 2026-11-02 2500.00',
      '2026-11-09..2026-11-15 due 2026-11-09 2500.00',
      '2026-11-16..2026-11-22 due 2026-11-16 2500.00',
      '2026-11-23..2026-11-29 due 2026-11-23 2500.00',
      '2026-11-30..2026-12-06 due 2026-11-30 2500.00',
    ])
  })

  it('runs straight across a year end and a leap day', () => {
    const result = plan({ leaseStart: '2023-12-25', schedules: [{ ...weekly, cycleAnchorDate: '2023-12-25', firstDueDate: '2023-12-25', effectiveFrom: '2023-12-25' }], through: '2024-03-10' })
    expect(result).toHaveLength(11)
    expect(result.every((o) => o.billedDays === 7)).toBe(true)
    expect(result.some((o) => o.periodStart <= '2024-02-29' && o.periodEnd >= '2024-02-29')).toBe(true)
    expectContiguous(result)
  })

  it('fortnightly is a two-week interval', () => {
    const result = plan({ leaseStart: '2026-11-02', schedules: [{ ...weekly, intervalCount: 2 }], through: '2026-12-13' })
    expect(result.map((o) => o.periodStart)).toEqual(['2026-11-02', '2026-11-16', '2026-11-30'])
    expect(result.every((o) => o.billedDays === 14)).toBe(true)
  })
})

describe('every-15-days and custom intervals', () => {
  it('bills exact 15-day periods regardless of month length', () => {
    const terms = { ...frequencyToInterval('EVERY_15_DAYS'), cycleAnchorDate: '2026-01-01', firstDueDate: '2026-01-01', effectiveFrom: '2026-01-01' }
    const result = plan({ leaseStart: '2026-01-01', schedules: [terms], through: '2026-03-10' })
    expect(result.map((o) => o.periodStart)).toEqual(['2026-01-01', '2026-01-16', '2026-01-31', '2026-02-15', '2026-03-02'])
    expect(result.every((o) => o.billedDays === 15 && !o.isProrated)).toBe(true)
    expectContiguous(result)
  })

  it('a custom 10-day interval', () => {
    const terms: ScheduleTerms = { intervalUnit: 'DAY', intervalCount: 10, cycleAnchorDate: '2026-11-01', firstDueDate: '2026-11-03', effectiveFrom: '2026-11-01' }
    const result = plan({ leaseStart: '2026-11-01', schedules: [terms], through: '2026-11-30' })
    expect(rows(result)).toEqual([
      '2026-11-01..2026-11-10 due 2026-11-03 10000.00',
      '2026-11-11..2026-11-20 due 2026-11-13 10000.00',
      '2026-11-21..2026-11-30 due 2026-11-23 10000.00',
    ])
  })

  it('a quarterly interval', () => {
    const terms: ScheduleTerms = { intervalUnit: 'MONTH', intervalCount: 3, cycleAnchorDate: '2026-01-01', firstDueDate: '2026-01-10', effectiveFrom: '2026-01-01' }
    const result = plan({ leaseStart: '2026-01-01', schedules: [terms], through: '2026-12-31' })
    expect(rows(result)).toEqual([
      '2026-01-01..2026-03-31 due 2026-01-10 10000.00',
      '2026-04-01..2026-06-30 due 2026-04-10 10000.00',
      '2026-07-01..2026-09-30 due 2026-07-10 10000.00',
      '2026-10-01..2026-12-31 due 2026-10-10 10000.00',
    ])
  })

  it('maps named frequencies to intervals', () => {
    expect(frequencyToInterval('WEEKLY')).toEqual({ intervalUnit: 'WEEK', intervalCount: 1 })
    expect(frequencyToInterval('EVERY_15_DAYS')).toEqual({ intervalUnit: 'DAY', intervalCount: 15 })
    expect(frequencyToInterval('MONTHLY')).toEqual({ intervalUnit: 'MONTH', intervalCount: 1 })
    expect(frequencyToInterval('CUSTOM', { intervalUnit: 'DAY', intervalCount: 45 })).toEqual({ intervalUnit: 'DAY', intervalCount: 45 })
    expect(() => frequencyToInterval('CUSTOM')).toThrow(RangeError)
  })
})

describe('partial billing periods', () => {
  it('prorates the first period when the tenant moves in mid-cycle', () => {
    // Moves in 17 Nov; cycles run from the 1st; rent due on the 5th.
    const result = plan({ leaseStart: '2026-11-17', schedules: [monthly('2026-12-01', '2026-12-05', { effectiveFrom: '2026-11-17' })], through: '2027-01-31' })
    expect(rows(result)).toEqual([
      // 14 of November's 30 days. Due on move-in, since 5 Nov is before the tenancy began.
      '2026-11-17..2026-11-30 due 2026-11-17 4666.67 (prorated)',
      '2026-12-01..2026-12-31 due 2026-12-05 10000.00',
      '2027-01-01..2027-01-31 due 2027-01-05 10000.00',
    ])
    expect(result[0]).toMatchObject({ billedDays: 14, fullPeriodDays: 30 })
    expectContiguous(result)
  })

  it('gives the same result whether the anchor is before or after the start', () => {
    const anchorAfter = plan({ leaseStart: '2026-11-17', schedules: [monthly('2026-12-01', '2026-12-05', { effectiveFrom: '2026-11-17' })], through: '2027-01-31' })
    const anchorBefore = plan({ leaseStart: '2026-11-17', schedules: [monthly('2026-11-01', '2026-11-05', { effectiveFrom: '2026-11-17' })], through: '2027-01-31' })
    expect(rows(anchorBefore)).toEqual(rows(anchorAfter))
  })

  it('prorates the last period when the lease ends mid-cycle', () => {
    const result = plan({ leaseStart: '2026-11-01', leaseEnd: '2027-01-15', schedules: [monthly('2026-11-01', '2026-11-05')], through: '2027-12-31' })
    expect(rows(result)).toEqual([
      '2026-11-01..2026-11-30 due 2026-11-05 10000.00',
      '2026-12-01..2026-12-31 due 2026-12-05 10000.00',
      '2027-01-01..2027-01-15 due 2027-01-05 4838.71 (prorated)', // 15 of 31 days
    ])
  })

  it('prorates February by its real length', () => {
    const leap = plan({ leaseStart: '2024-02-10', schedules: [monthly('2024-02-01', '2024-02-05', { effectiveFrom: '2024-02-10' })], through: '2024-02-10' })
    expect(rows(leap)).toEqual(['2024-02-10..2024-02-29 due 2024-02-10 6896.55 (prorated)']) // 20 of 29

    const normal = plan({ leaseStart: '2025-02-10', schedules: [monthly('2025-02-01', '2025-02-05', { effectiveFrom: '2025-02-10' })], through: '2025-02-10' })
    expect(rows(normal)).toEqual(['2025-02-10..2025-02-28 due 2025-02-10 6785.71 (prorated)']) // 19 of 28
  })

  it('a tenancy shorter than one cycle is a single prorated period', () => {
    const result = plan({ leaseStart: '2026-11-10', leaseEnd: '2026-11-19', schedules: [monthly('2026-11-01', '2026-11-05', { effectiveFrom: '2026-11-10' })], through: '2027-01-01' })
    expect(rows(result)).toEqual(['2026-11-10..2026-11-19 due 2026-11-10 3333.33 (prorated)']) // 10 of 30
  })

  it('a one-day tenancy bills one day', () => {
    const result = plan({ leaseStart: '2026-11-10', leaseEnd: '2026-11-10', schedules: [monthly('2026-11-01', '2026-11-05', { effectiveFrom: '2026-11-10' })], through: '2027-01-01' })
    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({ billedDays: 1, expectedMinor: 33_333 })
  })

  it('prorates a partial week', () => {
    const terms: ScheduleTerms = { intervalUnit: 'WEEK', intervalCount: 1, cycleAnchorDate: '2026-11-02', firstDueDate: '2026-11-02', effectiveFrom: '2026-11-05' }
    const result = plan({ leaseStart: '2026-11-05', schedules: [terms], through: '2026-11-09', revisions: [{ effectiveDate: '2026-11-05', amountMinor: toMinor('7000') }] })
    expect(rows(result)).toEqual([
      '2026-11-05..2026-11-08 due 2026-11-05 4000.00 (prorated)', // 4 of 7 days
      '2026-11-09..2026-11-15 due 2026-11-09 7000.00',
    ])
  })
})

describe('rent revisions', () => {
  const revisions = [
    { id: 'r0', effectiveDate: '2026-11-01', amountMinor: toMinor('10000') },
    { id: 'r1', effectiveDate: '2027-01-01', amountMinor: toMinor('11000') },
  ]

  it('applies the new rent only from its effective date', () => {
    const result = plan({ leaseStart: '2026-11-01', schedules: [monthly('2026-11-01', '2026-11-05')], through: '2027-02-28', revisions })
    expect(result.map((o) => [o.periodStart, fromMinor(o.expectedMinor), o.revisionId])).toEqual([
      ['2026-11-01', '10000.00', 'r0'],
      ['2026-12-01', '10000.00', 'r0'],
      ['2027-01-01', '11000.00', 'r1'],
      ['2027-02-01', '11000.00', 'r1'],
    ])
  })

  it('adding a future revision does not change earlier periods', () => {
    const schedules = [monthly('2026-11-01', '2026-11-05')]
    const before = plan({ leaseStart: '2026-11-01', schedules, through: '2026-12-31', revisions: [revisions[0]!] })
    const after = plan({ leaseStart: '2026-11-01', schedules, through: '2026-12-31', revisions })
    expect(after).toEqual(before)
  })

  it('blends by days when a revision starts mid-period', () => {
    const midMonth = [revisions[0]!, { id: 'r1', effectiveDate: '2027-01-16', amountMinor: toMinor('11000') }]
    const result = plan({ leaseStart: '2026-11-01', schedules: [monthly('2026-11-01', '2026-11-05')], through: '2027-02-28', revisions: midMonth })
    // January: 15 days at 10,000 and 16 days at 11,000, over 31 days.
    expect(fromMinor(result[2]!.expectedMinor)).toBe('10516.13')
    expect(result[2]!.revisionId).toBe('r0') // priced from the rate in force on the 1st
    expect(fromMinor(result[3]!.expectedMinor)).toBe('11000.00')
  })

  it('handles several scheduled increases', () => {
    const stepped = [
      { id: 'a', effectiveDate: '2026-01-01', amountMinor: toMinor('10000') },
      { id: 'b', effectiveDate: '2026-04-01', amountMinor: toMinor('10500') },
      { id: 'c', effectiveDate: '2026-07-01', amountMinor: toMinor('11000') },
    ]
    const result = plan({ leaseStart: '2026-01-01', schedules: [monthly('2026-01-01', '2026-01-05')], through: '2026-08-31', revisions: stepped })
    expect(result.map((o) => fromMinor(o.expectedMinor))).toEqual([
      '10000.00', '10000.00', '10000.00', '10500.00', '10500.00', '10500.00', '11000.00', '11000.00',
    ])
  })

  it('order of the revision list does not matter', () => {
    const schedules = [monthly('2026-11-01', '2026-11-05')]
    const a = plan({ leaseStart: '2026-11-01', schedules, through: '2027-02-28', revisions })
    const b = plan({ leaseStart: '2026-11-01', schedules, through: '2027-02-28', revisions: [...revisions].reverse() })
    expect(b).toEqual(a)
  })

  it('rentForPeriod needs at least one revision', () => {
    expect(() => rentForPeriod([], '2026-11-01', '2026-11-30', 30)).toThrow(RangeError)
  })
})

describe('generation is deterministic and never duplicates', () => {
  const input = { leaseStart: '2026-11-17', schedules: [monthly('2026-12-01', '2026-12-05', { effectiveFrom: '2026-11-17' })] }

  it('the same input always gives the same output', () => {
    expect(plan({ ...input, through: '2027-06-30' })).toEqual(plan({ ...input, through: '2027-06-30' }))
  })

  it('extending the horizon only appends: earlier obligations are unchanged', () => {
    const short = plan({ ...input, through: '2027-01-31' })
    const long = plan({ ...input, through: '2027-06-30' })
    expect(long.slice(0, short.length)).toEqual(short)
    expect(long.length).toBeGreaterThan(short.length)
  })

  it('no two periods share a start date and none overlap', () => {
    expectContiguous(plan({ ...input, through: '2030-12-31' }))
  })

  it('includes the period in progress on the horizon date, and nothing after', () => {
    const result = plan({ leaseStart: '2026-11-01', schedules: [monthly('2026-11-01', '2026-11-05')], through: '2026-12-15' })
    expect(result.map((o) => o.periodStart)).toEqual(['2026-11-01', '2026-12-01'])
  })

  it('returns nothing before the lease starts or for an inverted lease', () => {
    expect(plan({ leaseStart: '2026-11-01', schedules: [monthly('2026-11-01', '2026-11-05')], through: '2026-10-31' })).toEqual([])
    expect(plan({ leaseStart: '2026-11-01', leaseEnd: '2026-10-01', schedules: [monthly('2026-11-01', '2026-11-05')], through: '2027-01-01' })).toEqual([])
  })

  it('stops at the safety limit', () => {
    const daily: ScheduleTerms = { intervalUnit: 'DAY', intervalCount: 1, cycleAnchorDate: '2020-01-01', firstDueDate: '2020-01-01', effectiveFrom: '2020-01-01' }
    expect(plan({ leaseStart: '2020-01-01', schedules: [daily], through: '2030-01-01', maxPeriods: 50 })).toHaveLength(50)
  })
})

describe('changing the schedule', () => {
  it('bills the old cadence up to the change and the new one after, with no gap or overlap', () => {
    const result = plan({
      leaseStart: '2026-11-01',
      through: '2027-01-21',
      schedules: [
        monthly('2026-11-01', '2026-11-05', { id: 'monthly', effectiveTo: '2026-12-31' }),
        { id: 'weekly', intervalUnit: 'WEEK', intervalCount: 1, cycleAnchorDate: '2027-01-01', firstDueDate: '2027-01-01', effectiveFrom: '2027-01-01' },
      ],
    })
    expect(result.map((o) => `${o.scheduleId} ${o.periodStart}..${o.periodEnd}`)).toEqual([
      'monthly 2026-11-01..2026-11-30',
      'monthly 2026-12-01..2026-12-31',
      'weekly 2027-01-01..2027-01-07',
      'weekly 2027-01-08..2027-01-14',
      'weekly 2027-01-15..2027-01-21',
    ])
    expectContiguous(result)
  })

  it('the earlier periods are identical to what the old schedule alone produced', () => {
    const before = plan({ leaseStart: '2026-11-01', through: '2026-12-31', schedules: [monthly('2026-11-01', '2026-11-05', { id: 'monthly' })] })
    const after = plan({
      leaseStart: '2026-11-01',
      through: '2026-12-31',
      schedules: [
        monthly('2026-11-01', '2026-11-05', { id: 'monthly', effectiveTo: '2026-12-31' }),
        { id: 'weekly', intervalUnit: 'WEEK', intervalCount: 1, cycleAnchorDate: '2027-01-01', firstDueDate: '2027-01-01', effectiveFrom: '2027-01-01' },
      ],
    })
    expect(after).toEqual(before)
  })
})

describe('cycle arithmetic', () => {
  it('finds the cycle containing a date, including cycles before the anchor', () => {
    const cadence = { intervalUnit: 'MONTH' as const, intervalCount: 1, cycleAnchorDate: '2026-12-01' }
    expect(cycleIndexContaining(cadence, '2026-12-01')).toBe(0)
    expect(cycleIndexContaining(cadence, '2026-12-31')).toBe(0)
    expect(cycleIndexContaining(cadence, '2027-01-01')).toBe(1)
    expect(cycleIndexContaining(cadence, '2026-11-30')).toBe(-1)
    expect(cycleIndexContaining(cadence, '2026-11-01')).toBe(-1)
    expect(cycleIndexContaining(cadence, '2026-10-31')).toBe(-2)
    expect(cycleStartAt(cadence, -1)).toBe('2026-11-01')
  })

  it('handles a month-end anchor', () => {
    const cadence = { intervalUnit: 'MONTH' as const, intervalCount: 1, cycleAnchorDate: '2026-01-31' }
    expect(cycleIndexContaining(cadence, '2026-02-27')).toBe(0)
    expect(cycleIndexContaining(cadence, '2026-02-28')).toBe(1)
    expect(cycleIndexContaining(cadence, '2026-03-30')).toBe(1)
    expect(cycleIndexContaining(cadence, '2026-03-31')).toBe(2)
  })

  it('handles day-based cadences either side of the anchor', () => {
    const cadence = { intervalUnit: 'DAY' as const, intervalCount: 15, cycleAnchorDate: '2026-11-01' }
    expect(cycleIndexContaining(cadence, '2026-11-15')).toBe(0)
    expect(cycleIndexContaining(cadence, '2026-11-16')).toBe(1)
    expect(cycleIndexContaining(cadence, '2026-10-31')).toBe(-1)
    expect(cycleIndexContaining(cadence, '2026-10-17')).toBe(-1)
    expect(cycleIndexContaining(cadence, '2026-10-16')).toBe(-2)
  })
})
