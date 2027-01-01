// Thin, typed wrappers over the database functions. The database checks every rule; errors come back as plain
// sentences from Postgres (for example "allocation lines add up to ...") and are shown to the person as-is.
import { supabase } from './supabase'
import type { ReceiptFields } from './receiptParse'

export type Bearer = 'levi' | 'parents' | 'friend_treated' | 'friend_repay'
export type Category = { id: number; name: string; default_bearer: Bearer | null; active: boolean; sort_order: number }
export type PaymentMethod = { id: number; nickname: string; account_id: number; active: boolean; kind: 'levi_debit' | 'levi_cash' | 'parent_credit'; last4: string | null; label: string }
export type Friend = { id: number; name: string; active: boolean }
export type Fund = { id: number; name: string; status: string }
export type MerchantRule = { match_key: string; display_name: string; category_id: number; source: 'manual' | 'learned' }
export type Refs = { categories: Category[]; methods: PaymentMethod[]; friends: Friend[]; funds: Fund[]; rules: MerchantRule[] }

export type InboxRow = {
  id: string; source: string; status: string; state: string; status_detail: string | null; attempts: number
  duplicate_cleared: boolean; notes: string | null; created_at: string; transaction_id: string | null
  approval: string | null; posted_total_cents: number | null; posted_date: string | null; merchant: string | null
  fields: ReceiptFields | null; issues: { code: string; message: string }[] | null; tier: string | null
  engine: string | null; confidence: number | null; file_count: number
}
export type ReceiptFile = { id: string; page_no: number; storage_path: string; mime: string; bytes: number }
export type Duplicate = { kind: 'receipt' | 'expense'; id: string; merchant: string | null; txn_date: string | null; total_cents: number | null; reason: string }

export type LineItem = { description: string; amount_cents: number; quantity?: number | null }
export type ExpenseLine = { amount_cents: number; bearer: Bearer; category_id: number; friend_id?: number | null; fund_id?: number | null; description?: string
  items?: LineItem[] }   // receipt items given to this line (display only; the database keeps them for the approval check)
export type Expense = {
  idempotency_key: string; txn_date: string; merchant: string; description?: string; notes?: string
  payment_method_id: number; total_cents: number; lines: ExpenseLine[]
  replaces_id?: string; reason?: string   // a correction: the old record is voided in the same step
}


export type Direction = 'levi_owes_parents' | 'parents_owe_levi'
export type Balances = {
  levi_owes_parents_approved: number; parents_owe_levi_approved: number; levi_owes_parents_pending: number
  parents_owe_levi_pending: number; net_cents: number; net_direction: Direction | 'even'
}
export type SettlementSummary = {
  period_id: number; label: string; cutoff_date: string; status: 'open' | 'completed' | 'cancelled'; state: string
  levi_owes_cents: number; parents_owe_cents: number; net_cents: number; net_direction: Direction | 'even'
  paid_cents: number; remaining_cents: number; payments_ok: boolean; pending_count: number
  pending_levi_owes_cents: number; pending_parents_owe_cents: number; rejected_count: number; unprocessed_receipts: number
  unapplied_deduction_cents: number; levi_confirmed: boolean; parent_confirmed_by: string | null; fingerprint: string
  carried_cents: number | null; adjusted_later: boolean; opened_at: string; completed_at: string | null
}
export type SettlementLine = {
  obligation_key: string; kind: 'line' | 'entry' | 'carryforward' | 'reversal'; transaction_id: string | null
  family_entry_id: string | null
  effect_date: string; direction: Direction; amount_cents: number; description: string | null; has_receipt: boolean | null
}
export type SettlementPayment = {
  id: number; period_id: number; direction: Direction; method: 'employment_deduction' | 'cash' | 'other'; amount_cents: number
  paid_on: string; income_id: string | null; note: string | null; status: string
}
/** Something parents still owe Levi that they may already have paid in cash (FINANCIAL_MODEL §19). */
export type PaybackOption = { key: string; item_date: string; description: string; owed_cents: number; paid_cents: number }
/** Cash already paid back. amount_cents is negative: it lowers what parents owe. */
export type Payback = { id: string; paid_on: string; amount_cents: number; reason: string }
export type Period = { id: number; label: string; cutoff_date: string; status: string; net_cents: number | null; net_direction: string | null; paid_cents: number | null; carried_cents: number | null; completed_at: string | null; cancel_reason: string | null }
export type PayRecord = { id: string; income_date: string; pay_period: string | null; gross_cents: number; family_deduction_cents: number; net_received_cents: number }
export type StatementCharge = {
  transaction_id: string; txn_date: string; merchant: string; total_cents: number; account_label: string; method_nickname: string
  approval: string; receipt_id: string | null; check_result: 'matched' | 'different' | 'not_on_statement' | 'cleared' | null
  statement_date: string | null; statement_amount_cents: number | null; difference_cents: number | null; check_note: string | null
  needs_recheck: boolean
}

