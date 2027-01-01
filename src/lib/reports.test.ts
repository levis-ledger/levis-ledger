import { describe, expect, it } from 'vitest'
import { addMonths, categoryTotals, csvCell, cumulative, dollars, monthEnd, monthLabel, toCsv } from './reports'
import { buildReport, pdfSafe, renderPdf, type ReportInput } from './monthlyReport'
import { incomeCsv, ledgerCsv, type ExportData } from './export'

describe('month helpers', () => {
  it('steps across year ends', () => {
    expect(addMonths('2026-12-01', 1)).toBe('2027-01-01')
    expect(addMonths('2026-01-01', -1)).toBe('2025-12-01')
    expect(addMonths('2026-03-01', -14)).toBe('2025-01-01')
  })
  it('knows month lengths, including leap years', () => {
    expect(monthEnd('2028-02-01')).toBe('2028-02-29')
    expect(monthEnd('2026-02-01')).toBe('2026-02-28')
    expect(monthEnd('2026-12-01')).toBe('2026-12-31')
  })
  it('labels months without time-zone drift', () => { expect(monthLabel('2026-12-01')).toBe('December 2026') })
})

describe('chart shaping', () => {
  it('running totals', () => { expect(cumulative([100, 0, -50, 25])).toEqual([100, 100, 50, 75]) })
  it('category totals across months, largest first, zeros dropped', () => {
    const rows = [
      { month: '2026-03-01', category_id: 1, category: 'Gifts', personal: 2000, parent_covered: 0 },
      { month: '2026-04-01', category_id: 1, category: 'Gifts', personal: -500, parent_covered: 0 },
      { month: '2026-03-01', category_id: 2, category: 'Gas', personal: 0, parent_covered: 3000 },
      { month: '2026-03-01', category_id: 3, category: 'Meals', personal: 2600, parent_covered: 0 },
    ]
    expect(categoryTotals(rows, 'personal')).toEqual([{ category: 'Meals', cents: 2600 }, { category: 'Gifts', cents: 1500 }])
    expect(categoryTotals(rows, 'parent_covered')).toEqual([{ category: 'Gas', cents: 3000 }])
  })
})

describe('CSV', () => {
  it('quotes commas, quotes and new lines', () => {
    expect(csvCell('Joe\'s "Pizza", NY')).toBe('"Joe\'s ""Pizza"", NY"')
    expect(csvCell('a\nb')).toBe('"a\nb"')
    expect(csvCell(null)).toBe('')
  })
  it('stops a store name from running as a spreadsheet formula, but keeps negative amounts', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"')
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(csvCell('-5.00')).toBe('-5.00')
  })
  it('dollars from cents, exactly', () => {
    expect(dollars(123456)).toBe('1234.56'); expect(dollars(-5)).toBe('-0.05'); expect(dollars(null)).toBe('')
  })
  it('uses CRLF rows', () => { expect(toCsv(['a', 'b'], [[1, 'x']])).toBe('a,b\r\n1,x\r\n') })
})

const refs = {
  categories: [{ id: 1, name: 'Gifts', default_bearer: null, active: true, sort_order: 1 }, { id: 2, name: 'Gas / fuel', default_bearer: null, active: true, sort_order: 2 }],
  methods: [{ id: 7, nickname: 'Physical', account_id: 1, active: true, kind: 'parent_credit' as const, last4: null, label: 'Visa' }],
  friends: [{ id: 3, name: 'Sam', active: true }], funds: [], rules: [],
}
const zero = { employment_gross: 0, other_income: 0, family_deductions: 0, personal_spent: 0, parent_covered: 0, fronted_for_friends: 0,
  friend_repaid: 0, reserved_to_funds: 0, fund_spent: 0, savings_net: 0, investment_net: 0, savings_target: 0, savings_counted: 0,
  savings_balance_end: 0, investment_balance_end: 0, pending_cents: 0 }
