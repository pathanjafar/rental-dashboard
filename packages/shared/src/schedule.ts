/**
 * Rent scheduling engine. Pure: given a lease's terms it returns the rent
 * obligations that should exist. It reads no clock and no database, so the API
 * (which stores the result) and the apps (which preview it) get identical answers.
 *
 * Rules
 *  1. Billing cycles are stepped from the schedule's anchor date, never from the
 *     previous cycle, so a month-end schedule cannot drift (31 Jan → 28 Feb → 31 Mar).
 *  2. Due dates step from `firstDueDate` the same way, preserving the gap between
 *     cycle start and due date (rent in advance or in arrears).
 *  3. A period is the part of a cycle that falls inside the tenancy. When the
 *     tenancy starts or ends mid-cycle the period is shorter than the cycle and
 *     the rent is prorated by actual days: rent × days billed ÷ days in the cycle.
 *  4. The rent for a period is the revision in force on each of its days. A
 *     revision that begins mid-period is blended by days at each rate.
 *  5. A due date is never earlier than the lease start.
 */
import type { RentFrequency } from './enums'
import {
  addDays,
  addInterval,
  diffDays,
  isAfter,
  isBefore,
  maxLocalDate,
  minLocalDate,
  parseLocalDate,
  type IntervalUnit,
  type LocalDate,
} from './local-date'

export interface ScheduleTerms {
  id?: string
  intervalUnit: IntervalUnit
  intervalCount: number
  /** First day of a billing cycle. */
  cycleAnchorDate: LocalDate
  /** Due date of the cycle that starts on the anchor. */
  firstDueDate: LocalDate
  effectiveFrom: LocalDate
  effectiveTo?: LocalDate | null
}

export interface RentRevisionTerm {
  id?: string
  effectiveDate: LocalDate
  amountMinor: number
}

export interface PlanInput {
  leaseStart: LocalDate
  /** Last day of the tenancy (actual move-out if known, else the agreed end). Null = open-ended. */
  leaseEnd?: LocalDate | null
  schedules: readonly ScheduleTerms[]
  revisions: readonly RentRevisionTerm[]
  /** Periods that start on or before this date are returned. */
  through: LocalDate
  /** Safety valve against a runaway loop. */
  maxPeriods?: number
}

export interface PlannedObligation {
  scheduleIndex: number
  scheduleId?: string
  /** The revision in force on the first day of the period. */
  revisionId?: string
  periodStart: LocalDate
  periodEnd: LocalDate
  dueDate: LocalDate
  fullPeriodDays: number
  billedDays: number
  isProrated: boolean
  expectedMinor: number
}

/** The interval behind each named frequency. CUSTOM takes its interval from the caller. */
export function frequencyToInterval(
  frequency: RentFrequency,
  custom?: { intervalUnit: IntervalUnit; intervalCount: number },
): { intervalUnit: IntervalUnit; intervalCount: number } {
  switch (frequency) {
    case 'WEEKLY':
      return { intervalUnit: 'WEEK', intervalCount: 1 }
    case 'EVERY_15_DAYS':
      return { intervalUnit: 'DAY', intervalCount: 15 }
    case 'MONTHLY':
      return { intervalUnit: 'MONTH', intervalCount: 1 }
    case 'CUSTOM':
      if (!custom) throw new RangeError('A custom frequency needs an interval unit and count')
      return custom
  }
}

type Cadence = Pick<ScheduleTerms, 'intervalUnit' | 'intervalCount' | 'cycleAnchorDate'>

/** First day of the k-th cycle. k may be negative (cycles before the anchor). */
export function cycleStartAt(cadence: Cadence, k: number): LocalDate {
  return k === 0 ? cadence.cycleAnchorDate : addInterval(cadence.cycleAnchorDate, cadence.intervalUnit, cadence.intervalCount, k)
}

/** Index of the cycle that contains `date`. */
export function cycleIndexContaining(cadence: Cadence, date: LocalDate): number {
  if (cadence.intervalUnit !== 'MONTH') {
    const length = cadence.intervalCount * (cadence.intervalUnit === 'WEEK' ? 7 : 1)
    return Math.floor(diffDays(date, cadence.cycleAnchorDate) / length)
  }
  const a = parseLocalDate(cadence.cycleAnchorDate)
  const d = parseLocalDate(date)
  let k = Math.floor(((d.year - a.year) * 12 + (d.month - a.month)) / cadence.intervalCount)
  while (isAfter(cycleStartAt(cadence, k), date)) k -= 1
  while (!isAfter(cycleStartAt(cadence, k + 1), date)) k += 1
  return k
}

