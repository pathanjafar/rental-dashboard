import { DEFAULT_CURRENCY, currencyInfo, formatLocalDate, formatMoney, parseLocalDate, type LocalDate, type ObligationStatus } from '@rental/shared'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * The business currency from Settings, set by the tabs layout after sign-in.
 * Formatting comes from the shared package, so the phone shows exactly what
 * the web app and exports show.
 */
let currency: string = DEFAULT_CURRENCY
export const setDisplayCurrency = (code: string): void => {
  currency = code
}
export const currencySymbol = (): string => currencyInfo(currency).symbol

/** "10000.50" → "₹10,000.50" (or "$10,000.50", "AED 10,000.50"). */
export function money(amount: string | null | undefined): string {
  if (amount === null || amount === undefined || amount === '') return '—'
  return formatMoney(amount, currency)
}

export function date(value: LocalDate | null | undefined): string {
  if (!value) return '—'
  const { year, month, day } = parseLocalDate(value)
  return `${day} ${MONTHS[month - 1]} ${year}`
}

export function todayLocal(): LocalDate {
  const now = new Date()
  return formatLocalDate(now.getFullYear(), now.getMonth() + 1, now.getDate())
}

export const METHOD_LABELS = { CASH: 'Cash', UPI: 'UPI', BANK_TRANSFER: 'Bank', OTHER: 'Other' } as const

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
