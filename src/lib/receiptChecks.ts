// Same checks as public.receipt_issues in the database (which is the authority). Shown live while a person reviews.
import { formatCents } from './money'
import type { ReceiptFields } from './receiptParse'

export type Issue = { code: string; message: string }

export function receiptIssues(f: Partial<ReceiptFields>, today: string): Issue[] {
  const out: Issue[] = []
  const key = (f.merchant ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!key) out.push({ code: 'merchant_missing', message: 'Store or merchant name is missing.' })
  const d = f.date && /^\d{4}-\d{2}-\d{2}$/.test(f.date) && !Number.isNaN(Date.parse(f.date + 'T00:00:00Z'))
    && new Date(f.date + 'T00:00:00Z').toISOString().slice(0, 10) === f.date ? f.date : null
  if (!d) out.push({ code: 'date_missing', message: 'Purchase date is missing.' })
  else {
    const t = new Date(today + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + 1)
    if (d > t.toISOString().slice(0, 10)) out.push({ code: 'date_future', message: 'Purchase date is in the future.' })
  }
  const tot = f.total_cents ?? null
  if (tot == null) out.push({ code: 'total_missing', message: 'Total is missing.' })
  else if (tot <= 0) out.push({ code: 'total_not_positive', message: 'Total is zero or negative. Refunds are entered as corrections.' })

  const sub = f.subtotal_cents ?? null
  const tax = f.tax_cents ?? 0, tip = f.tip_cents ?? 0, fees = f.fees_cents ?? 0, disc = f.discount_cents ?? 0
  const items = f.items ?? []
  const bad = items.filter((i) => i.amount_cents == null || Number.isNaN(i.amount_cents)).length
  if (bad > 0) out.push({ code: 'item_amount_missing', message: 'An item line has no price.' })
  const itemsSum = items.reduce((a, i) => a + (i.amount_cents ?? 0), 0)
  if (items.length > 0 && bad === 0 && sub != null && itemsSum !== sub) {
    out.push({ code: 'items_vs_subtotal', message: `Items add up to ${plain(itemsSum)} but the subtotal says ${plain(sub)}.` })
  }
  if (items.length > 0 && bad === 0 && sub == null && tot != null && itemsSum + tax + tip + fees - disc !== tot) {
    out.push({ code: 'items_vs_total', message: `Items plus tax, tip and fees come to ${plain(itemsSum + tax + tip + fees - disc)} but the total says ${plain(tot)}.` })
  }
  if (sub != null && tot != null && sub + tax + tip + fees - disc !== tot) {
    out.push({ code: 'subtotal_vs_total', message: `Subtotal plus tax, tip and fees comes to ${plain(sub + tax + tip + fees - disc)} but the total says ${plain(tot)}.` })
  }
  if (Math.min(sub ?? 0, tax, tip, fees, disc) < 0) out.push({ code: 'negative_amount', message: 'An amount on the receipt is negative.' })
  return out
}

/** Plain-language help when the amounts don't add up: how much is unexplained and what to look at first. */
export function gapHint(f: Partial<ReceiptFields> | null | undefined): string | null {
  if (!f || f.total_cents == null || f.subtotal_cents == null) return null
  const gap = f.total_cents - (f.subtotal_cents + (f.tax_cents ?? 0) + (f.tip_cents ?? 0) + (f.fees_cents ?? 0) - (f.discount_cents ?? 0))
  if (gap === 0) return null
  if (gap < 0) return `The amounts read are ${formatCents(-gap)} more than the total. Look for a discount that was missed or an amount that was misread.`
  const tax = f.tax_cents ? `Only ${formatCents(f.tax_cents)} of tax was read, so a tax line may have been missed.` : 'No tax was read from this photo, so the tax is probably what is missing.'
  return `The receipt itself may be fine: ${formatCents(gap)} of the total was not read. ${tax} Compare with the photo.`
}

function plain(c: number): string { return formatCents(c).replace('$', '').replace(/,/g, '') }