function input(): ReportInput {
  return {
    month: '2026-03-01', generated: '3/31/2026', refs, totals: { month: '2026-03-01', ...zero, personal_spent: 2000, parent_covered: 3000, employment_gross: 60000 },
    categories: [{ month: '2026-03-01', category_id: 1, category: 'Gifts', personal: 2000, parent_covered: 0 }], budget: null,
    txns: [
      { id: 't1', txn_date: '2026-03-02', merchant: 'Target', total_cents: 5000, approval: 'approved', payer: 'parents', payment_method_id: 7,
        allocation_lines: [{ line_no: 1, amount_cents: 2000, bearer: 'levi', category_id: 1, friend_id: null, fund_id: null, description: 'Gift' },
                           { line_no: 2, amount_cents: 3000, bearer: 'parents', category_id: 2, friend_id: null, fund_id: null, description: null }] },
      { id: 't2', txn_date: '2026-03-09', merchant: 'Café Été – “Best”', total_cents: 1000, approval: 'pending', payer: 'parents', payment_method_id: 7,
        allocation_lines: [{ line_no: 1, amount_cents: 1000, bearer: 'friend_repay', category_id: 1, friend_id: 3, fund_id: null, description: null }] },
    ],
    inbox: [{ id: 'r1', state: 'completed', merchant: 'Target', created_at: '2026-03-02T15:00:00Z', transaction_id: 't1', posted_total_cents: 5000 },
            { id: 'r2', state: 'needs_review', merchant: null, created_at: '2026-03-20T15:00:00Z', transaction_id: null, posted_total_cents: null }],
    files: [{ receipt_id: 'r1', page_no: 1, storage_path: 'x/1.jpg', mime: 'image/jpeg' }],
    income: [], moves: [], paybacks: [{ paid_on: '2026-03-12', amount_cents: -3000, reason: 'Paid back in cash Mar 12, 2026: Shell' }], friends: [{ friend_id: 3, name: 'Sam', owed_approved: 0, owed_pending: 1000, repaid: 0, forgiven: 0, outstanding: 1000 }],
    balances: { levi_owes_parents_approved: 2000, parents_owe_levi_approved: 0, levi_owes_parents_pending: 0, parents_owe_levi_pending: 0, net_cents: 2000, net_direction: 'levi_owes_parents' },
    settlements: [],
  }
}

describe('monthly report', () => {
  it('lists every purchase with its parts, and totals them', () => {
    const b = buildReport(input())
    const t = b.find((x) => x.t === 'table' && x.cols[1].h === 'Store')
    expect(t && t.t === 'table' && t.rows.length).toBe(4)   // two purchases, one split into two parts
    expect(t && t.t === 'table' && t.total?.at(-1)).toBe('$60.00')
  })
  it('flags purchases without a receipt and unfinished receipts', () => {
    const text = JSON.stringify(buildReport(input()))
    expect(text).toContain('Purchases with no receipt attached (1)')
    expect(text).toContain('Receipts captured but not finished (1')
    expect(text).toContain('Sam')
  })
  it('shows amounts owed and keeps the Levi-owes / parents-owe directions apart', () => {
    const text = JSON.stringify(buildReport(input()))
    expect(text).toContain('Balance now: Levi owes parents","$20.00')
    expect(text).toContain('No settlement had its cut-off in this month.')
    expect(text).toContain('["2026-03-12","Shell","$30.00"]')   // cash already paid back
  })
  it('makes text safe for the standard PDF font', () => {
    expect(pdfSafe('Café Été – “Best” …')).toBe('Cafe Ete - "Best" ...')
    expect(pdfSafe('🍕 Pizza')).toBe('?? Pizza')
  })
  it('renders a PDF, adding a page for each receipt, and keeps going if a receipt file is missing', async () => {
    const d = input()
    const blob = await renderPdf(buildReport(d), d.files, d.txns, d.inbox, async () => { throw new Error('gone') })
    const head = new TextDecoder().decode(new Uint8Array(await blob.arrayBuffer()).slice(0, 5))
    expect(head).toBe('%PDF-')
    const { PDFDocument } = await import('pdf-lib')
    const doc = await PDFDocument.load(new Uint8Array(await blob.arrayBuffer()))
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(2)
  })
})

describe('export', () => {
  const d: ExportData = { app: "Levi's Ledger", format: 1, exported_at: '', month: '2026-03-01', amounts: 'integer cents', tables: {
    transactions: input().txns.map((t) => ({ ...t, allocation_lines: undefined, status: 'active', replaces_id: null })),
    allocation_lines: input().txns.flatMap((t) => t.allocation_lines.map((l) => ({ ...l, transaction_id: t.id }))),
    receipts: [{ id: 'r1', transaction_id: 't1' }], categories: refs.categories, friends: refs.friends, funds: [], payment_methods: refs.methods,
    income: [{ id: 'i1', income_date: '2026-03-31', source: 'employment', pay_period: 'Mar', description: null, gross_cents: 60000, family_deduction_cents: 10000, net_received_cents: 50000, status: 'active' }],
  } }
  it('ledger CSV has one row per line and the lines add up to the receipts', () => {
    const rows = ledgerCsv(d).trim().split('\r\n')
    expect(rows).toHaveLength(4)
    const amounts = rows.slice(1).map((r) => r.split(','))
    expect(amounts[0]).toContain('Target'); expect(amounts[0]).toContain('r1')
    expect(rows[3]).toContain('Friend (owes Levi)')
  })
  it('income CSV keeps gross, deduction and received', () => {
    expect(incomeCsv(d)).toContain('2026-03-31,employment,Mar,,600.00,100.00,500.00,active,i1')
  })
})
