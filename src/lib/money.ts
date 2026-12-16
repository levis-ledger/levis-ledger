// Money helpers. All amounts are integer cents (docs/FINANCIAL_MODEL.md §1). The database re-checks everything;
// these functions only prepare proposals and must give the same answers as the SQL versions
// (public.split_by_weights / public.split_receipt), which tests/api.test.ts verifies.

/** "$12.34" from 1234. Negative amounts get a leading minus sign. */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : ''
  const a = Math.abs(cents)
  return `${sign}$${Math.floor(a / 100).toLocaleString('en-US')}.${String(a % 100).padStart(2, '0')}`
}

/** Parse what a person typed ("12", "12.5", "$1,234.56") into cents. Returns null if it is not a valid amount. */
export function parseCents(input: string): number | null {
  const s = input.trim().replace(/[$,\s]/g, '')
  if (!/^-?(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(s)) return null
  const neg = s.startsWith('-')
  const [whole, frac = ''] = s.replace('-', '').split('.')
  const cents = Number(whole || '0') * 100 + Number((frac + '00').slice(0, 2))
  if (!Number.isSafeInteger(cents)) return null
  return neg ? -cents : cents
}

/** "12.34" for an input box (no $ sign). */
export function centsToInput(cents: number | null | undefined): string {
  if (cents == null) return ''
  const a = Math.abs(cents)
  return `${cents < 0 ? '-' : ''}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`
}

/**
 * Largest-remainder split: parts proportional to weights that always add up exactly to total.
 * Leftover pennies go to the largest remainders; ties go to the earlier part. Same rule as public.split_by_weights.
 */
export function splitByWeights(total: number, weights: number[]): number[] {
  if (weights.length === 0) throw new Error('split needs at least one part')
  if (weights.some((w) => !Number.isInteger(w) || w < 0)) throw new Error('split weights must be whole and not negative')
  const tot = weights.reduce((a, b) => a + b, 0)
  if (tot === 0) {
    if (total === 0) return weights.map(() => 0)
    throw new Error('cannot split a non-zero amount over zero weights')
  }
  const sign = total < 0 ? -1 : 1
  const a = BigInt(Math.abs(total))
  const T = BigInt(tot)
  const parts = weights.map((w, i) => ({ i, base: (a * BigInt(w)) / T, rem: (a * BigInt(w)) % T }))
  let left = a - parts.reduce((s, p) => s + p.base, 0n)
  const order = [...parts].sort((x, y) => (y.rem > x.rem ? 1 : y.rem < x.rem ? -1 : x.i - y.i))
  const extra = new Set<number>()
  for (const p of order) {
    if (left <= 0n) break
    extra.add(p.i); left -= 1n
  }
  return parts.map((p) => sign * Number(p.base + (extra.has(p.i) ? 1n : 0n)))
}

export function splitEqual(total: number, n: number): number[] {
  return splitByWeights(total, Array.from({ length: n }, () => 1))
}

export type ReceiptItemInput = { amount_cents: number; taxable?: boolean }
export type ItemShare = { base: number; tax: number; tip: number; fees: number; discount: number; final: number }

/**
 * Spread tax (over taxable items), tip, fees and discount (over all items) in proportion to item cost.
 * Same rule as public.split_receipt. Finals add up to items + tax + tip + fees - discount exactly.
 */
export function splitReceipt(items: ReceiptItemInput[], tax = 0, tip = 0, fees = 0, discount = 0): ItemShare[] {
  if (items.length === 0) throw new Error('receipt needs at least one item')
  const amts = items.map((i) => i.amount_cents)
  if (amts.some((a) => !Number.isInteger(a) || a < 0)) throw new Error('item amounts must be zero or positive cents')
  const taxW = items.map((i) => (i.taxable === false ? 0 : i.amount_cents))
  const t = splitByWeights(tax, taxW)
  const p = splitByWeights(tip, amts)
  const f = splitByWeights(fees, amts)
  const d = splitByWeights(discount, amts)
  return amts.map((base, i) => ({ base, tax: t[i], tip: p[i], fees: f[i], discount: d[i], final: base + t[i] + p[i] + f[i] - d[i] }))
}
