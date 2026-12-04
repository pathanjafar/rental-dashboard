/**
 * Money is carried as a decimal string ("10000.00") in JSON and in the database
 * (NUMERIC), and as an integer number of minor units (paise) for arithmetic.
 * Nothing in this module — or anywhere else — does maths on floating-point rupees.
 *
 * Integer paise in a JS number are exact up to 9 × 10^15, i.e. ₹90 trillion.
 */
import { z } from 'zod'
import { DEFAULT_CURRENCY, formatCurrency } from './currency'

const PATTERN = /^(-?)(\d{1,13})(?:\.(\d{1,2}))?$/

/** "10000.5" → 1000050. Throws on anything that is not a plain decimal with at most 2 places. */
export function toMinor(value: string | number | { toString(): string }): number {
  const text = typeof value === 'number' ? numberToText(value) : String(value).trim()
  const match = PATTERN.exec(text)
  if (!match) throw new RangeError(`Not a valid money amount: ${JSON.stringify(text)}`)
  const whole = Number(match[2])
  const fraction = Number((match[3] ?? '').padEnd(2, '0'))
  const minor = whole * 100 + fraction
  return match[1] === '-' && minor !== 0 ? -minor : minor
}

/** 1000050 → "10000.50" */
export function fromMinor(minor: number): string {
  if (!Number.isInteger(minor)) throw new RangeError(`Minor units must be a whole number, got ${minor}`)
  const abs = Math.abs(minor)
  const text = `${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
  return minor < 0 ? `-${text}` : text
}

function numberToText(value: number): string {
  if (!Number.isFinite(value)) throw new RangeError(`Not a valid money amount: ${value}`)
  const rounded = Math.round(value * 100) / 100
  // A number carrying more than 2 decimals is a caller bug, not something to round away silently.
  if (Math.abs(rounded - value) > 1e-9) throw new RangeError(`Money amount has more than 2 decimal places: ${value}`)
  return rounded.toFixed(2)
}

export function isMoney(value: unknown): boolean {
  try {
    toMinor(value as string)
    return true
  } catch {
    return false
  }
}

/**
 * `amount × numerator ÷ denominator`, rounded half-up to the nearest paisa.
 * Used for proration: rent × days occupied ÷ days in the period.
 */
export function prorateMinor(amountMinor: number, numerator: number, denominator: number): number {
  if (!Number.isInteger(amountMinor) || !Number.isInteger(numerator) || !Number.isInteger(denominator)) {
    throw new RangeError('prorateMinor needs whole numbers')
  }
  if (denominator <= 0) throw new RangeError('Denominator must be positive')
  if (amountMinor < 0 || numerator < 0) throw new RangeError('Proration inputs must not be negative')
  return Math.floor((2 * amountMinor * numerator + denominator) / (2 * denominator))
}

export function sumMinor(values: Iterable<number>): number {
  let total = 0
  for (const v of values) total += v
  return total
}

/** For display only. A number is minor units; a string is a decimal amount. */
export function formatMoney(amount: string | number, currency: string = DEFAULT_CURRENCY): string {
  return formatCurrency(typeof amount === 'number' ? amount : toMinor(amount), currency)
}

/** Accepts "10000", "10000.5", 10000 or 10000.5 and normalises to "10000.00". Rejects negatives. */
export const moneySchema = z
  .union([z.string(), z.number()])
  .refine((v) => isMoney(v) && toMinor(v) >= 0, { message: 'Enter an amount with at most 2 decimal places' })
  .transform((v) => fromMinor(toMinor(v)))

/** As {@link moneySchema}, and must be greater than zero. */
export const positiveMoneySchema = moneySchema.refine((v) => toMinor(v) > 0, {
  message: 'Amount must be greater than zero',
})
