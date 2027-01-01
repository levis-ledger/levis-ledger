import { describe, expect, it } from 'vitest'
import { gapHint, receiptIssues } from './receiptChecks'
import { findDates, parseReceiptText } from './receiptParse'

import gas from './fixtures/gas.txt?raw'
import ocrMessy from './fixtures/ocr_messy.txt?raw'
import restaurant from './fixtures/restaurant.txt?raw'
import restaurantSigned from './fixtures/restaurant_signed.txt?raw'
import targetDiscount from './fixtures/target_discount.txt?raw'
import walmart from './fixtures/walmart.txt?raw'

const FX: Record<string, string> = { 'gas.txt': gas, 'ocr_messy.txt': ocrMessy, 'restaurant.txt': restaurant,
  'restaurant_signed.txt': restaurantSigned, 'target_discount.txt': targetDiscount, 'walmart.txt': walmart }
const fx = (n: string) => FX[n]
const TODAY = '2026-12-16'

describe('receipt text rules (tier 2)', () => {
  it('reads a Walmart receipt: items, tax flags, subtotal, tax, total, card, date', () => {
    const f = parseReceiptText(fx('walmart.txt'), TODAY)
    expect(f.merchant).toBe('Walmart')
    expect(f.date).toBe('2026-12-09')
    expect(f.time).toBe('18:42')
    expect(f.items.map((i) => i.amount_cents)).toEqual([248, 697, 428, 1288])
    expect(f.items.map((i) => i.taxable)).toEqual([false, true, false, true])
    expect([f.subtotal_cents, f.tax_cents, f.total_cents]).toEqual([2661, 144, 2805])
    expect(f.card_last4).toBe('4821')
    expect(f.receipt_number).toBe('04521')
    expect(receiptIssues(f, TODAY)).toEqual([])
  })

  it('reads a restaurant check and ignores suggested-tip lines and blank tip/total lines', () => {
    const f = parseReceiptText(fx('restaurant.txt'), TODAY)
    expect(f.merchant).toBe('Olive Garden')
    expect([f.date, f.time]).toEqual(['2026-12-11', '19:48'])
    expect(f.items).toHaveLength(5)
    expect(f.items[3]).toMatchObject({ description: 'Soft Drink', quantity: 2, amount_cents: 658 })
    expect([f.subtotal_cents, f.tax_cents, f.tip_cents, f.total_cents]).toEqual([9054, 656, null, 9710])
    expect(f.receipt_number).toBe('4417')
    expect(receiptIssues(f, TODAY)).toEqual([])
  })

  it('a signed slip with a tip: picks the total that includes the tip because the arithmetic supports it', () => {
    const f = parseReceiptText(fx('restaurant_signed.txt'), TODAY)
    expect(f.merchant).toBe('Five Guys')
    expect([f.subtotal_cents, f.tax_cents, f.tip_cents, f.total_cents]).toEqual([1677, 126, 300, 2103])
    expect(f.card_last4).toBe('1188')
    expect(f.receipt_number).toBe('127')
    expect(receiptIssues(f, TODAY)).toEqual([])
  })

  it('reads a gas receipt without mistaking gallons or price per gallon for money', () => {
    const f = parseReceiptText(fx('gas.txt'), TODAY)
    expect(f.merchant).toBe('Shell')
    expect([f.date, f.time]).toEqual(['2026-12-14', '08:15'])
    expect(f.total_cents).toBe(3289)
    expect(f.items).toEqual([])
    expect(f.card_last4).toBe('5531')
    expect(f.payment_hint).toBe('card')
  })

  it('copes with common OCR mistakes (O for 0, S for 5, comma for decimal point)', () => {
    const f = parseReceiptText(fx('ocr_messy.txt'), TODAY)
    expect(f.merchant).toBe('Chick-fil-A')
    expect(f.date).toBe('2026-12-10')
    expect(f.items.map((i) => i.amount_cents)).toEqual([695, 285, 309])
    expect([f.subtotal_cents, f.tax_cents, f.total_cents]).toEqual([1289, 103, 1392])
    expect(f.card_last4).toBe('4821')
    expect(receiptIssues(f, TODAY)).toEqual([])
  })

  it('applies an item discount to the item above it so items still match the subtotal', () => {
    const f = parseReceiptText(fx('target_discount.txt'), TODAY)
    expect(f.merchant).toBe('Target')
    expect(f.items.map((i) => [i.amount_cents, i.taxable])).toEqual([[3599, true], [379, false]])
    expect(f.items[0].description).toContain('less 4.00')
    expect([f.subtotal_cents, f.tax_cents, f.discount_cents, f.total_cents]).toEqual([3978, 261, null, 4239])
    expect(f.card_last4).toBe('4821')
    expect(f.receipt_number).toBe('2-7714-0092-0144-1215-5')
    expect(receiptIssues(f, TODAY)).toEqual([])
  })

  it('never invents amounts: unreadable text gives empty fields and the gaps are flagged', () => {
    const f = parseReceiptText('~~ ### @@ \n  .. ,, \n', TODAY)
    expect(f.total_cents).toBeNull()
    expect(f.items).toEqual([])
    expect(receiptIssues(f, TODAY).map((i) => i.code).sort()).toEqual(['date_missing', 'merchant_missing', 'total_missing'])
  })

  it('flags a total that does not add up instead of fixing it', () => {
    const f = parseReceiptText('Corner Cafe\n12/02/2026\nCoffee 3.00\nSubtotal 3.00\nTax 0.21\nTotal 3.12\n', TODAY)
    expect(f.total_cents).toBe(312)
    expect(receiptIssues(f, TODAY).map((i) => i.code)).toEqual(['subtotal_vs_total'])
  })

  it('counts both taxes when one has a stray mark after it and the other lost its decimal point (real receipt)', () => {
    const head = 'The Potting Bench\nDecember 23,2026\nHoya Compacta   $34.00\n2" Succulent   $8.00\nCalathea Assorted   $12.00\nMini African Violet   $9.00\nSubtotal   $63.00\n'
    for (const mark of ['       \\', '       X', '']) {
      const f = parseReceiptText(`${head}County Tax (1%)   $0.63${mark}\nFL sales tax (6%)      $378\nTotal   $67.41\n`, '2027-01-01')
      expect([f.subtotal_cents, f.tax_cents, f.total_cents]).toEqual([6300, 441, 6741])
      expect(receiptIssues(f, '2027-01-01')).toEqual([])
      expect(gapHint(f)).toBeNull()
    }
    // A misread tax that doesn't make the receipt add up is never used: it stays flagged, and the hint points at tax.
    const bad = parseReceiptText(`${head}County Tax (1%)   $0.63\nFL sales tax (6%)   $318\nTotal   $67.41\n`, '2027-01-01')
    expect(bad.tax_cents).toBe(63)
    expect(receiptIssues(bad, '2027-01-01').map((i) => i.code)).toEqual(['subtotal_vs_total'])
    expect(gapHint(bad)).toContain('$3.78 of the total was not read. Only $0.63 of tax was read')
    expect(gapHint({ ...bad, tax_cents: null })).toContain('No tax was read')
  })

  it('reads the date formats receipts use and ignores impossible or future dates', () => {
    expect(findDates('12/09/26 18:42')).toEqual(['2026-12-09'])
    expect(findDates('2026-12-09')).toEqual(['2026-12-09'])
    expect(findDates('Dec 9, 2026')).toEqual(['2026-12-09'])
    expect(findDates('251 3rd StSW     December 23,2026')).toEqual(['2026-12-23'])   // real receipt: no space after the comma
    expect(findDates('December 23, 2026')).toEqual(['2026-12-23'])
    expect(findDates('09-Dec-2026')).toEqual(['2026-12-09'])
    expect(findDates('13/45/2026')).toEqual([])
    expect(parseReceiptText('Store\n01/05/2027\n12/01/2026\nTotal 1.00', TODAY).date).toBe('2026-12-01')
  })

  it('order-level discount and service fee are kept separate and checked', () => {
    const f = parseReceiptText('Pizza Place\n12/05/2026\nLarge Pizza 18.00\nWings 12.00\nSubtotal 30.00\nCoupon 5.00-\nDelivery Fee 3.99\nTax 1.81\nTotal 30.80\n', TODAY)
    expect([f.subtotal_cents, f.discount_cents, f.fees_cents, f.tax_cents, f.total_cents]).toEqual([3000, 500, 399, 181, 3080])
    expect(receiptIssues(f, TODAY)).toEqual([])
  })
})
