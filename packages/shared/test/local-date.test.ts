import { describe, expect, it } from 'vitest'
import {
  addDays,
  addInterval,
  addMonths,
  compareLocalDate,
  dayOfWeek,
  daysInMonth,
  diffDays,
  endOfMonth,
  formatLocalDate,
  fromDbDate,
  isAfter,
  isBefore,
  isLeapYear,
  isValidLocalDate,
  isValidTimeZone,
  maxLocalDate,
  minLocalDate,
  parseLocalDate,
  startOfMonth,
  toDbDate,
  todayInTimeZone,
} from '../src/local-date'

describe('leap years', () => {
  it.each([
    [2024, true],
    [2028, true],
    [2000, true], // divisible by 400
    [2025, false],
    [2026, false],
    [1900, false], // divisible by 100 but not 400
    [2100, false],
  ])('%i → %s', (year, expected) => {
    expect(isLeapYear(year)).toBe(expected)
  })

  it('gives February 29 days only in a leap year', () => {
    expect(daysInMonth(2024, 2)).toBe(29)
    expect(daysInMonth(2025, 2)).toBe(28)
    expect(daysInMonth(2100, 2)).toBe(28)
  })

  it('knows every month length', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((m) => daysInMonth(2025, m))).toEqual([
      31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
    ])
  })
})

describe('validation', () => {
  it.each(['2026-11-15', '2024-02-29', '2000-02-29', '2026-12-31', '2026-01-01'])('accepts %s', (value) => {
    expect(isValidLocalDate(value)).toBe(true)
  })

  it.each([
    ['2025-02-29', 'not a leap year'],
    ['2100-02-29', 'century non-leap year'],
    ['2026-04-31', 'April has 30 days'],
    ['2026-13-01', 'month 13'],
    ['2026-00-10', 'month 0'],
    ['2026-11-00', 'day 0'],
    ['2026-1-5', 'not zero-padded'],
    ['15-11-2026', 'wrong order'],
    ['2026/11/15', 'wrong separator'],
    ['2026-11-15T00:00:00Z', 'has a time part'],
    ['', 'empty'],
  ])('rejects %s (%s)', (value) => {
    expect(isValidLocalDate(value)).toBe(false)
  })

  it('rejects non-strings', () => {
    expect(isValidLocalDate(20261115)).toBe(false)
    expect(isValidLocalDate(null)).toBe(false)
    expect(isValidLocalDate(new Date())).toBe(false)
  })

  it('parse throws on an impossible date instead of rolling it over', () => {
    // new Date('2025-02-30') would silently become 2 March. This must not.
    expect(() => parseLocalDate('2025-02-30')).toThrow(RangeError)
    expect(() => formatLocalDate(2025, 2, 30)).toThrow(RangeError)
  })

  it('parses and formats symmetrically', () => {
    expect(parseLocalDate('2026-03-07')).toEqual({ year: 2026, month: 3, day: 7 })
    expect(formatLocalDate(2026, 3, 7)).toBe('2026-03-07')
  })
})

describe('day arithmetic', () => {
  it('adds days across month and year ends', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })

  it('crosses 29 February only in a leap year', () => {
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29')
    expect(addDays('2025-02-28', 1)).toBe('2025-03-01')
    expect(addDays('2024-03-01', -1)).toBe('2024-02-29')
  })

  it('weekly steps always land on the same weekday', () => {
    const start = '2026-11-02' // a Monday
    expect(dayOfWeek(start)).toBe(1)
    for (let week = 1; week <= 60; week++) {
      expect(dayOfWeek(addDays(start, week * 7))).toBe(1)
    }
  })

  it('15-day steps stay exactly 15 days apart through February', () => {
    expect(addDays('2026-02-10', 15)).toBe('2026-02-25')
    expect(addDays('2026-02-25', 15)).toBe('2026-03-12')
    expect(addDays('2024-02-25', 15)).toBe('2024-03-11') // leap year: one day earlier
  })

  it('counts days between dates', () => {
    expect(diffDays('2026-11-12', '2026-11-05')).toBe(7)
    expect(diffDays('2026-11-05', '2026-11-12')).toBe(-7)
    expect(diffDays('2026-11-05', '2026-11-05')).toBe(0)
    expect(diffDays('2025-01-01', '2024-01-01')).toBe(366) // 2024 is a leap year
    expect(diffDays('2026-01-01', '2025-01-01')).toBe(365)
  })

  it('is unaffected by daylight-saving changes', () => {
    // Clocks change in the US on 8 Mar 2026 and in the EU on 29 Mar 2026.
    // Calendar-day maths must not care.
    expect(diffDays('2026-03-09', '2026-03-08')).toBe(1)
    expect(addDays('2026-03-07', 2)).toBe('2026-03-09')
    expect(diffDays('2026-03-30', '2026-03-28')).toBe(2)
  })

  it('rejects fractional steps', () => {
    expect(() => addDays('2026-01-01', 1.5)).toThrow(RangeError)
    expect(() => addMonths('2026-01-01', 0.5)).toThrow(RangeError)
  })
})

