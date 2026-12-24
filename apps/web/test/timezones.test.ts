import { isValidTimeZone } from '@rental/shared'
import { expect, it } from 'vitest'
import { timeZoneGroups, timeZoneLabel } from '../src/lib/timezones'

const winter = new Date('2026-01-15T12:00:00Z')
const values = (current: string) => timeZoneGroups(current, winter).flatMap((g) => g.zones.map((z) => z.value))

it('offers every timezone the browser knows, once each, and only ones the server accepts', () => {
  const all = values('Asia/Kolkata')
  expect(all.length).toBeGreaterThanOrEqual(Intl.supportedValuesOf('timeZone').length)
  expect(new Set(all).size).toBe(all.length)
  expect(all.filter((zone) => !isValidTimeZone(zone))).toEqual([])
  expect(all).toContain('UTC')
})

it('lists India under its current name only', () => {
  expect(values('UTC').filter((z) => /Kolkata|Calcutta/.test(z))).toEqual(['Asia/Kolkata'])
})

it('keeps the saved timezone even when the browser does not list it', () => {
  expect(values('Asia/Calcutta')).toContain('Asia/Calcutta')
})

it('names the place first, with its offset at that moment', () => {
  expect(timeZoneLabel('Asia/Kolkata', winter)).toBe('Kolkata (UTC+05:30)')
  expect(timeZoneLabel('America/Argentina/Buenos_Aires', winter)).toBe('Buenos Aires, Argentina (UTC-03:00)')
  expect(timeZoneLabel('Europe/London', winter)).toBe('London (UTC+00:00)')
  expect(timeZoneLabel('Europe/London', new Date('2026-07-15T12:00:00Z'))).toBe('London (UTC+01:00)')
})
