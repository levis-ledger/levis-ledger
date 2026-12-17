// Portable data export (spec §21): everything a member can read, as JSON, plus spreadsheet-friendly CSV files.
// Nothing is computed here; rows are copied as stored. Amounts in JSON stay in integer cents (as in the database).
import { supabase } from './supabase'
import { ApiError } from './api'
import { dollars, monthEnd, toCsv } from './reports'

// table -> date column used for a single-month export (null: always exported whole, they are small reference tables)
export const EXPORT_TABLES: [string, string | null][] = [
  ['transactions', 'txn_date'], ['allocation_lines', null], ['income', 'income_date'], ['friend_events', 'event_date'],
  ['family_entries', 'entry_date'], ['fund_movements', 'move_date'], ['savings_movements', 'move_date'],
  ['account_entries', 'entry_date'], ['budget_adjustments', 'month'], ['monthly_budgets', 'month'], ['month_closes', 'month'],
  ['receipts', 'created_at'], ['receipt_files', null], ['settlement_periods', null], ['settlement_items', null],
  ['settlement_payments', null], ['settlement_carryforwards', null], ['settlement_confirmations', null], ['statement_checks', null],
  ['categories', null], ['payment_accounts', null], ['payment_methods', null], ['friends', null], ['funds', null],
  ['savings_pots', null], ['savings_target_rates', null], ['merchant_rules', null], ['family_settings', null],
]

const nyDate = (ts: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(ts))
function addDays(d: string, n: number): string {
  const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10)
}

async function all(table: string, dateCol: string | null, month: string | null): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = []
  for (let from = 0; ; from += 1000) {
    let q = supabase.from(table).select('*').range(from, from + 999)
    if (month && dateCol) {
      const end = monthEnd(month)
      // created_at is a timestamp: fetch a day either side, then keep rows whose New York date is in the month
      q = dateCol === 'created_at'
        ? q.gte(dateCol, `${addDays(month, -1)}T00:00:00Z`).lt(dateCol, `${addDays(end, 2)}T00:00:00Z`)
        : q.gte(dateCol, month).lte(dateCol, end)
    }
    const r = await q
    if (r.error) throw new ApiError(`${table}: ${r.error.message}`)
    let rows = r.data as Record<string, unknown>[]
    if (month && dateCol === 'created_at') rows = rows.filter((x) => nyDate(String(x.created_at)).startsWith(month.slice(0, 7)))
    out.push(...rows)
    if (r.data.length < 1000) return out
  }
}

export type ExportData = { app: string; format: number; exported_at: string; month: string | null; amounts: string; tables: Record<string, Record<string, unknown>[]> }

/** month = 'YYYY-MM-01' for one month of activity, or null for the whole history. */
export async function collectExport(month: string | null): Promise<ExportData> {
  const tables: ExportData['tables'] = {}
  for (const [t, col] of EXPORT_TABLES) tables[t] = await all(t, col, month)
  if (month) {   // keep only the lines, files and settlement rows that belong to the exported records
    const txns = new Set(tables.transactions.map((r) => r.id))
    tables.allocation_lines = tables.allocation_lines.filter((r) => txns.has(r.transaction_id))
    const rcpts = new Set(tables.receipts.map((r) => r.id))
    tables.receipt_files = tables.receipt_files.filter((r) => rcpts.has(r.receipt_id))
  }
  return { app: "Levi's Ledger", format: 1, exported_at: new Date().toISOString(), month, amounts: 'integer cents', tables }
}

