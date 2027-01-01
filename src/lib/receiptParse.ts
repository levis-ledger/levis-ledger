// Tier 2 of receipt reading (spec §15): deterministic rules that turn OCR / PDF / email text into proposed fields.
// Rules only PROPOSE. Nothing here invents an amount: every number comes from the text. When the text offers several
// candidates (for example two "TOTAL" lines), the one consistent with the receipt's own arithmetic is preferred.
// A person always confirms before anything reaches the ledger.

export type ParsedItem = { description: string; quantity: number | null; amount_cents: number; taxable: boolean }
export type ReceiptFields = {
  merchant: string | null
  date: string | null           // YYYY-MM-DD
  time: string | null           // HH:MM (24h)
  receipt_number: string | null
  card_last4: string | null
  payment_hint: 'card' | 'cash' | null
  items: ParsedItem[]
  subtotal_cents: number | null
  tax_cents: number | null
  tip_cents: number | null
  fees_cents: number | null
  discount_cents: number | null
  total_cents: number | null
}

export const PARSER_VERSION = 'rules v3'

// Well-known chains. Logos are often unreadable, but the name usually appears somewhere in the text
// ("Thank you for shopping at Walmart", "walmart.com"). Matching is on letters only.
const KNOWN_MERCHANTS: [RegExp, string][] = [
  [/wal-?mart|walmart/, 'Walmart'], [/target/, 'Target'], [/chick-?fil-?a/, 'Chick-fil-A'], [/mcdonald/, "McDonald's"],
  [/starbucks/, 'Starbucks'], [/wendy'?s/, "Wendy's"], [/taco ?bell/, 'Taco Bell'], [/chipotle/, 'Chipotle'],
  [/dunkin/, "Dunkin'"], [/burger ?king/, 'Burger King'], [/panera/, 'Panera Bread'], [/subway/, 'Subway'],
  [/five ?guys/, 'Five Guys'], [/olive ?garden/, 'Olive Garden'], [/applebee/, "Applebee's"], [/chili'?s/, "Chili's"],
  [/texas ?roadhouse/, 'Texas Roadhouse'], [/cook ?out/, 'Cook Out'], [/zaxby/, "Zaxby's"], [/bojangles/, 'Bojangles'],
  [/raising ?cane/, "Raising Cane's"], [/popeyes/, 'Popeyes'], [/domino'?s/, "Domino's"], [/pizza ?hut/, 'Pizza Hut'],
  [/papa ?john/, "Papa John's"], [/sonic drive/, 'Sonic'], [/arby'?s/, "Arby's"], [/jersey ?mike/, "Jersey Mike's"],
  [/firehouse ?subs/, 'Firehouse Subs'], [/waffle ?house/, 'Waffle House'], [/cracker ?barrel/, 'Cracker Barrel'],
  [/shell\b/, 'Shell'], [/exxon/, 'Exxon'], [/mobil\b/, 'Mobil'], [/chevron/, 'Chevron'], [/sunoco/, 'Sunoco'],
  [/\bbp\b/, 'BP'], [/wawa/, 'Wawa'], [/sheetz/, 'Sheetz'], [/circle ?k/, 'Circle K'], [/quiktrip|\bqt\b/, 'QuikTrip'],
  [/racetrac/, 'RaceTrac'], [/publix/, 'Publix'], [/kroger/, 'Kroger'], [/harris ?teeter/, 'Harris Teeter'],
  [/food ?lion/, 'Food Lion'], [/aldi/, 'Aldi'], [/lidl/, 'Lidl'], [/trader ?joe/, "Trader Joe's"], [/whole ?foods/, 'Whole Foods'],
  [/costco/, 'Costco'], [/sam'?s ?club/, "Sam's Club"], [/\bcvs\b/, 'CVS'], [/walgreens/, 'Walgreens'],
  [/home ?depot/, 'Home Depot'], [/lowe'?s/, "Lowe's"], [/best ?buy/, 'Best Buy'], [/gamestop/, 'GameStop'],
  [/dick'?s sporting/, "Dick's Sporting Goods"], [/old ?navy/, 'Old Navy'], [/\bgap\b/, 'Gap'], [/nike/, 'Nike'],
  [/amazon/, 'Amazon'], [/autozone/, 'AutoZone'], [/advance ?auto/, 'Advance Auto Parts'], [/o'?reilly/, "O'Reilly Auto Parts"],
  [/jiffy ?lube/, 'Jiffy Lube'], [/valvoline/, 'Valvoline'], [/regal\b/, 'Regal'], [/\bamc\b/, 'AMC'],
  [/dollar ?general/, 'Dollar General'], [/dollar ?tree/, 'Dollar Tree'], [/family ?dollar/, 'Family Dollar'],
  [/marshalls/, 'Marshalls'], [/t\.?j\.? ?maxx/, 'TJ Maxx'], [/ross dress/, 'Ross'], [/kohl'?s/, "Kohl's"],
]

const WORDS_NOT_MERCHANT = /\b(welcome|receipt|store|st#|str|register|reg|cashier|server|table|guest|order|ticket|check|tel|phone|www|http|date|time|thank|copy|customer|merchant|terminal|invoice|sale|duplicate)\b/i
const ADDRESS = /\d+\s+\w+.*\b(st|street|rd|road|ave|avenue|blvd|hwy|highway|pkwy|parkway|dr|drive|ln|lane|ct|way|pl|plaza|suite|ste)\b\.?/i
const CITY_STATE_ZIP = /\b[A-Z]{2}\s*\d{5}(-\d{4})?\b/
const PHONE = /\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/

// A price at the end of a line: "4.99", "$4.99", "4.99 T", "1,234.56", "2.00-", "-2.00", "4,99" (OCR comma).
const PRICE_AT_END = /(-|\()?\s?\$?\s?(\d{1,3}(?:,\d{3})+|\d{1,6})\s?[.,]\s?(\d{2})\)?\s?(-)?(?:\s+[A-Z]{1,2}\b)?\s*$/
const PRICE_ANY = /\$?\s?(\d{1,3}(?:,\d{3})+|\d{1,6})[.,](\d{2})\b/g

function fixOcrDigits(line: string): string {
  // Inside number-like runs, OCR often reads 0 as O, 1 as l/I, 5 as S. Only fix characters wedged between digits
  // or a digit and a decimal point, never whole words.
  return line
    .replace(/(?<=\d)[Oo](?=[\d.,/:-])|(?<=[\d.,/:])[Oo](?=\d)/g, '0')
    .replace(/(?<=\d)[lI|](?=[\d.,/:-])|(?<=[\d.,/:])[lI|](?=\d)/g, '1')
    .replace(/(?<=\d)S(?=\d)|(?<=\d[.,]\d)S\b/g, '5')
}

function priceAtEnd(line: string): { cents: number; negative: boolean; rest: string } | null {
  // A shadow or the paper's edge is often read as a stray mark after the price ("$0.63       \\"). Drop it.
  const fixed = fixOcrDigits(line).replace(/(?<=\d)\s+[\\|/~'"`_.,;:=]+\s*$/, '')
  const m = fixed.match(PRICE_AT_END)
  if (!m) return null
  const whole = m[2].replace(/,/g, '')
  const cents = Number(whole) * 100 + Number(m[3])
  const negative = Boolean(m[1]) || Boolean(m[4])
  return { cents, negative, rest: fixed.slice(0, m.index).trim() }
}

const KW = {
  subtotal: /\b(sub\s*-?\s*total|subttl|sub\s*ttl|merchandise\s+total|food\s+total|items?\s+total|net\s+total)\b/i,
  total: /\b(grand\s+total|total\s+due|amount\s+due|balance\s+due|total\s+amount|total|amount|ttl)\b/i,
  strongTotal: /\b(grand\s+total|total\s+due|amount\s+due|balance\s+due|total\s+amount|order\s+total|total\s+charged)\b/i,
  notTotal: /\b(sub\s*-?\s*total|subttl|tax|savings|saved|discount|items?\s+sold|number\s+of\s+items|tip|gratuity|points|rewards|change|tender|cash\s+back|before|pre-?tax)\b/i,
  tax: /\b(tax|hst|gst|pst|vat)\b/i,
  notTax: /\b(before\s+tax|pre-?tax|tax\s*exempt|tax\s*id|non-?tax|excl)/i,
  taxTotal: /\b(total\s+tax|tax\s+total)\b/i,
  tip: /\b(tip|gratuity|grat)\b/i,
  tipSuggestion: /(suggest|%|\bpercent\b|guide|calculat)/i,
  fees: /\b(service\s+(charge|fee)|delivery\s+fee|bag\s+fee|convenience\s+fee|surcharge|booking\s+fee|fee)\b/i,
  discount: /\b(discount|coupon|promo|markdown|price\s+cut|savings|off\b|rewards?\s+redeemed)\b/i,
  discountSummary: /\b(you\s+saved|total\s+savings|your\s+savings|saved\s+today|savings\s+total)\b/i,
  payment: /\b(visa|mastercard|master\s*card|mc|amex|american\s+express|discover|debit|credit|cash|change|tend(er|ered)?|card|chip|contactless|apple\s*pay|google\s*pay|approved|auth|approval|ref\s*#?|entry\s+method|aid|tvr|balance\s+remaining)\b/i,
  cash: /\bcash\b/i,
  card: /\b(visa|mastercard|master\s*card|amex|american\s+express|discover|debit|credit|card|chip|contactless|apple\s*pay|google\s*pay)\b/i,
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
}

function validDate(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCMonth() !== m - 1) return null
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

export function findDates(text: string): string[] {
  const out: string[] = []
  const t = fixOcrDigits(text)
  for (const m of t.matchAll(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g)) {
    const v = validDate(+m[1], +m[2], +m[3]); if (v) out.push(v)
  }
  for (const m of t.matchAll(/\b(\d{1,2})\s?[-/.]\s?(\d{1,2})\s?[-/.]\s?(\d{4}|\d{2})\b/g)) {
    const v = validDate(+m[3], +m[1], +m[2]); if (v) out.push(v)      // US order: month/day/year
  }
  for (const m of t.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s*(\d{1,2})(?:\s*[,.]\s*|\s+)(\d{4})\b/gi)) {
    const v = validDate(+m[3], MONTHS[m[1].toLowerCase()], +m[2]); if (v) out.push(v)
  }
  for (const m of t.matchAll(/\b(\d{1,2})[\s-](jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*[\s-,]+(\d{4}|\d{2})\b/gi)) {
    const v = validDate(+m[3], MONTHS[m[2].toLowerCase()], +m[1]); if (v) out.push(v)
  }
  return out
}

function findTime(text: string): string | null {
  const m = fixOcrDigits(text).match(/\b([01]?\d|2[0-3])\s?:\s?([0-5]\d)(?::[0-5]\d)?\s*([AaPp])\.?\s?[Mm]?\b/)
    ?? fixOcrDigits(text).match(/\b([01]?\d|2[0-3])\s?:\s?([0-5]\d)(?::[0-5]\d)?\b/)
  if (!m) return null
  let h = Number(m[1])
  const ap = m[3]?.toLowerCase()
  if (ap === 'p' && h < 12) h += 12
  if (ap === 'a' && h === 12) h = 0
  return `${String(h).padStart(2, '0')}:${m[2]}`
}

export function knownMerchant(text: string): string | null {
  const low = text.toLowerCase()
  for (const [re, name] of KNOWN_MERCHANTS) if (re.test(low)) return name
  return null
}

function guessMerchant(lines: string[]): string | null {
  for (const raw of lines.slice(0, 8)) {
    const line = raw.trim()
    const letters = (line.match(/[A-Za-z]/g) ?? []).length
    if (letters < 3 || letters / line.length < 0.5) continue
    if (ADDRESS.test(line) || CITY_STATE_ZIP.test(line) || PHONE.test(line) || priceAtEnd(line)) continue
    if (WORDS_NOT_MERCHANT.test(line) || findDates(line).length) continue
    return line.replace(/\s{2,}/g, ' ').replace(/[^\w&'.\- ]/g, '').trim().slice(0, 120) || null
  }
  return null
}

function findReceiptNumber(text: string): string | null {
  const m = text.match(/\b(?:receipt|rec|trans(?:action)?|order|check|chk|ticket|invoice|ref|tran|tr)\s*(?:#|no\.?|num(?:ber)?|id)\s*:?\s*([A-Z0-9][A-Z0-9-]{2,24})\b/i)
    ?? text.match(/\b(?:receipt|order|check|invoice)\s*:\s*([A-Z0-9][A-Z0-9-]{2,24})\b/i)
  return m ? m[1].toUpperCase() : null
}

function findCardLast4(text: string): string | null {
  const m = text.match(/(?:[*xX#•]{2,}[\s-]*|\*\s?|ending\s+(?:in\s+)?|acct\s*#?\s*:?\s*[*xX]*|card\s*#?\s*:?\s*[*xX]+)(\d{4})\b/)
  if (m) return m[1]
  // OCR often turns the masking stars into letters ("**x% %aks wax 4821"). On a card line, take the last
  // stand-alone group of exactly four digits.
  for (const line of text.split(/\r?\n/)) {
    if (!/\b(visa|mastercard|master\s*card|amex|discover|debit|credit|acct|account|card)\b/i.test(line)) continue
    const fixed = fixOcrDigits(line).replace(/(?<=\d)[\]|](?=\s|$)/g, '1')
    const groups = [...fixed.matchAll(/(?<![\d.,/:])(\d{4})(?![\d.,/:])/g)]
    if (groups.length) return groups[groups.length - 1][1]
  }
  return null
}

/** Turn receipt text into proposed fields. `today` (YYYY-MM-DD) rejects impossible future dates. */
export function parseReceiptText(text: string, today?: string): ReceiptFields {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim().length > 0)
  const f: ReceiptFields = {
    merchant: knownMerchant(text) ?? guessMerchant(lines), date: null, time: findTime(text),
    receipt_number: findReceiptNumber(text), card_last4: findCardLast4(text),
    payment_hint: KW.card.test(text) ? 'card' : KW.cash.test(text) ? 'cash' : null,
    items: [], subtotal_cents: null, tax_cents: null, tip_cents: null, fees_cents: null, discount_cents: null, total_cents: null,
  }
  const dates = findDates(text).filter((d) => !today || d <= addDays(today, 1))
  f.date = dates[0] ?? null

  const subtotals: number[] = []
  const totals: { cents: number; strong: boolean; idx: number }[] = []
  const taxes: number[] = []
  const taxesNoPoint: number[] = []   // tax lines whose decimal point was not read ("$378" for $3.78)
  let taxTotal: number | null = null
  let tip: number | null = null
  let fees = 0, feesSeen = false
  let discount = 0, discountSeen = false
  let pastTotals = false
  let lastWasItem = false

  lines.forEach((line, idx) => {
    const p = priceAtEnd(line)
    const label = p ? p.rest : line
    if (!p) {
      const m = fixOcrDigits(line).match(/^(.*?)\$\s?(\d{3,5})\s*$/)
      if (m && KW.tax.test(m[1]) && !KW.notTax.test(m[1]) && !KW.total.test(m[1])) taxesNoPoint.push(Number(m[2]))
      return
    }
    const wasItem = lastWasItem
    lastWasItem = false
    if (KW.subtotal.test(label)) { subtotals.push(p.cents); return }
    if (KW.tip.test(label)) {
      if (!KW.tipSuggestion.test(line)) tip = p.cents
      return
    }
    if (KW.tax.test(label) && !KW.notTax.test(label) && !KW.strongTotal.test(label)) {
      if (KW.taxTotal.test(label)) taxTotal = p.cents
      else if (!/\btotal\b/i.test(label) || /\btax\b/i.test(label)) taxes.push(p.cents)
      return
    }
    if (KW.discountSummary.test(label)) return
    if (KW.total.test(label) && !KW.notTotal.test(label)) {
      totals.push({ cents: p.cents, strong: KW.strongTotal.test(label), idx }); pastTotals = true
      return
    }
    if (KW.fees.test(label) && !KW.payment.test(label)) { fees += p.cents; feesSeen = true; return }
    if (pastTotals || KW.payment.test(label)) return           // tender, change, card slips: not items
    if (p.negative || KW.discount.test(label)) {
      // An item-level discount printed under the item it belongs to (before any subtotal) reduces that item, so the
      // items still add up to the printed subtotal. Otherwise it is an order-level discount.
      const prev = f.items[f.items.length - 1]
      if (prev && !subtotals.length && wasItem && prev.amount_cents >= p.cents) {
        prev.amount_cents -= p.cents
        prev.description = `${prev.description} (less ${(p.cents / 100).toFixed(2)} ${label.replace(/[^A-Za-z0-9% ]/g, '').trim()})`.slice(0, 200)
      } else { discount += p.cents; discountSeen = true }
      lastWasItem = false
      return
    }
    let desc = label.replace(/^[\s*#.:-]+/, '').trim()
    let flags = line.trim().match(/\s([A-Z]{1,2})\s*$/)?.[1] ?? ''
    const before = desc.match(/\s(N|NT|T|X|F|E|Z)$/)          // Target-style flag printed before the price
    if (before) { flags = flags || before[1]; desc = desc.slice(0, before.index).trim() }
    const letters = (desc.match(/[A-Za-z]/g) ?? []).length
    if (letters < 2) return
    if (findDates(desc).length || PHONE.test(desc)) return
    const q = desc.match(/^(\d{1,2})\s*(?:[xX@]\s*|\s+)(?=[A-Za-z])/) ?? desc.match(/\bqty:?\s*(\d{1,3})\b/i)
    lastWasItem = true
    f.items.push({
      description: desc.replace(/^(\d{1,2})\s*[xX@]?\s+(?=[A-Za-z])/, '').replace(/\s{2,}/g, ' ').slice(0, 200),
      quantity: q ? Number(q[1]) : null,
      amount_cents: p.cents,
      taxable: !/^(N|NT|E|F|Z)$/.test(flags),   // common "not taxable" flags on US receipts
    })
  })

  f.subtotal_cents = subtotals.length ? subtotals[subtotals.length - 1] : null
  f.tax_cents = taxTotal ?? (taxes.length ? taxes.reduce((a, b) => a + b, 0) : null)
  f.tip_cents = tip
  f.fees_cents = feesSeen ? fees : null
  f.discount_cents = discountSeen ? discount : null

  // A tax with no decimal point is used only when it makes the receipt add up to a printed total exactly.
  // Otherwise it stays out and the mismatch is flagged.
  if (taxesNoPoint.length && taxTotal == null && f.subtotal_cents != null) {
    const tax = (f.tax_cents ?? 0) + taxesNoPoint.reduce((a, b) => a + b, 0)
    const sum = f.subtotal_cents + tax + (f.tip_cents ?? 0) + (f.fees_cents ?? 0) - (f.discount_cents ?? 0)
    if (totals.some((t) => t.cents === sum)) f.tax_cents = tax
  }

  // Choose the total. Prefer one that the receipt's own arithmetic supports, then "amount due"-style labels,
  // then the largest "total" (restaurant slips print the pre-tip total, then the total with tip).
  if (totals.length) {
    const extra = (f.tax_cents ?? 0) + (f.tip_cents ?? 0) + (f.fees_cents ?? 0) - (f.discount_cents ?? 0)
    const consistent = f.subtotal_cents != null ? totals.filter((t) => t.cents === f.subtotal_cents! + extra) : []
    const pick = consistent[0] ?? totals.find((t) => t.strong) ?? [...totals].sort((a, b) => b.cents - a.cents)[0]
    f.total_cents = pick.cents
  }
  // If the subtotal line was missed but items + tax match the total, don't flag a phantom subtotal problem.
  return f
}

function addDays(iso: string, n: number): string {
  const d = new Date(iso + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** All amounts that look like prices anywhere in the text (helps a person spot what OCR saw). */
export function pricesInText(text: string): number[] {
  return [...fixOcrDigits(text).matchAll(PRICE_ANY)].map((m) => Number(m[1].replace(/,/g, '')) * 100 + Number(m[2]))
}
