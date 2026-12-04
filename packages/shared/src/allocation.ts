/**
 * Payment allocation maths. Pure — the API wraps these in a database transaction.
 *
 *   outstanding = expected rent − allocated payments
 *
 * An obligation is never allocated more than it has outstanding. Whatever part of
 * a payment is not allocated stays on the payment as the tenant's advance credit.
 */
import { diffDays, type LocalDate } from './local-date'

export interface OpenObligation {
  id: string
  dueDate: LocalDate
  outstandingMinor: number
}

export interface PlannedAllocation {
  obligationId: string
  amountMinor: number
}

/** Spreads an amount across obligations, oldest due date first. */
export function allocateOldestFirst(
  amountMinor: number,
  obligations: readonly OpenObligation[],
): { allocations: PlannedAllocation[]; unallocatedMinor: number } {
  if (!Number.isInteger(amountMinor) || amountMinor < 0) throw new RangeError('Amount must be a non-negative whole number of minor units')

  let remaining = amountMinor
  const allocations: PlannedAllocation[] = []
  const ordered = [...obligations].sort((a, b) => diffDays(a.dueDate, b.dueDate) || a.id.localeCompare(b.id))

  for (const obligation of ordered) {
    if (remaining === 0) break
    if (obligation.outstandingMinor <= 0) continue
    const amount = Math.min(remaining, obligation.outstandingMinor)
    allocations.push({ obligationId: obligation.id, amountMinor: amount })
    remaining -= amount
  }
  return { allocations, unallocatedMinor: remaining }
}

export interface AllocationFact {
  amountMinor: number
  /** Date the money was actually received. */
  paymentDate: LocalDate
  /** Tie-breaker for payments on the same day (e.g. creation order). */
  sequence?: number
}

/**
 * Where an obligation stands given every live (non-reversed) allocation against it.
 * `settledOn` is the payment date on which the running total first covered the
 * expected rent — null while anything is still outstanding.
 */
export function settle(
  expectedMinor: number,
  facts: readonly AllocationFact[],
): { paidMinor: number; settledOn: LocalDate | null } {
  const ordered = [...facts].sort(
    (a, b) => diffDays(a.paymentDate, b.paymentDate) || (a.sequence ?? 0) - (b.sequence ?? 0),
  )
  let paid = 0
  let settledOn: LocalDate | null = null
  for (const fact of ordered) {
    paid += fact.amountMinor
    if (settledOn === null && expectedMinor > 0 && paid >= expectedMinor) settledOn = fact.paymentDate
  }
  return { paidMinor: paid, settledOn }
}