export class ApiError extends Error {}

function check<T>(r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw new ApiError(r.error.message)
  return r.data
}

export async function loadRefs(): Promise<Refs> {
  const [c, m, a, f, fu, r] = await Promise.all([
    supabase.from('categories').select('id,name,default_bearer,active,sort_order').order('sort_order'),
    supabase.from('payment_methods').select('id,nickname,account_id,active').order('nickname'),
    supabase.from('payment_accounts').select('id,kind,label,last4,active'),
    supabase.from('friends').select('id,name,active').order('name'),
    supabase.from('funds').select('id,name,status').order('name'),
    supabase.from('merchant_rules').select('match_key,display_name,category_id,source'),
  ])
  const accounts = new Map((check(a) as { id: number; kind: PaymentMethod['kind']; label: string; last4: string | null; active: boolean }[]).map((x) => [x.id, x]))
  const methods = (check(m) as { id: number; nickname: string; account_id: number; active: boolean }[]).map((x) => {
    const acc = accounts.get(x.account_id)!
    return { ...x, kind: acc.kind, last4: acc.last4, label: acc.label, active: x.active && acc.active }
  })
  return { categories: check(c) as Category[], methods, friends: check(f) as Friend[], funds: check(fu) as Fund[], rules: check(r) as MerchantRule[] }
}

export async function loadInbox(): Promise<InboxRow[]> {
  return check(await supabase.from('receipt_inbox').select('*').order('created_at', { ascending: false }).limit(200)) as InboxRow[]
}

export async function loadReceipt(id: string): Promise<{ row: InboxRow; files: ReceiptFile[]; duplicates: Duplicate[] }> {
  const [row, files, dups] = await Promise.all([
    supabase.from('receipt_inbox').select('*').eq('id', id).single(),
    supabase.from('receipt_files').select('id,page_no,storage_path,mime,bytes').eq('receipt_id', id).order('page_no'),
    supabase.rpc('receipt_duplicates', { p_receipt: id }),
  ])
  return { row: check(row) as InboxRow, files: check(files) as ReceiptFile[], duplicates: (check(dups) ?? []) as Duplicate[] }
}

/** Short-lived private link to a stored receipt file (spec §13). */
export async function fileUrl(path: string): Promise<string> {
  const r = await supabase.storage.from('receipts').createSignedUrl(path, 600)
  if (r.error) throw new ApiError(r.error.message)
  return r.data.signedUrl
}

export async function downloadFile(path: string): Promise<Blob> {
  const r = await supabase.storage.from('receipts').download(path)
  if (r.error) throw new ApiError(r.error.message)
  return r.data
}

