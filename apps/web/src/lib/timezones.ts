import { isValidTimeZone } from '@rental/shared'

/** Browsers still list some places under a former name. The current one is offered, and stored, instead. */
const RENAMED: Record<string, string> = {
  'Africa/Asmera': 'Africa/Asmara',
  'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Godthab': 'America/Nuuk',
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
  'Europe/Kiev': 'Europe/Kyiv',
  'Pacific/Enderbury': 'Pacific/Kanton',
  'Pacific/Ponape': 'Pacific/Pohnpei',
  'Pacific/Truk': 'Pacific/Chuuk',
}

/** "UTC+05:30", as it stands at `at`: places with summer time change through the year. */
function utcOffset(zone: string, at: Date): string {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT'
  return name === 'GMT' ? 'UTC+00:00' : name.replace('GMT', 'UTC')
}

/** "America/Argentina/Buenos_Aires" → "Buenos Aires, Argentina (UTC-03:00)". The place comes first, so typing it finds it. */
export function timeZoneLabel(zone: string, at: Date = new Date()): string {
  if (zone === 'UTC' || !isValidTimeZone(zone)) return zone
  const place = zone.split('/').slice(1).reverse().join(', ').replace(/_/g, ' ') || zone
  return `${place} (${utcOffset(zone, at)})`
}

export interface TimeZoneGroup {
  region: string
  zones: { value: string; label: string }[]
}

/**
 * Every timezone the browser knows, by region. `current` is always among them,
 * whatever it is, so opening the form can never change a setting by itself.
 */
export function timeZoneGroups(current: string, at: Date = new Date()): TimeZoneGroup[] {
  const known = Intl.supportedValuesOf('timeZone').map((zone) => (RENAMED[zone] && isValidTimeZone(RENAMED[zone]) ? RENAMED[zone] : zone))
  const groups = new Map<string, TimeZoneGroup['zones']>()
  for (const zone of new Set([...known, 'UTC', current])) {
    const region = zone.includes('/') ? zone.slice(0, zone.indexOf('/')) : 'Other'
    groups.set(region, [...(groups.get(region) ?? []), { value: zone, label: timeZoneLabel(zone, at) }])
  }
  return [...groups.entries()]
    .sort(([a], [b]) => Number(a === 'Other') - Number(b === 'Other') || a.localeCompare(b))
    .map(([region, zones]) => ({ region, zones: zones.sort((a, b) => a.label.localeCompare(b.label)) }))
}
