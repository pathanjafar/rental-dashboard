import {
  DEFAULT_CURRENCY,
  currencyInfo,
  formatCurrencyCompact,
  formatLocalDate,
  formatMoney,
  parseLocalDate,
  toMinor,
  type LocalDate,
  type ObligationStatus,
} from '@rental/shared'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * The business's currency, from Settings. The shell loads the settings before any
 * page renders and sets this, so every figure on screen uses it.
 */
let currency: string = DEFAULT_CURRENCY

export const setDisplayCurrency = (code: string): void => {
  currency = code
}
export const displayCurrency = (): string => currency
/** "₹", "$", "AED" — for field labels such as "Amount (₹)". */
export const currencySymbol = (): string => currencyInfo(currency).symbol

/** "10000.00" → "₹10,000". Paise are shown only when there are any. */
export function money(amount: string | null | undefined): string {
  if (amount === null || amount === undefined || amount === '') return '—'
  return formatMoney(amount, currency)
}

/** Large figures for chart axes: 12,50,000 → "₹12.5L"; 1,250,000 → "$1.3M". */
export function moneyCompact(amount: string | number): string {
  return formatCurrencyCompact(typeof amount === 'number' ? amount : toMinor(amount), currency)
}

/**
 * "2026-11-05" → "5 Nov 2026". Built from the parts of the string, so it can
 * never slip a day through a timezone conversion.
 */
export function date(value: LocalDate | null | undefined): string {
  if (!value) return '—'
  const { year, month, day } = parseLocalDate(value)
  return `${day} ${MONTHS[month - 1]} ${year}`
}

export function dateShort(value: LocalDate | null | undefined): string {
  if (!value) return '—'
  const { month, day } = parseLocalDate(value)
  return `${day} ${MONTHS[month - 1]}`
}

/** "2026-11" → "Nov 26" */
export function monthLabel(month: string): string {
  const [year, m] = month.split('-')
  return `${MONTHS[Number(m) - 1]} ${String(year).slice(2)}`
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso))
}

/** Today on this device, as a calendar date. The server has the final say on what "today" is. */
export function todayLocal(): LocalDate {
  const now = new Date()
  return formatLocalDate(now.getFullYear(), now.getMonth() + 1, now.getDate())
}

export const METHOD_LABELS = { CASH: 'Cash', UPI: 'UPI', BANK_TRANSFER: 'Bank transfer', OTHER: 'Other' } as const
export const PROPERTY_TYPE_LABELS = {
  RESIDENTIAL: 'Residential',
  COMMERCIAL: 'Commercial',
  SHOP: 'Shop',
  APARTMENT: 'Apartment',
  ROOM: 'Room',
  CUSTOM: 'Other',
} as const
export const FREQUENCY_LABELS = { WEEKLY: 'Weekly', EVERY_15_DAYS: 'Every 15 days', MONTHLY: 'Monthly', CUSTOM: 'Custom' } as const
export const ROLE_LABELS = { OWNER: 'Owner', ADMIN: 'Admin', STAFF: 'Staff' } as const

export type Tone = 'good' | 'warn' | 'serious' | 'critical' | 'neutral' | 'info'

export const STATUS_TONE: Record<ObligationStatus, Tone> = {
  UPCOMING: 'neutral',
  DUE_TODAY: 'info',
  PENDING: 'warn',
  OVERDUE: 'critical',
  PARTIALLY_PAID: 'warn',
  PAID_ON_TIME: 'good',
  PAID_LATE: 'serious',
  WAIVED: 'neutral',
  CANCELLED: 'neutral',
}

export function describeSchedule(s: { frequency: keyof typeof FREQUENCY_LABELS; intervalUnit: string; intervalCount: number } | null): string {
  if (!s) return '—'
  if (s.frequency !== 'CUSTOM') return FREQUENCY_LABELS[s.frequency]
  const unit = s.intervalUnit.toLowerCase()
  return `Every ${s.intervalCount} ${unit}${s.intervalCount === 1 ? '' : 's'}`
}