/**
 * Rent owed for [periodStart, periodEnd], where a whole cycle is `fullPeriodDays`
 * long. Sums rent × days for each stretch at one rate, then divides once, so
 * rounding happens a single time.
 */
export function rentForPeriod(
  revisions: readonly RentRevisionTerm[],
  periodStart: LocalDate,
  periodEnd: LocalDate,
  fullPeriodDays: number,
): { expectedMinor: number; revisionId?: string } {
  if (revisions.length === 0) throw new RangeError('A lease needs at least one rent revision')
  const sorted = [...revisions].sort((x, y) => diffDays(x.effectiveDate, y.effectiveDate))

  // Revision in force on the first day; before the first revision, the first one applies.
  let index = 0
  for (let i = 0; i < sorted.length; i++) {
    if (!isAfter(sorted[i]!.effectiveDate, periodStart)) index = i
  }
  const inForceAtStart = sorted[index]!

  let weighted = 0
  let cursor = periodStart
  let current = inForceAtStart
  for (let i = index + 1; i < sorted.length; i++) {
    const next = sorted[i]!
    if (isAfter(next.effectiveDate, periodEnd)) break
    weighted += current.amountMinor * diffDays(next.effectiveDate, cursor)
    cursor = next.effectiveDate
    current = next
  }
  weighted += current.amountMinor * (diffDays(periodEnd, cursor) + 1)

  const expectedMinor = Math.floor((2 * weighted + fullPeriodDays) / (2 * fullPeriodDays))
  return inForceAtStart.id !== undefined ? { expectedMinor, revisionId: inForceAtStart.id } : { expectedMinor }
}

export function planObligations(input: PlanInput): PlannedObligation[] {
  const { leaseStart, through } = input
  const leaseEnd = input.leaseEnd ?? null
  const maxPeriods = input.maxPeriods ?? 2000
  if (leaseEnd && isBefore(leaseEnd, leaseStart)) return []

  const planned: PlannedObligation[] = []
  const schedules = input.schedules
    .map((schedule, scheduleIndex) => ({ schedule, scheduleIndex }))
    .sort((x, y) => diffDays(x.schedule.effectiveFrom, y.schedule.effectiveFrom))

  for (const { schedule, scheduleIndex } of schedules) {
    if (schedule.intervalCount < 1) throw new RangeError('Interval count must be at least 1')

    const windowStart = maxLocalDate(leaseStart, schedule.effectiveFrom)
    const scheduleEnd = schedule.effectiveTo ?? null
    const windowEnd = leaseEnd && scheduleEnd ? minLocalDate(leaseEnd, scheduleEnd) : (leaseEnd ?? scheduleEnd)
    if (windowEnd && isBefore(windowEnd, windowStart)) continue

    let k = cycleIndexContaining(schedule, windowStart)
    while (planned.length < maxPeriods) {
      const cycleStart = cycleStartAt(schedule, k)
      const nextCycleStart = cycleStartAt(schedule, k + 1)
      const cycleEnd = addDays(nextCycleStart, -1)

      const periodStart = maxLocalDate(cycleStart, windowStart)
      if (isAfter(periodStart, through)) break
      if (windowEnd && isAfter(periodStart, windowEnd)) break
      const periodEnd = windowEnd ? minLocalDate(cycleEnd, windowEnd) : cycleEnd

      const fullPeriodDays = diffDays(nextCycleStart, cycleStart)
      const billedDays = diffDays(periodEnd, periodStart) + 1
      const steppedDue = k === 0 ? schedule.firstDueDate : addInterval(schedule.firstDueDate, schedule.intervalUnit, schedule.intervalCount, k)
      const rent = rentForPeriod(input.revisions, periodStart, periodEnd, fullPeriodDays)

      planned.push({
        scheduleIndex,
        ...(schedule.id !== undefined ? { scheduleId: schedule.id } : {}),
        ...(rent.revisionId !== undefined ? { revisionId: rent.revisionId } : {}),
        periodStart,
        periodEnd,
        dueDate: maxLocalDate(steppedDue, leaseStart),
        fullPeriodDays,
        billedDays,
        isProrated: billedDays < fullPeriodDays,
        expectedMinor: rent.expectedMinor,
      })
      k += 1
    }
  }

  return planned.sort((x, y) => diffDays(x.periodStart, y.periodStart))
}