/** One CSV row per allocation line: the ledger in spreadsheet form. */
export function ledgerCsv(d: ExportData): string {
  const name = (t: string, id: unknown) => (d.tables[t].find((r) => r.id === id)?.name as string) ?? ''
  const method = (id: unknown) => (d.tables.payment_methods.find((r) => r.id === id)?.nickname as string) ?? ''
  const receiptOf = new Map(d.tables.receipts.filter((r) => r.transaction_id).map((r) => [r.transaction_id, r.id]))
  const BEARER: Record<string, string> = { levi: 'Levi', parents: 'Parents', friend_treated: 'Friend (Levi treated)', friend_repay: 'Friend (owes Levi)' }
  const rows: unknown[][] = []
  for (const t of [...d.tables.transactions].sort((a, b) => String(a.txn_date).localeCompare(String(b.txn_date)))) {
    for (const l of d.tables.allocation_lines.filter((x) => x.transaction_id === t.id).sort((a, b) => Number(a.line_no) - Number(b.line_no))) {
      rows.push([t.txn_date, t.merchant, l.description, name('categories', l.category_id), BEARER[l.bearer as string] ?? l.bearer,
        name('friends', l.friend_id), name('funds', l.fund_id), dollars(l.amount_cents as number), dollars(t.total_cents as number),
        method(t.payment_method_id), t.payer === 'parents' ? 'Parents' : 'Levi', t.approval, t.status, t.replaces_id, t.id, receiptOf.get(t.id) ?? ''])
    }
  }
  return toCsv(['Date', 'Store', 'Line', 'Category', 'Who bears it', 'Friend', 'Fund', 'Line amount', 'Receipt total',
    'Paid with', 'Paid by', 'Approval', 'Status', 'Replaces', 'Transaction ID', 'Receipt ID'], rows)
}

export function incomeCsv(d: ExportData): string {
  return toCsv(['Date', 'Source', 'Pay period', 'Description', 'Gross', 'Family deduction', 'Received', 'Status', 'ID'],
    d.tables.income.map((i) => [i.income_date, i.source, i.pay_period, i.description, dollars(i.gross_cents as number),
      dollars(i.family_deduction_cents as number), dollars(i.net_received_cents as number), i.status, i.id]))
}

export function savingsCsv(d: ExportData): string {
  const pot = (id: unknown) => d.tables.savings_pots.find((r) => r.id === id)
  const fund = (id: unknown) => d.tables.funds.find((r) => r.id === id)
  const rows: unknown[][] = [
    ...d.tables.savings_movements.map((m) => [m.move_date, pot(m.pot_id)?.kind === 'investment' ? 'Investment' : 'Savings',
      pot(m.pot_id)?.name, m.kind, dollars(m.amount_cents as number), m.from_budget ? 'yes' : 'no', m.notes, m.status]),
    ...d.tables.fund_movements.map((m) => [m.move_date, 'Planned fund', fund(m.fund_id)?.name, m.kind,
      dollars(m.amount_cents as number), m.from_budget ? 'yes' : 'no', m.notes, m.status]),
  ].sort((a, b) => String(a[0]).localeCompare(String(b[0])))
  return toCsv(['Date', 'Type', 'Name', 'Movement', 'Amount', 'From budget', 'Notes', 'Status'], rows)
}

export function settlementsCsv(d: ExportData): string {
  const period = (id: unknown) => d.tables.settlement_periods.find((r) => r.id === id)
  const DIR: Record<string, string> = { levi_owes_parents: 'Levi owes parents', parents_owe_levi: 'Parents owe Levi' }
  return toCsv(['Settlement', 'Cut-off', 'Row', 'Date', 'Direction', 'Amount', 'Detail', 'Status'], [
    ...d.tables.settlement_items.map((i) => [period(i.period_id)?.label, period(i.period_id)?.cutoff_date, `Item (${i.kind})`,
      i.effect_date, DIR[i.direction as string], dollars(i.amount_cents as number), i.description, period(i.period_id)?.status]),
    ...d.tables.settlement_payments.map((p) => [period(p.period_id)?.label, period(p.period_id)?.cutoff_date, `Payment (${p.method})`,
      p.paid_on, DIR[p.direction as string], dollars(p.amount_cents as number), p.note, p.status]),
  ])
}
