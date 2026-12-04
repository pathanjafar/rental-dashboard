/**
 * Tenant payment behaviour, calculated — never guessed — from recorded history.
 * Every number here can be traced to specific obligations and payment dates, and
 * the score's three components are returned alongside it so it can be explained.
 *
 *   score = 60% on-time rate + 25% delay component + 15% arrears component
 *
 *   on-time rate   share of assessed obligations settled within the grace period
 *   delay          1 − min(average days beyond grace, 30) ÷ 30
 *   arrears        1 − (amount overdue right now ÷ total expected on assessed obligations)
 *
 * "Assessed" = the most recent obligations (up to 12) that are either fully paid
 * or overdue. Upcoming, waived and cancelled ones say nothing about behaviour.
 */
import type { ObligationOverride } from './enums'
import { addDays, diffDays, isAfter, type LocalDate } from './local-date'

export const RELIABILITY_WINDOW = 12
export const MIN_HISTORY_FOR_SCORE = 3
export const DELAY_CAP_DAYS = 30
export const SCORE_WEIGHTS = { onTime: 0.6, delay: 0.25, arrears: 0.15 } as const

export interface BehaviourObligation {
  dueDate: LocalDate
  graceDays: number
  expectedMinor: number
  paidMinor: number
  settledOn: LocalDate | null
  override: ObligationOverride | null
}

export type BehaviourLabel =
  | 'CONSISTENTLY_LATE'
  | 'REPEATED_OUTSTANDING'
  | 'PAYS_EARLY'
  | 'IMPROVING'
  | 'DECLINING'
  | 'RELIABLE'
  | 'INSUFFICIENT_HISTORY'

export const BEHAVIOUR_LABELS: Record<BehaviourLabel, string> = {
  CONSISTENTLY_LATE: 'Consistently late',
  REPEATED_OUTSTANDING: 'Repeated outstanding balances',
  PAYS_EARLY: 'Pays early',
  IMPROVING: 'Improving',
  DECLINING: 'Declining',
  RELIABLE: 'Reliable',
  INSUFFICIENT_HISTORY: 'Not enough history',
}

export interface BehaviourSummary {
  /** Every obligation ever raised, excluding cancelled ones. */
  totalObligations: number
  totalExpectedMinor: number
  totalPaidMinor: number
  /** Owed on obligations whose due date has arrived. */
  outstandingMinor: number
  /** Owed on obligations past their grace period. */
  overdueMinor: number
  overdueCount: number

  assessedCount: number
  onTimeCount: number
  /** Settled after grace, or still unpaid past grace. */
  lateCount: number
  earlyCount: number
  /** Mean days from due date to settlement (0 when on or before the due date; today for unpaid). */
  averageDelayDays: number
  /** Late obligations in a row, counting back from the most recent. */
  consecutiveLate: number

  /** 0–100, or null when there are fewer than {@link MIN_HISTORY_FOR_SCORE} assessed obligations. */
  reliabilityScore: number | null
  components: { onTimeRate: number; delay: number; arrears: number } | null
  trend: 'IMPROVING' | 'DECLINING' | 'STABLE' | null
  labels: BehaviourLabel[]
}

interface Assessed {
  dueDate: LocalDate
  onTime: boolean
  early: boolean
  /** Days from due date to settlement, or to today while unpaid. Negative when early. */
  daysFromDue: number
  daysBeyondGrace: number
  expectedMinor: number
  overdueMinor: number
}

