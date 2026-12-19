// Dashboard, chart, report and export data (spec §20, §21). Figures come from database functions
// (public.report_months, public.report_categories, budget_status, ...); this file only fetches, shapes and formats.
import { supabase } from './supabase'
import { ApiError, today } from './api'

export type MonthRow = {
  month: string; employment_gross: number; other_income: number; family_deductions: number
  personal_spent: number; parent_covered: number; fronted_for_friends: number; friend_repaid: number
  reserved_to_funds: number; fund_spent: number; savings_net: number; investment_net: number
  savings_target: number; savings_counted: number; savings_balance_end: number; investment_balance_end: number
  pending_cents: number
}
export type CategoryRow = { month: string; category_id: number; category: string; personal: number; parent_covered: number }
export type BudgetStatus = {
  month: string; budget_set: boolean; is_partial: boolean; discretionary: number; carryforward_in: number; adjustments: number
  reserved_to_funds: number; saved_from_budget: number; carryforward_out: number; spendable: number; spent: number
  spent_pending: number; fronted_for_friends: number; friend_repayments: number; used: number; available: number
  deficit: number; used_percent: number | null; warning_level: number; days_left: number; weekly_allowance: number | null; closed: boolean
  held_savings: number; hold_moved: number; hold_remaining: number
  daily_allowance: number | null; spent_today: number | null; today_left: number | null; today_over: number | null
}
export type FundBalance = { fund_id: number; name: string; status: string; target_cents: number | null; contributed: number; spent: number; balance: number; remaining_to_target: number | null }
export type PotBalance = { pot_id: number; kind: 'savings' | 'investment'; name: string; target_cents: number | null; balance: number; remaining_to_target: number | null }
export type SavingsProgress = { employment_gross: number; target_cents: number; actual_cents: number; remaining_cents: number }
export type FriendBalance = { friend_id: number; name: string; owed_approved: number; owed_pending: number; repaid: number; forgiven: number; outstanding: number }

// Supabase returns Postgres bigint as number for values in safe range; normalise anything that came back as text.
function nums<T>(rows: unknown): T[] {
  return ((rows ?? []) as Record<string, unknown>[]).map((r) => {
    const o: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(r)) o[k] = typeof v === 'string' && /^-?\d+$/.test(v) && k !== 'month' ? Number(v) : v
    return o as T
  })
}
async function call<T>(fn: string, args: object = {}): Promise<T[]> {
  const r = await supabase.rpc(fn, args)
  if (r.error) throw new ApiError(r.error.message)
  return nums<T>(r.data)
}

export const monthStart = (d: string) => `${d.slice(0, 7)}-01`
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number)
  const t = y * 12 + (m - 1) + n
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}-01`
}
export function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return `${month.slice(0, 7)}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`
}
export function monthLabel(month: string, short = false): string {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('en-US', { month: short ? 'short' : 'long', year: short ? '2-digit' : 'numeric', timeZone: 'UTC' })
}
export const thisMonth = () => monthStart(today())

export const reports = {
  months: (from: string, to: string) => call<MonthRow>('report_months', { p_from: from, p_to: to }),
  categories: (from: string, to: string) => call<CategoryRow>('report_categories', { p_from: from, p_to: to }),
  budget: async (month: string) => (await call<BudgetStatus>('budget_status', { p_month: month }))[0] ?? null,
  funds: () => call<FundBalance>('fund_balances'),
  pots: () => call<PotBalance>('savings_balances'),
  savingsProgress: async (from: string, to: string) => (await call<SavingsProgress>('savings_progress', { p_from: from, p_to: to }))[0],
  friends: () => call<FriendBalance>('friend_balances'),
}

/** Totals across months, for a range summary. */
export function sumRows(rows: MonthRow[], key: keyof MonthRow): number {
  return rows.reduce((s, r) => s + (r[key] as number), 0)
}

/** Category totals over the range, largest first, Levi's own costs only or parent-covered only. */
export function categoryTotals(rows: CategoryRow[], who: 'personal' | 'parent_covered'): { category: string; cents: number }[] {
  const m = new Map<string, number>()
  for (const r of rows) m.set(r.category, (m.get(r.category) ?? 0) + r[who])
  return [...m.entries()].filter(([, c]) => c !== 0).map(([category, cents]) => ({ category, cents })).sort((a, b) => b.cents - a.cents)
}

/** Running totals, for "savings progress" (target versus counted contributions). */
export function cumulative(values: number[]): number[] {
  let s = 0
  return values.map((v) => (s += v))
}

// ---------------------------------------------------------------- CSV (RFC 4180; amounts as dollars with 2 decimals)
export function csvCell(v: unknown): string {
  if (v == null) return ''
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v)
  // A leading = + - @ would run as a formula in Excel or Numbers; prefix with an apostrophe (OWASP CSV injection).
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}
export const dollars = (c: number | null | undefined) => (c == null ? '' : (c / 100).toFixed(2))
export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

export function download(name: string, data: Blob) {
  const url = URL.createObjectURL(data)
  const a = document.createElement('a')
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

/** On iPhone, the share sheet is the reliable way to save or send a file; elsewhere, download it. */
export async function saveFile(name: string, data: Blob) {
  const file = new File([data], name, { type: data.type })
  const nav = navigator as Navigator & { canShare?: (d: object) => boolean }
  if (/iPhone|iPad/.test(navigator.userAgent) && nav.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return } catch (e) { if ((e as Error).name === 'AbortError') return }
  }
  download(name, data)
}
