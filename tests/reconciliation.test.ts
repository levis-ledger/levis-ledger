// Reconciliation through the real HTTP API (LOCAL Supabase only): the same calls the Reconciliation screen makes.
// Spec §7, §18, §19. The full rule coverage is in supabase/tests/004_reconciliation.test.sql.
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const URL = process.env.LOCAL_SUPABASE_URL ?? 'http://127.0.0.1:54321'
const ANON = process.env.LOCAL_SUPABASE_ANON_KEY
const SERVICE = process.env.LOCAL_SUPABASE_SERVICE_KEY
const run = Boolean(ANON && SERVICE) && URL.includes('127.0.0.1')
const opts = { auth: { persistSession: false, autoRefreshToken: false } }

async function signedIn(admin: SupabaseClient, email: string): Promise<SupabaseClient> {
  const { data: link, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  if (error) throw error
  const c = createClient(URL, ANON!, opts)
  const { error: e2 } = await c.auth.verifyOtp({ email, token: link.properties.email_otp, type: 'email' })
  if (e2) throw e2
  return c
}
async function call<T>(c: SupabaseClient, fn: string, args: object = {}): Promise<T> {
  const { data, error } = await c.rpc(fn, args)
  if (error) throw new Error(error.message)
  return data as T
}
const one = async <T>(c: SupabaseClient, fn: string, args: object = {}) => (await call<T[]>(c, fn, args))[0]
type Summary = { period_id: number; state: string; net_cents: number; net_direction: string; remaining_cents: number; fingerprint: string; paid_cents: number }

describe.skipIf(!run)('reconciliation through the API (local stack)', () => {
  const admin = createClient(URL, SERVICE!, opts)
  const stamp = Date.now()
  const users: string[] = []
  let levi: SupabaseClient, jeff: SupabaseClient, outsider: SupabaseClient
  let card = 0, debit = 0, misc = 0, gas = 0

  beforeAll(async () => {
    for (const [email, role] of [[`levi.s+${stamp}@test.local`, 'levi'], [`jeff.s+${stamp}@test.local`, 'parent'], [`out.s+${stamp}@test.local`, null]] as const) {
      const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true })
      if (error) throw error
      users.push(data.user.id)
      if (role === 'levi') await admin.from('members').delete().eq('role', 'levi')
      if (role) {
        const { error: e } = await admin.from('members').insert({ user_id: data.user.id, role, display_name: role })
        if (e) throw e
      }
    }
    levi = await signedIn(admin, `levi.s+${stamp}@test.local`)
    jeff = await signedIn(admin, `jeff.s+${stamp}@test.local`)
    outsider = await signedIn(admin, `out.s+${stamp}@test.local`)
    card = await call<number>(levi, 'add_payment_method', { p_nickname: `Visa ${stamp}`,
      p_account: await call<number>(levi, 'add_payment_account', { p_kind: 'parent_credit', p_label: `Parents Visa ${stamp}`, p_last4: null }) })
    debit = await call<number>(levi, 'add_payment_method', { p_nickname: `Debit ${stamp}`,
      p_account: await call<number>(levi, 'add_payment_account', { p_kind: 'levi_debit', p_label: `Levi debit ${stamp}`, p_last4: null }) })
    const cats = (await levi.from('categories').select('id,name')).data as { id: number; name: string }[]
    misc = cats.find((c) => c.name.startsWith('Misc'))!.id
    gas = cats.find((c) => c.name.startsWith('Gas'))!.id
    // Any settlement left open by another test file would block this one.
    const open = (await admin.from('settlement_periods').select('id').eq('status', 'open')).data ?? []
    for (const p of open) await call(jeff, 'cancel_settlement', { p_period: p.id, p_reason: 'test reset' })
  })

  afterAll(async () => { await admin.from('members').delete().in('user_id', users) })

  const expense = (method: number, total: number, bearer: string, cat: number, date: string) => ({
    idempotency_key: crypto.randomUUID(), txn_date: date, merchant: `Store ${stamp}`, payment_method_id: method, total_cents: total,
    lines: [{ amount_cents: total, bearer, category_id: cat }],
  })

  it('settles $186.42 vs $74.85 with a pay deduction and dual confirmation, counting nothing twice', async () => {
    const a = await call<string>(levi, 'post_expense', { p: expense(card, 18642, 'levi', misc, '2026-11-05') })
    const b = await call<string>(levi, 'post_expense', { p: expense(debit, 7485, 'parents', gas, '2026-11-06') })
    expect(await call<number>(jeff, 'approve_transactions', { p_ids: [a, b] })).toBe(2)

    const period = await call<number>(jeff, 'open_settlement', { p_cutoff: '2026-11-30', p_label: `Nov ${stamp}` })
    let s = await one<Summary>(levi, 'settlement_summary', { p_period: null })
    expect(s.period_id).toBe(period)
    const before = await call<{ transaction_id: string; direction: string; amount_cents: number }[]>(levi, 'settlement_lines', { p_period: period })
    expect(before.find((l) => l.transaction_id === a)).toMatchObject({ direction: 'levi_owes_parents', amount_cents: 18642 })
    expect(before.find((l) => l.transaction_id === b)).toMatchObject({ direction: 'parents_owe_levi', amount_cents: 7485 })
    const net = before.reduce((t, l) => t + (l.direction === 'levi_owes_parents' ? l.amount_cents : -l.amount_cents), 0)
    expect(s.net_cents).toBe(Math.abs(net))

    // Levi's pay: $600 before deductions, $100 kept for the family.
    const pay = await call<string>(levi, 'record_income', { p: { idempotency_key: crypto.randomUUID(), source: 'employment',
      income_date: '2026-11-28', pay_period: `Nov ${stamp}`, gross_cents: 60000, family_deduction_cents: 10000 } })
    s = await one<Summary>(levi, 'settlement_summary', { p_period: period })
    expect(s.state).toBe('needs_attention')
    await call(levi, 'record_settlement_payment', { p: { idempotency_key: crypto.randomUUID(), period_id: period,
      method: 'employment_deduction', amount_cents: 10000, paid_on: '2026-11-28', income_id: pay } })
    s = await one<Summary>(levi, 'settlement_summary', { p_period: period })
    expect(s.state).toBe('ready')
    expect(s.remaining_cents).toBe(s.net_cents - 10000)

    expect(await call<string>(levi, 'confirm_settlement', { p_period: period, p_fingerprint: s.fingerprint })).toBe('pending_parent')
    await expect(call(outsider, 'confirm_settlement', { p_period: period, p_fingerprint: s.fingerprint })).rejects.toThrow()
    const done = await call<string>(jeff, 'confirm_settlement', { p_period: period, p_fingerprint: s.fingerprint })
    expect(['partial', 'complete']).toContain(done)

    const { data: done2 } = await levi.from('settlement_periods').select('status,paid_cents,carried_cents').eq('id', period).single()
    expect(done2).toEqual({ status: 'completed', paid_cents: 10000, carried_cents: s.net_cents - 10000 })  // unpaid remainder carried
    const { data: settled } = await levi.from('family_obligations').select('transaction_id,settled_in').in('transaction_id', [a, b])
    expect(settled).toHaveLength(2)
    expect(settled!.every((o) => o.settled_in === period)).toBe(true)   // each settled exactly once, by this period
    const lines = await call<{ kind: string }[]>(levi, 'settlement_lines', { p_period: period })
    expect(lines.length).toBeGreaterThanOrEqual(2)
    const { data: payRow } = await levi.from('income').select('gross_cents,net_received_cents').eq('id', pay).single()
    expect(payRow).toEqual({ gross_cents: 60000, net_received_cents: 50000 })
  })

  it('statement check: parent-only, missing charge added once', async () => {
    const t = await call<string>(jeff, 'add_statement_charge', { p: expense(card, 4210, 'parents', gas, '2026-12-04') })
    const rows = await call<{ transaction_id: string; check_result: string; approval: string }[]>(jeff, 'statement_charges',
      { p_from: '2026-12-04', p_to: '2026-12-04', p_account: null })
    expect(rows.find((r) => r.transaction_id === t)).toMatchObject({ check_result: 'matched', approval: 'approved' })
    await expect(call(levi, 'check_statement_charge', { p_transaction: t, p_result: 'matched', p_statement_date: null,
      p_statement_amount: null, p_note: null })).rejects.toThrow(/parent/)
    expect(await call<unknown[]>(outsider, 'statement_charges', { p_from: '2026-01-01', p_to: '2026-12-31', p_account: null })).toEqual([])
  })

  it('cash already paid back: two parents recording it at the same moment count once', async () => {
    const t = await call<string>(levi, 'post_expense', { p: expense(debit, 2600, 'parents', gas, '2026-12-08') })
    await call(jeff, 'approve_transactions', { p_ids: [t] })
    const before = (await one<{ parents_owe_levi_approved: number }>(levi, 'family_balances')).parents_owe_levi_approved
    const pay = () => call<number>(jeff, 'record_payback', { p: { idempotency_key: crypto.randomUUID(), paid_on: '2026-12-09', amount_cents: 2600, keys: [`txn:${t}`] } })
    const r = await Promise.allSettled([pay(), pay()])
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    expect((await one<{ parents_owe_levi_approved: number }>(levi, 'family_balances')).parents_owe_levi_approved).toBe(before - 2600)
    expect((await call<{ key: string }[]>(levi, 'payback_options')).some((o) => o.key === `txn:${t}`)).toBe(false)
  })
})
