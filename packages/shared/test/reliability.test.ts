import { describe, expect, it } from 'vitest'
import { addDays, addMonths } from '../src/local-date'
import { toMinor } from '../src/money'
import { summariseBehaviour, type BehaviourObligation } from '../src/reliability'

const RENT = toMinor('10000')
const TODAY = '2026-11-20'

/**
 * A run of monthly obligations ending with the one due 5 Nov 2026.
 * Each entry is the number of days after its due date the rent was paid in full
 * (negative = early), or 'unpaid', or a part-payment amount.
 */
function history(pattern: (number | 'unpaid' | { paid: string })[], graceDays = 3): BehaviourObligation[] {
  return pattern.map((entry, i) => {
    const dueDate = addMonths('2026-11-05', i - (pattern.length - 1))
    if (entry === 'unpaid') return { dueDate, graceDays, expectedMinor: RENT, paidMinor: 0, settledOn: null, override: null }
    if (typeof entry === 'object') return { dueDate, graceDays, expectedMinor: RENT, paidMinor: toMinor(entry.paid), settledOn: null, override: null }
    return { dueDate, graceDays, expectedMinor: RENT, paidMinor: RENT, settledOn: addDays(dueDate, entry), override: null }
  })
}

describe('basic counts', () => {
  it('totals obligations, payments and balances', () => {
    const s = summariseBehaviour(history([0, 0, 5, 'unpaid']), TODAY)
    expect(s.totalObligations).toBe(4)
    expect(s.totalExpectedMinor).toBe(4 * RENT)
    expect(s.totalPaidMinor).toBe(3 * RENT)
    expect(s.outstandingMinor).toBe(RENT)
    expect(s.overdueMinor).toBe(RENT)
    expect(s.overdueCount).toBe(1)
  })

  it('counts on-time, late and early payments', () => {
    // grace 3: +2 is on time, +4 is late, −3 is early
    const s = summariseBehaviour(history([-3, 0, 2, 4, 10]), TODAY)
    expect(s).toMatchObject({ assessedCount: 5, onTimeCount: 3, lateCount: 2, earlyCount: 1 })
  })

  it('averages delay from the due date, counting early and on-time as zero', () => {
    const s = summariseBehaviour(history([-3, 0, 2, 4, 10]), TODAY)
    expect(s.averageDelayDays).toBe(3.2) // (0 + 0 + 2 + 4 + 10) / 5
  })

  it('counts consecutive late payments back from the most recent', () => {
    expect(summariseBehaviour(history([0, 0, 5, 6, 7]), TODAY).consecutiveLate).toBe(3)
    expect(summariseBehaviour(history([5, 6, 7, 0]), TODAY).consecutiveLate).toBe(0)
    expect(summariseBehaviour(history([5, 0, 6]), TODAY).consecutiveLate).toBe(1)
  })

  it('an unpaid obligation past grace is late; one still within grace is not yet assessed', () => {
    // Due 5 Nov, grace to the 8th.
    const overdue = summariseBehaviour(history([0, 0, 'unpaid']), '2026-11-09')
    expect(overdue).toMatchObject({ assessedCount: 3, lateCount: 1, overdueCount: 1 })

    const withinGrace = summariseBehaviour(history([0, 0, 'unpaid']), '2026-11-08')
    expect(withinGrace).toMatchObject({ assessedCount: 2, lateCount: 0, overdueCount: 0 })
    expect(withinGrace.outstandingMinor).toBe(RENT) // due, so it counts as outstanding
  })

  it('does not count an upcoming obligation as outstanding', () => {
    const s = summariseBehaviour(history([0, 0, 'unpaid']), '2026-11-01')
    expect(s.outstandingMinor).toBe(0)
    expect(s.overdueMinor).toBe(0)
  })

  it('a part-payment leaves the rest outstanding and overdue', () => {
    const s = summariseBehaviour(history([0, 0, { paid: '6000' }]), TODAY)
    expect(s.outstandingMinor).toBe(toMinor('4000'))
    expect(s.overdueMinor).toBe(toMinor('4000'))
    expect(s.totalPaidMinor).toBe(2 * RENT + toMinor('6000'))
    expect(s.lateCount).toBe(1)
  })

  it('ignores cancelled obligations and does not hold waived ones against the tenant', () => {
    const list = history([0, 0, 0])
    list.push({ dueDate: '2026-10-20', graceDays: 3, expectedMinor: RENT, paidMinor: 0, settledOn: null, override: 'CANCELLED' })
    list.push({ dueDate: '2026-10-25', graceDays: 3, expectedMinor: RENT, paidMinor: toMinor('2000'), settledOn: null, override: 'WAIVED' })
    const s = summariseBehaviour(list, TODAY)

    expect(s.totalObligations).toBe(4) // cancelled excluded
    expect(s.outstandingMinor).toBe(0)
    expect(s.assessedCount).toBe(3)
    expect(s.totalExpectedMinor).toBe(3 * RENT + toMinor('2000')) // a waiver expects only what was paid
    expect(s.reliabilityScore).toBe(100)
  })
})