export const rpc = {
  receiptForFile: async (sha: string) => check(await supabase.rpc('receipt_for_file', { p_original_sha256: sha })) as string | null,
  registerReceipt: async (p: object) => check(await supabase.rpc('register_receipt', { p })) as { receipt_id?: string; duplicate_of?: string },
  claim: async (id: string) => check(await supabase.rpc('claim_receipt', { p_receipt: id })) as boolean,
  saveExtraction: async (id: string, tier: string, engine: string, rawText: string | null, confidence: number | null, fields: object) =>
    check(await supabase.rpc('save_extraction', { p_receipt: id, p_tier: tier, p_engine: engine, p_raw_text: rawText, p_confidence: confidence, p_fields: fields })) as { status: string },
  fail: async (id: string, detail: string) => { check(await supabase.rpc('fail_receipt', { p_receipt: id, p_detail: detail })) },
  retry: async (id: string) => { check(await supabase.rpc('retry_receipt', { p_receipt: id })) },
  clearDuplicate: async (id: string) => { check(await supabase.rpc('clear_duplicate', { p_receipt: id })) },
  dismiss: async (id: string, reason: string) => { check(await supabase.rpc('dismiss_receipt', { p_receipt: id, p_reason: reason })) },
  restore: async (id: string) => { check(await supabase.rpc('restore_receipt', { p_receipt: id })) },
  postReceipt: async (id: string, e: Expense) => check(await supabase.rpc('post_receipt', { p_receipt: id, p_expense: e })) as string,
  linkReceipt: async (id: string, txn: string) => { check(await supabase.rpc('link_receipt', { p_receipt: id, p_transaction: txn })) },
  postExpense: async (e: Expense) => check(await supabase.rpc('post_expense', { p: e })) as string,
  approve: async (ids: string[]) => check(await supabase.rpc('approve_transactions', { p_ids: ids })) as number,
  reject: async (id: string, reason: string) => { check(await supabase.rpc('reject_transaction', { p_id: id, p_reason: reason })) },
  addAccount: async (kind: string, label: string, last4: string | null) =>
    check(await supabase.rpc('add_payment_account', { p_kind: kind, p_label: label, p_last4: last4 })) as number,
  addMethod: async (nickname: string, account: number) => check(await supabase.rpc('add_payment_method', { p_nickname: nickname, p_account: account })) as number,
  mapMethod: async (method: number, account: number) => { check(await supabase.rpc('map_payment_method', { p_method: method, p_account: account })) },
  addFriend: async (name: string) => check(await supabase.rpc('add_friend', { p_name: name })) as number,
  setMerchantRule: async (merchant: string, name: string, category: number) =>
    { check(await supabase.rpc('set_merchant_rule', { p_merchant: merchant, p_display_name: name, p_category: category })) },
  storageUsage: async () => (check(await supabase.rpc('receipt_storage_usage')) as { used_bytes: number; quota_bytes: number; used_percent: number; warning_level: number }[])[0],
  // Phase 4: reconciliation (docs/FINANCIAL_MODEL.md §14)
  balances: async () => (check(await supabase.rpc('family_balances')) as Balances[])[0],
  settlementSummary: async (period: number | null) =>
    ((check(await supabase.rpc('settlement_summary', { p_period: period })) ?? []) as SettlementSummary[])[0] ?? null,
  settlementLines: async (period: number) => check(await supabase.rpc('settlement_lines', { p_period: period })) as SettlementLine[],
  openSettlement: async (cutoff: string, label: string | null) =>
    check(await supabase.rpc('open_settlement', { p_cutoff: cutoff, p_label: label })) as number,
  cancelSettlement: async (period: number, reason: string) =>
    { check(await supabase.rpc('cancel_settlement', { p_period: period, p_reason: reason })) },
  recordPayment: async (p: { period_id: number; method: string; amount_cents: number; paid_on: string; income_id?: string | null; note?: string | null }) =>
    check(await supabase.rpc('record_settlement_payment', { p: { idempotency_key: crypto.randomUUID(), ...p } })) as number,
  voidPayment: async (id: number, reason: string) => { check(await supabase.rpc('void_settlement_payment', { p_id: id, p_reason: reason })) },
  confirmSettlement: async (period: number, fingerprint: string) =>
    check(await supabase.rpc('confirm_settlement', { p_period: period, p_fingerprint: fingerprint })) as string,
  paybackOptions: async () => check(await supabase.rpc('payback_options')) as PaybackOption[],
  recordPayback: async (p: { idempotency_key: string; paid_on: string; amount_cents: number; keys: string[]; note: string | null }) =>
    check(await supabase.rpc('record_payback', { p })) as number,
  removePayback: async (id: string, reason: string) => { check(await supabase.rpc('void_family_entry', { p_id: id, p_reason: reason })) },
  recordPay: async (p: { income_date: string; pay_period: string; gross_cents: number; family_deduction_cents: number; received_on?: string | null }) =>
    check(await supabase.rpc('record_income', { p: { idempotency_key: crypto.randomUUID(), source: 'employment', ...p } })) as string,
  statementCharges: async (from: string, to: string) =>
    check(await supabase.rpc('statement_charges', { p_from: from, p_to: to, p_account: null })) as StatementCharge[],
  checkCharge: async (txn: string, result: string, statementDate: string | null, amount: number | null, note: string | null) =>
    check(await supabase.rpc('check_statement_charge', { p_transaction: txn, p_result: result, p_statement_date: statementDate,
                                                        p_statement_amount: amount, p_note: note })) as number,
  addStatementCharge: async (e: Expense) => check(await supabase.rpc('add_statement_charge', { p: e })) as string,
}

