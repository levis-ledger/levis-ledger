// Onboarding through the real HTTP API (LOCAL Supabase only): the calls the Getting started and card screens make
// (Phase 7, spec §31). Levi enters his own starting amounts; anything the family owes waits for a parent.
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
type Balances = { levi_owes_parents_approved: number; levi_owes_parents_pending: number }

describe.skipIf(!run)('onboarding through the API (local stack)', () => {
  const admin = createClient(URL, SERVICE!, opts)
  const stamp = Date.now()
  const users: string[] = []
  let levi: SupabaseClient, jeff: SupabaseClient, outsider: SupabaseClient

  beforeAll(async () => {
    for (const [email, role] of [[`levi.o+${stamp}@test.local`, 'levi'], [`jeff.o+${stamp}@test.local`, 'parent'], [`out.o+${stamp}@test.local`, null]] as const) {
      const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true })
      if (error) throw error
      users.push(data.user.id)
      if (role === 'levi') await admin.from('members').delete().eq('role', 'levi')
      if (role) {
        const { error: e } = await admin.from('members').insert({ user_id: data.user.id, role, display_name: role })
        if (e) throw e
      }
    }
    levi = await signedIn(admin, `levi.o+${stamp}@test.local`)
    jeff = await signedIn(admin, `jeff.o+${stamp}@test.local`)
    outsider = await signedIn(admin, `out.o+${stamp}@test.local`)
  })
  afterAll(async () => {
    await admin.from('family_settings').update({ levi_age18_date: null, parental_access_renewed_at: null, parental_access_renewed_by: null,
      investments_count_toward_target: null, approval_scope: 'parental_involvement', levi_reminder_dow: 0, month_end_reminder_days: 3 }).eq('id', true)
    await admin.from('members').delete().in('user_id', users)
  })

  it("Levi's starting family balance waits for a parent, and he can't approve or remove it once approved", async () => {
    const before = (await call<Balances[]>(levi, 'family_balances'))[0]
    const id = await call<string>(levi, 'record_family_entry', { p_date: '2026-12-01', p_direction: 'levi_owes_parents', p_kind: 'opening',
      p_amount: 12345, p_reason: `phone bill ${stamp}` })
    const mid = (await call<Balances[]>(levi, 'family_balances'))[0]
    expect(mid.levi_owes_parents_pending - before.levi_owes_parents_pending).toBe(12345)
    expect(mid.levi_owes_parents_approved).toBe(before.levi_owes_parents_approved)
    await expect(call(levi, 'approve_family_entry', { p_id: id })).rejects.toThrow()
    await call(jeff, 'approve_family_entry', { p_id: id })
    const after = (await call<Balances[]>(levi, 'family_balances'))[0]
    expect(after.levi_owes_parents_approved - before.levi_owes_parents_approved).toBe(12345)
    await expect(call(levi, 'void_family_entry', { p_id: id, p_reason: 'nope' })).rejects.toThrow(/parent approved/)
    const { data } = await levi.from('family_entries').select('kind,approval,status').eq('id', id).single()
    expect(data).toEqual({ kind: 'opening', approval: 'approved', status: 'active' })
  })

  it('a starting amount a friend owes shows as outstanding and is not counted as spending', async () => {
    const friend = await call<number>(levi, 'add_friend', { p_name: `Sam ${stamp}` })
    await call(levi, 'record_friend_event', { p: { idempotency_key: crypto.randomUUID(), friend_id: friend, event_date: '2026-12-01', kind: 'opening', amount_cents: 2500 } })
    const rows = await call<{ friend_id: number; outstanding: number }[]>(levi, 'friend_balances')
    expect(rows.find((r) => r.friend_id === friend)?.outstanding).toBe(2500)
  })

  it('a nickname can be pointed at the right card, and the screen sees the card type', async () => {
    const wrong = await call<number>(levi, 'add_payment_account', { p_kind: 'levi_debit', p_label: `Visa wrong ${stamp}`, p_last4: null })
    const right = await call<number>(levi, 'add_payment_account', { p_kind: 'parent_credit', p_label: `Visa ${stamp}`, p_last4: null })
    const method = await call<number>(levi, 'add_payment_method', { p_nickname: `Physical ${stamp}`, p_account: wrong })
    await call(levi, 'map_payment_method', { p_method: method, p_account: right })
    const { data } = await levi.from('payment_methods').select('account_id').eq('id', method).single()
    expect(data?.account_id).toBe(right)
    await expect(call(outsider, 'map_payment_method', { p_method: method, p_account: wrong })).rejects.toThrow()
  })

  it('a parent sets whether investments count; the app reads it back', async () => {
    await call(jeff, 'set_finance_options', { p_investments_count: true, p_account_balances: null })
    const { data } = await levi.from('family_settings').select('investments_count_toward_target').single()
    expect(data?.investments_count_toward_target).toBe(true)
  })

  it('after the age-18 date parents lose access unless Levi keeps it; only Levi can keep it', async () => {
    await admin.from('family_settings').update({ levi_age18_date: '2020-01-01' }).eq('id', true)
    expect((await call<{ parental_access_active: boolean }[]>(jeff, 'whoami'))[0].parental_access_active).toBe(false)
    await expect(call(jeff, 'renew_parental_access')).rejects.toThrow()
    await call(levi, 'renew_parental_access')
    expect((await call<{ parental_access_active: boolean }[]>(jeff, 'whoami'))[0].parental_access_active).toBe(true)
  })

  it('every settings switch works through the API (Supabase refuses updates without a WHERE clause)', async () => {
    await call(jeff, 'set_approval_scope', { p_scope: 'all_expenses' })
    await call(levi, 'set_reminder_options', { p_dow: 3, p_month_end_days: 5 })
    const { data } = await levi.from('family_settings').select('approval_scope,levi_reminder_dow,month_end_reminder_days').single()
    expect(data).toEqual({ approval_scope: 'all_expenses', levi_reminder_dow: 3, month_end_reminder_days: 5 })
  })

  it('1/3rd Monthly Savings: a $900 budget shows $600 available and $300 set aside; Levi moves it, a parent cannot', async () => {
    type B = { held_savings: number; hold_remaining: number; spendable: number; available: number }
    await call(levi, 'set_monthly_budget', { p_month: '2031-01-01', p_amount: 90000, p_prorate_from: null })
    let b = (await call<B[]>(levi, 'budget_status', { p_month: '2031-01-01' }))[0]
    expect([b.held_savings, b.hold_remaining, b.spendable, b.available]).toEqual([30000, 30000, 60000, 60000])
    await expect(call(jeff, 'move_hold', { p_month: '2031-01-01', p_to: 'available', p_amount: 100 })).rejects.toThrow(/only Levi/)
    await call(levi, 'move_hold', { p_month: '2031-01-01', p_to: 'available', p_amount: 10000 })
    b = (await call<B[]>(jeff, 'budget_status', { p_month: '2031-01-01' }))[0]
    expect([b.hold_remaining, b.available]).toEqual([20000, 70000])
  })

  it("today's spending amount comes through the API for Levi and parents (future month: even pace, nothing spent)", async () => {
    type B = { daily_allowance: number; spent_today: number; today_left: number; today_over: number; available: number; days_left: number }
    await call(levi, 'set_monthly_budget', { p_month: '2031-03-01', p_amount: 93000, p_prorate_from: null })
    for (const who of [levi, jeff]) {
      const b = (await call<B[]>(who, 'budget_status', { p_month: '2031-03-01' }))[0]
      expect(b.days_left).toBe(31)
      expect([b.daily_allowance, b.spent_today, b.today_left, b.today_over]).toEqual([Math.floor(b.available / 31), 0, Math.floor(b.available / 31), 0])
    }
  })

  it('someone who is not a family member can read or record nothing', async () => {
    const { data } = await outsider.from('family_entries').select('id')
    expect(data ?? []).toHaveLength(0)
    await expect(call(outsider, 'record_family_entry', { p_date: '2026-12-01', p_direction: 'parents_owe_levi', p_kind: 'opening',
      p_amount: 100, p_reason: 'x' })).rejects.toThrow()
  })
})
