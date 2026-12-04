import { describe, expect, it } from 'vitest'
import { CURRENCIES, CURRENCY_CODES, currencyInfo, formatCurrency, formatCurrencyCompact, isCurrencyCode } from '../src/currency'
import { formatMoney } from '../src/money'
import { updateSettingsSchema } from '../src/schemas/settings'

describe('formatting amounts in the chosen currency', () => {
  it.each([
    [1_000_000, 'INR', '₹10,000'],
    [100_000_000, 'INR', '₹10,00,000'],
    [466_667, 'INR', '₹4,666.67'],
    [100_000_000, 'USD', '$1,000,000'],
    [123_450, 'USD', '$1,234.50'],
    [500_000, 'AED', 'AED 5,000'],
    [99, 'GBP', '£0.99'],
    [1_234_567_89, 'EUR', '€1,234,567.89'],
    [100_000_000, 'BDT', '৳10,00,000'],
    [250_000, 'LKR', 'Rs 2,500'],
    [0, 'SGD', 'S$0'],
    [-25_075, 'INR', '-₹250.75'],
  ])('%i minor units in %s → %s', (minor, code, text) => {
    expect(formatCurrency(minor, code)).toBe(text)
  })

  it('can always show two decimals', () => {
    expect(formatCurrency(1_000_000, 'USD', { alwaysDecimals: true })).toBe('$10,000.00')
  })

  it('falls back to rupees for an unknown code instead of failing', () => {
    expect(formatCurrency(100, 'XYZ')).toBe('₹1')
    expect(currencyInfo(null).code).toBe('INR')
  })

  it('formatMoney uses the same formatter and still defaults to INR', () => {
    expect(formatMoney('1000000.00')).toBe('₹10,00,000')
    expect(formatMoney('1000000.00', 'USD')).toBe('$1,000,000')
    expect(formatMoney(1_000_050, 'GBP')).toBe('£10,000.50')
  })
})

describe('compact amounts for chart axes', () => {
  it.each([
    [125_000_000, 'INR', '₹12.5L'],
    [1_200_000_000, 'INR', '₹1.2Cr'],
    [5_000_000, 'INR', '₹50K'],
    [125_000_000, 'USD', '$1.3M'],
    [5_000_000, 'USD', '$50K'],
    [250_000_000_000, 'AED', 'AED 2.5B'],
    [50_000, 'EUR', '€500'],
    [-5_000_000, 'GBP', '-£50K'],
  ])('%i in %s → %s', (minor, code, text) => {
    expect(formatCurrencyCompact(minor, code)).toBe(text)
  })
})

describe('the list of currencies', () => {
  it('has unique codes and a symbol for each', () => {
    expect(new Set(CURRENCY_CODES).size).toBe(CURRENCIES.length)
    expect(CURRENCIES.every((c) => c.symbol.length > 0 && /^[A-Z]{3}$/.test(c.code))).toBe(true)
  })

  it('offers only currencies with two decimals, matching how amounts are stored', () => {
    for (const code of ['JPY', 'KWD', 'BHD', 'OMR']) expect(isCurrencyCode(code)).toBe(false)
  })

  it('settings accept a supported code in any case and reject others', () => {
    expect(updateSettingsSchema.parse({ currency: 'usd' })).toEqual({ currency: 'USD' })
    expect(updateSettingsSchema.safeParse({ currency: 'JPY' }).success).toBe(false)
    expect(updateSettingsSchema.safeParse({ currency: 'RUPEE' }).success).toBe(false)
  })
})