/** Merchant key, same as app.merchant_key in the database. */
export function merchantKey(m: string | null | undefined): string {
  return (m ?? '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 40)
}

/** Tier 2: a person's or learned rule for this merchant (longest matching key wins). */
export function findRule(rules: MerchantRule[], merchant: string | null): MerchantRule | null {
  const k = merchantKey(merchant)
  if (k.length < 3) return null
  let best: MerchantRule | null = null
  for (const r of rules) {
    if ((k.startsWith(r.match_key) || r.match_key.startsWith(k)) && Math.min(k.length, r.match_key.length) >= 4) {
      if (!best || (r.source === 'manual' && best.source !== 'manual') || (r.source === best.source && r.match_key.length > best.match_key.length)) best = r
    }
  }
  return best
}

export function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date())
}

export async function loadPeriods(): Promise<Period[]> {
  return check(await supabase.from('settlement_periods')
    .select('id,label,cutoff_date,status,net_cents,net_direction,paid_cents,carried_cents,completed_at,cancel_reason')
    .order('id', { ascending: false }).limit(50)) as Period[]
}

export async function loadPayments(period: number): Promise<SettlementPayment[]> {
  return check(await supabase.from('settlement_payments').select('id,period_id,direction,method,amount_cents,paid_on,income_id,note,status')
    .eq('period_id', period).eq('status', 'active').order('id')) as SettlementPayment[]
}

/** Cash paid back to Levi that no settlement has covered yet (settled ones are in that settlement's items). */
export async function loadPaybacks(): Promise<Payback[]> {
  const open = check(await supabase.from('family_obligations').select('family_entry_id').eq('kind', 'entry').is('settled_in', null)) as { family_entry_id: string }[]
  if (open.length === 0) return []
  return check(await supabase.from('family_entries').select('id,paid_on,amount_cents,reason').eq('kind', 'payback').eq('status', 'active')
    .in('id', open.map((o) => o.family_entry_id)).order('paid_on', { ascending: false }).order('created_at', { ascending: false })) as Payback[]
}

/** Employment pay records with a family deduction that is not applied to any settlement yet. */
export async function loadUnappliedPay(): Promise<PayRecord[]> {
  const [inc, pays] = await Promise.all([
    supabase.from('income').select('id,income_date,pay_period,gross_cents,family_deduction_cents,net_received_cents')
      .eq('source', 'employment').eq('status', 'active').gt('family_deduction_cents', 0).order('income_date', { ascending: false }),
    supabase.from('settlement_payments').select('income_id').eq('status', 'active').not('income_id', 'is', null),
  ])
  const used = new Set((check(pays) as { income_id: string }[]).map((p) => p.income_id))
  return (check(inc) as PayRecord[]).filter((i) => !used.has(i.id))
}
