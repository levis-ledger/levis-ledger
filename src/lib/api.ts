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

export type ExpenseLine = { amount_cents: number; bearer: Bearer; category_id: number; friend_id?: number | null; fund_id?: number | null; description?: string }
export type Expense = {
  idempotency_key: string; txn_date: string; merchant: string; description?: string; notes?: string
  payment_method_id: number; total_cents: number; lines: ExpenseLine[]
  replaces_id?: string; reason?: string   // a correction: the old record is voided in the same step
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
  addFriend: async (name: string) => check(await supabase.rpc('add_friend', { p_name: name })) as number,
  setMerchantRule: async (merchant: string, name: string, category: number) =>
    { check(await supabase.rpc('set_merchant_rule', { p_merchant: merchant, p_display_name: name, p_category: category })) },
  storageUsage: async () => (check(await supabase.rpc('receipt_storage_usage')) as { used_bytes: number; quota_bytes: number; used_percent: number; warning_level: number }[])[0],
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