describe('month arithmetic', () => {
  it('keeps the day when it exists', () => {
    expect(addMonths('2026-01-15', 1)).toBe('2026-02-15')
    expect(addMonths('2026-11-05', 1)).toBe('2026-12-05')
    expect(addMonths('2026-12-05', 1)).toBe('2027-01-05')
    expect(addMonths('2026-03-05', -3)).toBe('2025-12-05')
  })

  it('clamps to the last day of a shorter month', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29')
    expect(addMonths('2026-03-31', 1)).toBe('2026-04-30')
    expect(addMonths('2026-01-30', 1)).toBe('2026-02-28')
    expect(addMonths('2026-01-29', 1)).toBe('2026-02-28')
    expect(addMonths('2024-01-29', 1)).toBe('2024-02-29')
  })

  it('handles 29 February across years', () => {
    expect(addMonths('2024-02-29', 12)).toBe('2025-02-28')
    expect(addMonths('2024-02-29', 48)).toBe('2028-02-29')
  })
})

describe('recurring intervals from an anchor', () => {
  it('a month-end schedule does not drift after a short month', () => {
    const anchor = '2026-01-31'
    const series = [0, 1, 2, 3, 4, 5].map((k) => (k === 0 ? anchor : addInterval(anchor, 'MONTH', 1, k)))
    expect(series).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30'])
  })

  it('chaining addMonths WOULD drift — which is why the anchor form exists', () => {
    const chained = addMonths(addMonths('2026-01-31', 1), 1)
    expect(chained).toBe('2026-03-28')
    expect(addInterval('2026-01-31', 'MONTH', 1, 2)).toBe('2026-03-31')
  })

  it('a 30th-of-month schedule survives February in both kinds of year', () => {
    expect(addInterval('2025-12-30', 'MONTH', 1, 2)).toBe('2026-02-28')
    expect(addInterval('2025-12-30', 'MONTH', 1, 3)).toBe('2026-03-30')
    expect(addInterval('2023-12-30', 'MONTH', 1, 2)).toBe('2024-02-29')
  })

  it('supports weekly, 15-day and custom cadences', () => {
    expect(addInterval('2026-11-02', 'WEEK', 1, 3)).toBe('2026-11-23')
    expect(addInterval('2026-11-02', 'WEEK', 2, 2)).toBe('2026-11-30')
    expect(addInterval('2026-11-01', 'DAY', 15, 1)).toBe('2026-11-16')
    expect(addInterval('2026-11-01', 'DAY', 15, 4)).toBe('2026-12-31')
    expect(addInterval('2026-11-01', 'DAY', 10, 3)).toBe('2026-12-01')
    expect(addInterval('2026-01-15', 'MONTH', 3, 2)).toBe('2026-07-15') // quarterly
  })

  it('rejects a zero or negative interval', () => {
    expect(() => addInterval('2026-01-01', 'DAY', 0)).toThrow(RangeError)
    expect(() => addInterval('2026-01-01', 'MONTH', -1)).toThrow(RangeError)
  })
})

