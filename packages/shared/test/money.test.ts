import { describe, expect, it } from 'vitest'
import { formatMoney, fromMinor, moneySchema, positiveMoneySchema, prorateMinor, sumMinor, toMinor } from '../src/money'

describe('converting between decimal strings and paise', () => {
  it.each([
    ['10000', 1_000_000],
    ['10000.00', 1_000_000],
    ['10000.5', 1_000_050],
    ['10000.50', 1_000_050],
    ['0.01', 1],
    ['0', 0],
    ['4666.67', 466_667],
    ['-250.75', -25_075],
    ['9999999999999.99', 999_999_999_999_999],
  ])('%s → %i', (text, minor) => {
    expect(toMinor(text)).toBe(minor)
  })

  it.each([
    [1_000_000, '10000.00'],
    [1_000_050, '10000.50'],
    [1, '0.01'],
    [0, '0.00'],
    [-25_075, '-250.75'],
    [-5, '-0.05'],
  ])('%i → %s', (minor, text) => {
    expect(fromMinor(minor)).toBe(text)
  })

  it('accepts numbers that have at most two decimals', () => {
    expect(toMinor(10000)).toBe(1_000_000)
    expect(toMinor(10000.5)).toBe(1_000_050)
    expect(toMinor(0.1)).toBe(10)
    expect(toMinor(19.99)).toBe(1999)
  })

  it.each(['10000.001', '1,000', '₹500', 'abc', '', '1e3', '.5', '5.', 'NaN'])('rejects %s', (text) => {
    expect(() => toMinor(text)).toThrow(RangeError)
  })

  it('rejects a number with more than two decimals rather than rounding it', () => {
    expect(() => toMinor(10.005)).toThrow(RangeError)
    expect(() => toMinor(Number.NaN)).toThrow(RangeError)
    expect(() => toMinor(Number.POSITIVE_INFINITY)).toThrow(RangeError)
  })

  it('refuses fractional paise', () => {
    expect(() => fromMinor(10.5)).toThrow(RangeError)
  })

  it('never produces "-0.00"', () => {
    expect(fromMinor(toMinor('-0.00'))).toBe('0.00')
  })
})

describe('arithmetic is exact', () => {
  it('0.10 + 0.20 = 0.30 (which floating point gets wrong)', () => {
    expect(0.1 + 0.2).not.toBe(0.3)
    expect(fromMinor(toMinor('0.10') + toMinor('0.20'))).toBe('0.30')
  })

  it('three part-payments add up to the rent exactly', () => {
    const paid = sumMinor(['5000.00', '3000.00', '2000.00'].map(toMinor))
    expect(paid).toBe(toMinor('10000.00'))
    expect(fromMinor(toMinor('10000.00') - paid)).toBe('0.00')
  })

  it('survives a long run of small amounts', () => {
    const total = sumMinor(Array.from({ length: 1000 }, () => toMinor('0.10')))
    expect(fromMinor(total)).toBe('100.00')
  })
})

describe('proration rounds half-up to the paisa', () => {
  it.each([
    // amount, numerator, denominator, expected
    [1_000_000, 14, 30, 466_667], // 4666.666… → 4666.67
    [1_000_000, 15, 31, 483_871], // 4838.709… → 4838.71
    [1_000_000, 20, 29, 689_655], // 6896.551… → 6896.55
    [1_000_000, 19, 28, 678_571], // 6785.714… → 6785.71
    [1_000_000, 30, 30, 1_000_000],
    [1_000_000, 0, 30, 0],
    [100, 1, 3, 33],
    [100, 2, 3, 67],
    [1, 1, 2, 1], // exactly half rounds up
    [3, 1, 2, 2],
    [1, 1, 3, 0],
  ])('%i × %i ÷ %i = %i', (amount, numerator, denominator, expected) => {
    expect(prorateMinor(amount, numerator, denominator)).toBe(expected)
  })

  it('rejects nonsense', () => {
    expect(() => prorateMinor(100, 1, 0)).toThrow(RangeError)
    expect(() => prorateMinor(-100, 1, 2)).toThrow(RangeError)
    expect(() => prorateMinor(100.5, 1, 2)).toThrow(RangeError)
  })
})

describe('money schemas', () => {
  it('normalises to two decimals', () => {
    expect(moneySchema.parse('10000')).toBe('10000.00')
    expect(moneySchema.parse('10000.5')).toBe('10000.50')
    expect(moneySchema.parse(10000)).toBe('10000.00')
    expect(moneySchema.parse('0')).toBe('0.00')
  })

  it('rejects negatives, garbage and excess precision', () => {
    for (const bad of ['-1', 'ten', '1.999', null, undefined, {}]) {
      expect(moneySchema.safeParse(bad).success).toBe(false)
    }
  })

  it('the positive variant also rejects zero', () => {
    expect(positiveMoneySchema.safeParse('0.00').success).toBe(false)
    expect(positiveMoneySchema.safeParse('0.01').success).toBe(true)
  })
})

describe('display formatting', () => {
  it('formats rupees with Indian digit grouping', () => {
    expect(formatMoney('1000000.00')).toBe('₹10,00,000')
    expect(formatMoney('4666.67')).toBe('₹4,666.67')
    expect(formatMoney(1_000_050)).toBe('₹10,000.50')
  })
})
