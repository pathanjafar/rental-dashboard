import { addDays, addMonths, dayOfWeek, endOfMonth, parseLocalDate, startOfMonth, formatLocalDate, type LocalDate } from './local-date'

export const DATE_PRESETS = ['today', 'this_week', 'this_month', 'last_month', 'this_year', 'custom'] as const
export type DatePreset = (typeof DATE_PRESETS)[number]

export const DATE_PRESET_LABELS: Record<DatePreset, string> = {
  today: 'Today',
  this_week: 'This week',
  this_month: 'This month',
  last_month: 'Last month',
  this_year: 'This year',
  custom: 'Custom range',
}

export interface DateRange {
  from: LocalDate
  to: LocalDate
}

/** Turns a preset into inclusive calendar dates. Weeks run Monday to Sunday. */
export function resolveDateRange(preset: DatePreset, today: LocalDate, custom?: Partial<DateRange>): DateRange {
  switch (preset) {
    case 'today':
      return { from: today, to: today }
    case 'this_week': {
      const monday = addDays(today, -((dayOfWeek(today) + 6) % 7))
      return { from: monday, to: addDays(monday, 6) }
    }
    case 'this_month':
      return { from: startOfMonth(today), to: endOfMonth(today) }
    case 'last_month': {
      const previous = addMonths(startOfMonth(today), -1)
      return { from: previous, to: endOfMonth(previous) }
    }
    case 'this_year': {
      const { year } = parseLocalDate(today)
      return { from: formatLocalDate(year, 1, 1), to: formatLocalDate(year, 12, 31) }
    }
    case 'custom':
      if (!custom?.from || !custom.to) throw new RangeError('A custom range needs both a start and an end date')
      return { from: custom.from, to: custom.to }
  }
}

/** "2026-11" for every month touched by the range, in order. */
export function monthsInRange(range: DateRange): string[] {
  const months: string[] = []
  let cursor = startOfMonth(range.from)
  const last = startOfMonth(range.to)
  while (cursor <= last) {
    months.push(cursor.slice(0, 7))
    cursor = addMonths(cursor, 1)
  }
  return months
}