export function summariseBehaviour(obligations: readonly BehaviourObligation[], today: LocalDate): BehaviourSummary {
  const live = obligations.filter((o) => o.override !== 'CANCELLED')
  const chargeable = live.filter((o) => o.override === null)

  let outstandingMinor = 0
  let overdueMinor = 0
  let overdueCount = 0
  const assessed: Assessed[] = []

  for (const o of chargeable) {
    const graceEnd = addDays(o.dueDate, o.graceDays)
    const outstanding = Math.max(0, o.expectedMinor - o.paidMinor)
    const isDue = !isAfter(o.dueDate, today)
    const isOverdue = outstanding > 0 && isAfter(today, graceEnd)

    if (isDue) outstandingMinor += outstanding
    if (isOverdue) {
      overdueMinor += outstanding
      overdueCount += 1
    }

    if (outstanding === 0 && o.expectedMinor > 0) {
      const settledOn = o.settledOn ?? o.dueDate
      const daysBeyondGrace = Math.max(0, diffDays(settledOn, graceEnd))
      assessed.push({
        dueDate: o.dueDate,
        onTime: daysBeyondGrace === 0,
        early: isAfter(o.dueDate, settledOn),
        daysFromDue: diffDays(settledOn, o.dueDate),
        daysBeyondGrace,
        expectedMinor: o.expectedMinor,
        overdueMinor: 0,
      })
    } else if (isOverdue) {
      assessed.push({
        dueDate: o.dueDate,
        onTime: false,
        early: false,
        daysFromDue: diffDays(today, o.dueDate),
        daysBeyondGrace: diffDays(today, graceEnd),
        expectedMinor: o.expectedMinor,
        overdueMinor: outstanding,
      })
    }
  }

  assessed.sort((a, b) => diffDays(a.dueDate, b.dueDate))
  const recent = assessed.slice(-RELIABILITY_WINDOW)
  const n = recent.length

  const onTimeCount = recent.filter((a) => a.onTime).length
  const earlyCount = recent.filter((a) => a.early).length
  const lateCount = n - onTimeCount
  const averageDelayDays = n === 0 ? 0 : round1(mean(recent.map((a) => Math.max(0, a.daysFromDue))))

  let consecutiveLate = 0
  for (let i = recent.length - 1; i >= 0 && !recent[i]!.onTime; i--) consecutiveLate += 1

  const summary: BehaviourSummary = {
    totalObligations: live.length,
    totalExpectedMinor: chargeable.reduce((s, o) => s + o.expectedMinor, 0) + live.filter((o) => o.override === 'WAIVED').reduce((s, o) => s + o.paidMinor, 0),
    totalPaidMinor: live.reduce((s, o) => s + o.paidMinor, 0),
    outstandingMinor,
    overdueMinor,
    overdueCount,
    assessedCount: n,
    onTimeCount,
    lateCount,
    earlyCount,
    averageDelayDays,
    consecutiveLate,
    reliabilityScore: null,
    components: null,
    trend: null,
    labels: [],
  }

  if (n < MIN_HISTORY_FOR_SCORE) {
    summary.labels = ['INSUFFICIENT_HISTORY']
    return summary
  }

  const onTimeRate = onTimeCount / n
  const delay = 1 - Math.min(mean(recent.map((a) => a.daysBeyondGrace)), DELAY_CAP_DAYS) / DELAY_CAP_DAYS
  const assessedExpected = recent.reduce((s, a) => s + a.expectedMinor, 0)
  const assessedOverdue = recent.reduce((s, a) => s + a.overdueMinor, 0)
  const arrears = assessedExpected === 0 ? 1 : 1 - Math.min(1, assessedOverdue / assessedExpected)

  summary.components = { onTimeRate: round3(onTimeRate), delay: round3(delay), arrears: round3(arrears) }
  summary.reliabilityScore = Math.round(
    100 * (SCORE_WEIGHTS.onTime * onTimeRate + SCORE_WEIGHTS.delay * delay + SCORE_WEIGHTS.arrears * arrears),
  )

  // Trend: the three most recent against the three before them.
  if (n >= 6) {
    const latest = mean(recent.slice(-3).map((a) => a.daysFromDue))
    const earlier = mean(recent.slice(-6, -3).map((a) => a.daysFromDue))
    summary.trend = latest - earlier > 2 ? 'DECLINING' : earlier - latest > 2 ? 'IMPROVING' : 'STABLE'
  }

  const lastSix = recent.slice(-6)
  const labels: BehaviourLabel[] = []
  if (consecutiveLate >= 3 || lastSix.filter((a) => !a.onTime).length / lastSix.length >= 0.5) labels.push('CONSISTENTLY_LATE')
  if (overdueCount >= 2) labels.push('REPEATED_OUTSTANDING')
  if (earlyCount / n >= 0.7) labels.push('PAYS_EARLY')
  if (summary.trend === 'IMPROVING') labels.push('IMPROVING')
  if (summary.trend === 'DECLINING') labels.push('DECLINING')
  if (labels.length === 0 && summary.reliabilityScore >= 90) labels.push('RELIABLE')
  summary.labels = labels

  return summary
}

const mean = (values: number[]): number => (values.length === 0 ? 0 : values.reduce((s, v) => s + v, 0) / values.length)
const round1 = (v: number): number => Math.round(v * 10) / 10
const round3 = (v: number): number => Math.round(v * 1000) / 1000
