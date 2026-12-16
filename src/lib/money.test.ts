import { describe, expect, it } from 'vitest'
import { centsToInput, formatCents, parseCents, splitByWeights, splitEqual, splitReceipt } from './money'

describe('money helpers (integer cents)', () => {
  it('formats and parses amounts exactly', () => {
    expect(formatCents(123456)).toBe('$1,234.56')
    expect(formatCents(-5)).toBe('-$0.05')
    expect(parseCents('$1,234.56')).toBe(123456)
    expect(parseCents('12.5')).toBe(1250)
    expect(parseCents('.07')).toBe(7)
    expect(parseCents('0.1')).toBe(10)
    expect(parseCents('12.345')).toBeNull()
    expect(parseCents('abc')).toBeNull()
    expect(centsToInput(1205)).toBe('12.05')
  })

  it('splits equally with pennies going to the earlier parts and an exact sum', () => {
    expect(splitEqual(10000, 3)).toEqual([3334, 3333, 3333])
    expect(splitEqual(-100, 3)).toEqual([-34, -33, -33])
    expect(splitEqual(1, 4)).toEqual([1, 0, 0, 0])
  })

  it('largest-remainder split matches the database rule', () => {
    expect(splitByWeights(1000, [1, 1, 1])).toEqual([334, 333, 333])
    expect(splitByWeights(656, [1999, 2149, 2399, 658, 1849])).toEqual([145, 156, 174, 47, 134])  // same as SQL split_by_weights
    expect(splitByWeights(0, [0, 0])).toEqual([0, 0])
    expect(() => splitByWeights(5, [0, 0])).toThrow()
  })

  it('spreads tax over taxable items only and tip over all items, totals exact (spec §16)', () => {
    const r = splitReceipt([{ amount_cents: 2500 }, { amount_cents: 7500 }, { amount_cents: 1000, taxable: false }], 700, 1500, 0, 300)
    expect(r.map((x) => x.tax)).toEqual([175, 525, 0])
    expect(r.reduce((a, x) => a + x.final, 0)).toBe(11000 + 700 + 1500 - 300)
  })

  it('randomised: every split always adds up exactly', () => {
    for (let n = 0; n < 500; n++) {
      const items = Array.from({ length: 1 + (n % 7) }, (_, i) => ({ amount_cents: ((n * 7919 + i * 104729) % 5000) + 1 }))
      const r = splitReceipt(items, n % 997, (n * 13) % 2003, n % 3, n % 5)
      const sum = items.reduce((a, i) => a + i.amount_cents, 0) + (n % 997) + ((n * 13) % 2003) + (n % 3) - (n % 5)
      expect(r.reduce((a, x) => a + x.final, 0)).toBe(sum)
    }
  })
})
