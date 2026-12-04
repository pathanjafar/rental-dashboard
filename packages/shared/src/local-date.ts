/**
 * Calendar-date arithmetic with no time-of-day and no timezone.
 *
 * Rent due dates, billing periods and payment dates are calendar dates: "5 November"
 * means 5 November for the owner regardless of what UTC says. They are carried as
 * `YYYY-MM-DD` strings everywhere (database DATE columns, JSON, UI) and only turned
 * into a JavaScript `Date` at the database boundary via {@link toDbDate}.
 *
 * Never build one of these with `new Date(...).toISOString()` on a local-time Date —
 * that is exactly the UTC shift this module exists to prevent.
 */

export type LocalDate = string

export interface DateParts {
  year: number
  /** 1–12 */
  month: number
  /** 1–31 */
  day: number
}

export type IntervalUnit = 'DAY' | 'WEEK' | 'MONTH'

const PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const MS_PER_DAY = 86_400_000
const MIN_YEAR = 1900
const MAX_YEAR = 2200

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

/** @param month 1–12 */
export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31
}

export function isValidLocalDate(value: unknown): value is LocalDate {
  if (typeof value !== 'string') return false
  const match = PATTERN.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < MIN_YEAR || year > MAX_YEAR) return false
  if (month < 1 || month > 12) return false
  return day >= 1 && day <= daysInMonth(year, month)
}

export function parseLocalDate(value: LocalDate): DateParts {
  if (!isValidLocalDate(value)) {
    throw new RangeError(`Invalid calendar date: ${JSON.stringify(value)} (expected YYYY-MM-DD)`)
  }
  return {
    year: Number(value.slice(0, 4)),
    month: Number(value.slice(5, 7)),
    day: Number(value.slice(8, 10)),
  }
}

export function formatLocalDate(year: number, month: number, day: number): LocalDate {
  const value = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  if (!isValidLocalDate(value)) {
    throw new RangeError(`Invalid calendar date: ${year}-${month}-${day}`)
  }
  return value
}

/** Days since 1970-01-01. Pure integer arithmetic on calendar days — no DST, no offsets. */
function toEpochDay(value: LocalDate): number {
  const { year, month, day } = parseLocalDate(value)
  return Date.UTC(year, month - 1, day) / MS_PER_DAY
}

function fromEpochDay(epochDay: number): LocalDate {
  const d = new Date(epochDay * MS_PER_DAY)
  return formatLocalDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate())
}

export function addDays(value: LocalDate, days: number): LocalDate {
  assertInteger(days, 'days')
  return fromEpochDay(toEpochDay(value) + days)
}

/** Whole days from `earlier` to `later`. Negative when `later` is before `earlier`. */
export function diffDays(later: LocalDate, earlier: LocalDate): number {
  return toEpochDay(later) - toEpochDay(earlier)
}

/**
 * Adds calendar months. If the day does not exist in the target month it clamps to
 * that month's last day: 31 Jan + 1 month = 28 Feb (29 Feb in a leap year).
 *
 * Clamping loses information, so do not chain this call (31 Jan → 28 Feb → 28 Mar).
 * For a recurring series always step from the original anchor with
 * {@link addInterval}: 31 Jan → 28 Feb → 31 Mar.
 */
export function addMonths(value: LocalDate, months: number): LocalDate {
  assertInteger(months, 'months')
  const { year, month, day } = parseLocalDate(value)
  const zeroBased = year * 12 + (month - 1) + months
  const targetYear = Math.floor(zeroBased / 12)
  const targetMonth = (zeroBased % 12 + 12) % 12 + 1
  return formatLocalDate(targetYear, targetMonth, Math.min(day, daysInMonth(targetYear, targetMonth)))
}

/**
 * The `steps`-th occurrence of a recurring interval counted from `anchor`.
 * Always computed from the anchor so month-end schedules never drift.
 */
export function addInterval(anchor: LocalDate, unit: IntervalUnit, count: number, steps = 1): LocalDate {
  assertInteger(count, 'count')
  assertInteger(steps, 'steps')
  if (count < 1) throw new RangeError('Interval count must be at least 1')
  const total = count * steps
  switch (unit) {
    case 'DAY':
      return addDays(anchor, total)
    case 'WEEK':
      return addDays(anchor, total * 7)
    case 'MONTH':
      return addMonths(anchor, total)
  }
}

/** Negative when a < b, zero when equal, positive when a > b. */
export function compareLocalDate(a: LocalDate, b: LocalDate): number {
  return toEpochDay(a) - toEpochDay(b)
}

export function isBefore(a: LocalDate, b: LocalDate): boolean {
  return compareLocalDate(a, b) < 0
}

export function isAfter(a: LocalDate, b: LocalDate): boolean {
  return compareLocalDate(a, b) > 0
}

export function minLocalDate(a: LocalDate, b: LocalDate): LocalDate {
  return compareLocalDate(a, b) <= 0 ? a : b
}

export function maxLocalDate(a: LocalDate, b: LocalDate): LocalDate {
  return compareLocalDate(a, b) >= 0 ? a : b
}

export function startOfMonth(value: LocalDate): LocalDate {
  const { year, month } = parseLocalDate(value)
  return formatLocalDate(year, month, 1)
}

export function endOfMonth(value: LocalDate): LocalDate {
  const { year, month } = parseLocalDate(value)
  return formatLocalDate(year, month, daysInMonth(year, month))
}

/** 0 = Sunday … 6 = Saturday */
export function dayOfWeek(value: LocalDate): number {
  return (((toEpochDay(value) + 4) % 7) + 7) % 7
}

/**
 * The calendar date it currently is in the given IANA timezone.
 * "Is this rent overdue today?" must be answered in the business's timezone,
 * not the server's and not UTC.
 */
export function todayInTimeZone(timeZone: string, now: Date = new Date()): LocalDate {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const pick = (type: 'year' | 'month' | 'day'): number => {
    const part = parts.find((p) => p.type === type)
    if (!part) throw new Error(`Could not resolve ${type} for timezone ${timeZone}`)
    return Number(part.value)
  }
  return formatLocalDate(pick('year'), pick('month'), pick('day'))
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    return false
  }
}

/**
 * Database boundary: a DATE column is read and written as a `Date` at UTC midnight.
 * These two functions are the only place that conversion happens.
 */
export function toDbDate(value: LocalDate): Date {
  const { year, month, day } = parseLocalDate(value)
  return new Date(Date.UTC(year, month - 1, day))
}

export function fromDbDate(value: Date): LocalDate {
  return formatLocalDate(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate())
}

function assertInteger(value: number, name: string): void {
  if (!Number.isInteger(value)) throw new RangeError(`${name} must be a whole number, got ${value}`)
}