describe('reliability score', () => {
  it('is 100 for a tenant who always pays on time', () => {
    const s = summariseBehaviour(history([0, 0, 0, 0, 0, 0]), TODAY)
    expect(s.reliabilityScore).toBe(100)
    expect(s.components).toEqual({ onTimeRate: 1, delay: 1, arrears: 1 })
    expect(s.labels).toEqual(['RELIABLE'])
  })

  it('is the documented weighted sum of its three components', () => {
    // 4 obligations, grace 3: paid +0, +0, +13 (10 beyond grace), +33 (30 beyond grace)
    const s = summariseBehaviour(history([0, 0, 13, 33]), TODAY)
    // on-time 2/4 = 0.5 · delay = 1 − mean(0,0,10,30)/30 = 1 − 10/30 = 0.667 · arrears = 1
    expect(s.components).toEqual({ onTimeRate: 0.5, delay: 0.667, arrears: 1 })
    expect(s.reliabilityScore).toBe(Math.round(100 * (0.6 * 0.5 + 0.25 * (2 / 3) + 0.15 * 1))) // 62
    expect(s.reliabilityScore).toBe(62)
  })

  it('caps the delay component at 30 days', () => {
    const s = summariseBehaviour(history([200, 200, 200]), '2027-12-01')
    expect(s.components).toEqual({ onTimeRate: 0, delay: 0, arrears: 1 })
    expect(s.reliabilityScore).toBe(15)
  })

  it('is 0 for a tenant who has never paid', () => {
    const s = summariseBehaviour(history(['unpaid', 'unpaid', 'unpaid']), '2027-06-01')
    expect(s.components).toEqual({ onTimeRate: 0, delay: 0, arrears: 0 })
    expect(s.reliabilityScore).toBe(0)
  })

  it('reduces the arrears component in proportion to what is overdue now', () => {
    // 4 assessed, one fully unpaid: 10,000 overdue of 40,000 expected → arrears 0.75
    const s = summariseBehaviour(history([0, 0, 0, 'unpaid']), '2026-11-10')
    expect(s.components?.arrears).toBe(0.75)
    expect(s.components?.onTimeRate).toBe(0.75)
  })

  it('is withheld when there is too little history', () => {
    const s = summariseBehaviour(history([0, 0]), TODAY)
    expect(s.reliabilityScore).toBeNull()
    expect(s.components).toBeNull()
    expect(s.labels).toEqual(['INSUFFICIENT_HISTORY'])
    // The raw facts are still reported.
    expect(s).toMatchObject({ assessedCount: 2, onTimeCount: 2 })
  })

  it('considers only the 12 most recent obligations', () => {
    // 6 terrible months long ago, then 12 perfect ones.
    const s = summariseBehaviour(history([40, 40, 40, 40, 40, 40, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), TODAY)
    expect(s.assessedCount).toBe(12)
    expect(s.reliabilityScore).toBe(100)
    expect(s.totalObligations).toBe(18)
  })

  it('is deterministic: same history, same day, same answer', () => {
    const list = history([0, 4, -2, 9, 'unpaid'])
    expect(summariseBehaviour(list, TODAY)).toEqual(summariseBehaviour(list, TODAY))
    expect(summariseBehaviour([...list].reverse(), TODAY)).toEqual(summariseBehaviour(list, TODAY))
  })

  it('always lies between 0 and 100', () => {
    const patterns: (number | 'unpaid')[][] = [
      [0, 0, 0],
      [-10, -10, -10],
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
      ['unpaid', 0, 'unpaid', 0],
      [60, 0, 60, 0, 60],
    ]
    for (const pattern of patterns) {
      const score = summariseBehaviour(history(pattern), '2027-02-01').reliabilityScore!
      expect(score).toBeGreaterThanOrEqual(0)
      expect(score).toBeLessThanOrEqual(100)
    }
  })
})

describe('behaviour labels', () => {
  it('consistently late: three late in a row', () => {
    expect(summariseBehaviour(history([0, 0, 0, 0, 0, 0, 0, 5, 6, 7]), TODAY).labels).toContain('CONSISTENTLY_LATE')
  })

  it('consistently late: half or more of the last six', () => {
    expect(summariseBehaviour(history([5, 0, 6, 0, 7, 0]), TODAY).labels).toContain('CONSISTENTLY_LATE')
    expect(summariseBehaviour(history([5, 0, 0, 0, 7, 0]), TODAY).labels).not.toContain('CONSISTENTLY_LATE')
  })

  it('repeated outstanding: two or more obligations overdue right now', () => {
    expect(summariseBehaviour(history([0, 0, 'unpaid', 'unpaid']), TODAY).labels).toContain('REPEATED_OUTSTANDING')
    expect(summariseBehaviour(history([0, 0, 0, 'unpaid']), TODAY).labels).not.toContain('REPEATED_OUTSTANDING')
  })

  it('pays early: at least 70% settled before the due date', () => {
    expect(summariseBehaviour(history([-2, -1, -5, -3, 0]), TODAY).labels).toContain('PAYS_EARLY') // 4 of 5
    expect(summariseBehaviour(history([-2, -1, 0, 0, 0]), TODAY).labels).not.toContain('PAYS_EARLY')
  })

  it('improving: the last three are paid sooner than the three before', () => {
    const s = summariseBehaviour(history([12, 15, 10, 1, 0, 2]), TODAY)
    expect(s.trend).toBe('IMPROVING')
    expect(s.labels).toContain('IMPROVING')
  })

  it('declining: the last three are paid later than the three before', () => {
    const s = summariseBehaviour(history([0, 1, 0, 8, 12, 15]), TODAY)
    expect(s.trend).toBe('DECLINING')
    expect(s.labels).toContain('DECLINING')
  })

  it('stable: a change of two days or less is not a trend', () => {
    expect(summariseBehaviour(history([1, 2, 1, 3, 2, 3]), TODAY).trend).toBe('STABLE')
  })

  it('needs six assessed obligations before calling a trend', () => {
    expect(summariseBehaviour(history([10, 10, 0, 0, 0]), TODAY).trend).toBeNull()
  })

  it('a tenant can carry more than one label', () => {
    const s = summariseBehaviour(history([0, 0, 0, 6, 9, 'unpaid', 'unpaid']), '2026-11-20')
    expect(s.labels).toEqual(expect.arrayContaining(['CONSISTENTLY_LATE', 'REPEATED_OUTSTANDING', 'DECLINING']))
  })
})