describe('comparison helpers', () => {
  it('orders dates', () => {
    expect(compareLocalDate('2026-11-05', '2026-11-12')).toBeLessThan(0)
    expect(compareLocalDate('2026-11-12', '2026-11-05')).toBeGreaterThan(0)
    expect(compareLocalDate('2026-11-05', '2026-11-05')).toBe(0)
    expect(isBefore('2025-12-31', '2026-01-01')).toBe(true)
    expect(isAfter('2026-01-01', '2025-12-31')).toBe(true)
    expect(isBefore('2026-01-01', '2026-01-01')).toBe(false)
    expect(minLocalDate('2026-02-01', '2026-01-31')).toBe('2026-01-31')
    expect(maxLocalDate('2026-02-01', '2026-01-31')).toBe('2026-02-01')
  })

  it('finds month boundaries', () => {
    expect(startOfMonth('2026-11-15')).toBe('2026-11-01')
    expect(endOfMonth('2026-11-15')).toBe('2026-11-30')
    expect(endOfMonth('2024-02-10')).toBe('2024-02-29')
    expect(endOfMonth('2025-02-10')).toBe('2025-02-28')
  })

  it('knows the weekday', () => {
    expect(dayOfWeek('2026-11-15')).toBe(0) // Sunday
    expect(dayOfWeek('1970-01-01')).toBe(4) // Thursday
    expect(dayOfWeek('2024-02-29')).toBe(4) // Thursday
  })
})

describe('"today" depends on the business timezone, not UTC', () => {
  it('India is already on the next day while UTC is still on the previous one', () => {
    // 19:00 UTC on the 14th is 00:30 on the 15th in India (UTC+5:30).
    const instant = new Date('2026-11-14T19:00:00Z')
    expect(todayInTimeZone('UTC', instant)).toBe('2026-11-14')
    expect(todayInTimeZone('Asia/Kolkata', instant)).toBe('2026-11-15')
  })

  it('flips exactly at local midnight', () => {
    // Midnight IST = 18:30 UTC on the previous day.
    expect(todayInTimeZone('Asia/Kolkata', new Date('2026-11-05T18:29:59Z'))).toBe('2026-11-05')
    expect(todayInTimeZone('Asia/Kolkata', new Date('2026-11-05T18:30:00Z'))).toBe('2026-11-06')
  })

  it('a timezone behind UTC is still on the previous day', () => {
    const instant = new Date('2026-11-15T03:00:00Z')
    expect(todayInTimeZone('America/Los_Angeles', instant)).toBe('2026-11-14')
    expect(todayInTimeZone('Asia/Kolkata', instant)).toBe('2026-11-15')
  })

  it('handles the year boundary and leap day', () => {
    expect(todayInTimeZone('Asia/Kolkata', new Date('2026-12-31T18:30:00Z'))).toBe('2027-01-01')
    expect(todayInTimeZone('Asia/Kolkata', new Date('2024-02-28T18:30:00Z'))).toBe('2024-02-29')
    expect(todayInTimeZone('Asia/Kolkata', new Date('2025-02-28T18:30:00Z'))).toBe('2025-03-01')
  })

  it('validates timezone names', () => {
    expect(isValidTimeZone('Asia/Kolkata')).toBe(true)
    expect(isValidTimeZone('UTC')).toBe(true)
    expect(isValidTimeZone('Mars/Olympus_Mons')).toBe(false)
  })
})

describe('database boundary', () => {
  it('writes a calendar date as UTC midnight', () => {
    expect(toDbDate('2026-11-05').toISOString()).toBe('2026-11-05T00:00:00.000Z')
    expect(toDbDate('2024-02-29').toISOString()).toBe('2024-02-29T00:00:00.000Z')
  })

  it('round-trips every day of a leap year and a normal year without shifting', () => {
    for (const year of [2024, 2026]) {
      let day = `${year}-01-01`
      const last = `${year}-12-31`
      let count = 0
      while (true) {
        expect(fromDbDate(toDbDate(day))).toBe(day)
        count++
        if (day === last) break
        day = addDays(day, 1)
      }
      expect(count).toBe(isLeapYear(year) ? 366 : 365)
    }
  })

  it('reads the UTC calendar day regardless of the machine timezone', () => {
    // The value a DATE column comes back as. In India local time this instant
    // is 05:30 on the 5th; west of Greenwich it is still the 4th. Reading the
    // UTC fields is what keeps it the 5th everywhere.
    expect(fromDbDate(new Date('2026-11-05T00:00:00.000Z'))).toBe('2026-11-05')
  })
})
