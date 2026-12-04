/**
 * The one place that decides a rent obligation's status. The status is never
 * stored: Upcoming becomes Due Today becomes Overdue as days pass, so it is
 * derived from facts that do not change by themselves (due date, grace, amounts,
 * the date it was settled) plus "today" in the business timezone.
 *
 * Paid On Time versus Paid Late is decided by `settledOn` — the payment date on
 * which the obligation became fully paid — so a late payment stays late forever.
 */
import type { ObligationOverride, ObligationStatus } from './enums'
import { addDays, diffDays, isAfter, type LocalDate } from './local-date'

export interface StatusInput {
  dueDate: LocalDate
  graceDays: number
  expectedMinor: number
  paidMinor: number
  settledOn: LocalDate | null
  override: ObligationOverride | null
}

export interface StatusResult {
  status: ObligationStatus
  /** Still owed. Zero once waived or cancelled. */
  outstandingMinor: number
  /** Last day on which payment still counts as on time. */
  graceEndDate: LocalDate
  /** Money is owed and the grace period has passed. True for unpaid and part-paid alike. */
  isOverdue: boolean
  /** Days past the end of grace while money is still owed; 0 otherwise. */
  daysOverdue: number
  /** For a settled obligation: days from due date to settlement (0 if on or before the due date). */
  lateDays: number | null
  /** For a settled obligation: days past the end of grace (0 if within grace). */
  lateDaysBeyondGrace: number | null
  /** For a settled obligation: days it was settled ahead of the due date (0 if on or after). */
  daysEarly: number | null
}

export function computeObligationStatus(input: StatusInput, today: LocalDate): StatusResult {
  const graceEndDate = addDays(input.dueDate, input.graceDays)
  const base = { graceEndDate, isOverdue: false, daysOverdue: 0, lateDays: null, lateDaysBeyondGrace: null, daysEarly: null }

  if (input.override === 'CANCELLED') return { ...base, status: 'CANCELLED', outstandingMinor: 0 }
  if (input.override === 'WAIVED') return { ...base, status: 'WAIVED', outstandingMinor: 0 }

  const outstandingMinor = Math.max(0, input.expectedMinor - input.paidMinor)

  if (outstandingMinor === 0) {
    // Nothing was ever owed (a zero-rent period): on time by definition.
    const settledOn = input.settledOn ?? input.dueDate
    const beyondGrace = Math.max(0, diffDays(settledOn, graceEndDate))
    return {
      ...base,
      status: beyondGrace > 0 ? 'PAID_LATE' : 'PAID_ON_TIME',
      outstandingMinor: 0,
      lateDays: Math.max(0, diffDays(settledOn, input.dueDate)),
      lateDaysBeyondGrace: beyondGrace,
      daysEarly: Math.max(0, diffDays(input.dueDate, settledOn)),
    }
  }

  const isOverdue = isAfter(today, graceEndDate)
  const daysOverdue = isOverdue ? diffDays(today, graceEndDate) : 0

  if (input.paidMinor > 0) {
    return { ...base, status: 'PARTIALLY_PAID', outstandingMinor, isOverdue, daysOverdue }
  }

  const untilDue = diffDays(input.dueDate, today)
  const status: ObligationStatus = untilDue > 0 ? 'UPCOMING' : untilDue === 0 ? 'DUE_TODAY' : isOverdue ? 'OVERDUE' : 'PENDING'
  return { ...base, status, outstandingMinor, isOverdue, daysOverdue }
}

export const OBLIGATION_STATUS_LABELS: Record<ObligationStatus, string> = {
  UPCOMING: 'Upcoming',
  DUE_TODAY: 'Due today',
  PENDING: 'Pending',
  OVERDUE: 'Overdue',
  PARTIALLY_PAID: 'Partially paid',
  PAID_ON_TIME: 'Paid on time',
  PAID_LATE: 'Paid late',
  WAIVED: 'Waived',
  CANCELLED: 'Cancelled',
}
