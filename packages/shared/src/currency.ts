/**
 * The business works in one currency, chosen by the owner in Settings. Amounts are
 * stored as plain numbers with two decimals; the currency only changes how they are
 * shown. Changing it later does not convert anything.
 *
 * Formatting is done here by hand, not with Intl, so the web app, the phone app
 * (Hermes, whose Intl support varies by build) and the PDF/Excel exports all print
 * a figure identically.
 *
 * Only currencies with two minor-unit decimals are offered, because every amount
 * in the database is NUMERIC(14,2).
 */

export interface CurrencyInfo {
  code: string
  name: string
  symbol: string
  /** Put a space between symbol and number (letter symbols such as "AED"). */
  spaced: boolean
  /** 12,34,567 (Indian) or 1,234,567 (international). */
  grouping: 'indian' | 'western'
}

export const CURRENCIES = [
  { code: 'INR', name: 'Indian rupee', symbol: '₹', spaced: false, grouping: 'indian' },
  { code: 'USD', name: 'US dollar', symbol: '$', spaced: false, grouping: 'western' },
  { code: 'EUR', name: 'Euro', symbol: '€', spaced: false, grouping: 'western' },
  { code: 'GBP', name: 'Pound sterling', symbol: '£', spaced: false, grouping: 'western' },
  { code: 'AED', name: 'UAE dirham', symbol: 'AED', spaced: true, grouping: 'western' },
  { code: 'SAR', name: 'Saudi riyal', symbol: 'SAR', spaced: true, grouping: 'western' },
  { code: 'QAR', name: 'Qatari riyal', symbol: 'QAR', spaced: true, grouping: 'western' },
  { code: 'SGD', name: 'Singapore dollar', symbol: 'S$', spaced: false, grouping: 'western' },
  { code: 'AUD', name: 'Australian dollar', symbol: 'A$', spaced: false, grouping: 'western' },
  { code: 'CAD', name: 'Canadian dollar', symbol: 'CA$', spaced: false, grouping: 'western' },
  { code: 'NZD', name: 'New Zealand dollar', symbol: 'NZ$', spaced: false, grouping: 'western' },
  { code: 'CHF', name: 'Swiss franc', symbol: 'CHF', spaced: true, grouping: 'western' },
  { code: 'MYR', name: 'Malaysian ringgit', symbol: 'RM', spaced: false, grouping: 'western' },
  { code: 'ZAR', name: 'South African rand', symbol: 'R', spaced: false, grouping: 'western' },
  { code: 'NPR', name: 'Nepalese rupee', symbol: 'Rs', spaced: true, grouping: 'indian' },
  { code: 'LKR', name: 'Sri Lankan rupee', symbol: 'Rs', spaced: true, grouping: 'western' },
  { code: 'PKR', name: 'Pakistani rupee', symbol: 'Rs', spaced: true, grouping: 'western' },
  { code: 'BDT', name: 'Bangladeshi taka', symbol: '৳', spaced: false, grouping: 'indian' },
] as const satisfies readonly CurrencyInfo[]

export type CurrencyCode = (typeof CURRENCIES)[number]['code']
export const CURRENCY_CODES = CURRENCIES.map((c) => c.code) as unknown as readonly [CurrencyCode, ...CurrencyCode[]]
export const DEFAULT_CURRENCY: CurrencyCode = 'INR'

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === 'string' && CURRENCIES.some((c) => c.code === value)
}

/** Details for a code; unknown codes fall back to the default rather than failing to render. */
export function currencyInfo(code: string | null | undefined): CurrencyInfo {
  return CURRENCIES.find((c) => c.code === code) ?? CURRENCIES[0]
}

function group(digits: string, style: CurrencyInfo['grouping']): string {
  if (style === 'western') return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const last3 = digits.slice(-3)
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')
  return rest ? `${rest},${last3}` : last3
}

/**
 * Minor units → display text. Whole amounts drop ".00".
 *   formatCurrency(1000000, 'INR') → "₹10,00,000"
 *   formatCurrency(123450, 'USD') → "$1,234.50"
 *   formatCurrency(500000, 'AED') → "AED 5,000"
 */
export function formatCurrency(minor: number, code: string, options: { alwaysDecimals?: boolean } = {}): string {
  const info = currencyInfo(code)
  const abs = Math.abs(minor)
  const whole = group(String(Math.trunc(abs / 100)), info.grouping)
  const paise = abs % 100
  const decimals = paise || options.alwaysDecimals ? `.${String(paise).padStart(2, '0')}` : ''
  const sign = minor < 0 ? '-' : ''
  return `${sign}${info.symbol}${info.spaced ? ' ' : ''}${whole}${decimals}`
}

/** Short form for chart axes: ₹12.5L, ₹1.2Cr for Indian grouping; $12.5K, $1.2M otherwise. */
export function formatCurrencyCompact(minor: number, code: string): string {
  const info = currencyInfo(code)
  const value = Math.abs(minor) / 100
  const sign = minor < 0 ? '-' : ''
  const one = (n: number) => String(Math.round(n * 10) / 10)
  const steps: [number, string][] =
    info.grouping === 'indian'
      ? [
          [1e7, 'Cr'],
          [1e5, 'L'],
          [1e3, 'K'],
        ]
      : [
          [1e9, 'B'],
          [1e6, 'M'],
          [1e3, 'K'],
        ]
  const step = steps.find(([size]) => value >= size)
  const body = step ? `${one(value / step[0])}${step[1]}` : one(value)
  return `${sign}${info.symbol}${info.spaced ? ' ' : ''}${body}`
}
