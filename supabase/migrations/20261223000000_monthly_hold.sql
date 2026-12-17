-- Phase 7: 1/3rd Monthly Savings (D-013, FINANCIAL_MODEL §16). Requested by Jeff 2026-12-17.
-- One third of each month's budget is held aside when the budget is entered; Levi moves it to Available, a planned
-- fund, long-term savings or an investment. Additive: new columns default to "no hold" for anything already closed.

-- ===================================================================== settings and markers
alter table public.family_settings add column hold_one_third boolean not null default true;   -- applies to budgets set from now on
alter table public.monthly_budgets add column hold_one_third boolean not null default false;  -- snapshot per month
select app.set_reason('1/3rd Monthly Savings starts (D-013)');
update public.monthly_budgets mb set hold_one_third = true
 where not exists (select 1 from public.month_closes c where c.month = mb.month);

alter table public.fund_movements add column from_hold boolean not null default false,
  add constraint fund_movements_from_hold check (not from_hold or (from_budget and kind = 'contribution'));
alter table public.savings_movements add column from_hold boolean not null default false,
  add constraint savings_movements_from_hold check (not from_hold or (from_budget and kind = 'contribution'));

-- Hold given back to this month's spending ("to Available").
create table public.hold_releases (
  id           bigint generated always as identity primary key,
  month        date not null check (extract(day from month) = 1),
  amount_cents bigint not null check (amount_cents > 0),
  status       public.record_status not null default 'active',
  void_reason  text,
  voided_by    uuid,
  voided_at    timestamptz,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  check ((status = 'void') = (void_reason is not null))
);
select app.protect('public.hold_releases', array['status','void_reason','voided_by','voided_at']);
alter table public.hold_releases enable row level security;
revoke all on public.hold_releases from anon, authenticated;
grant select on public.hold_releases to authenticated;
create policy hold_releases_read on public.hold_releases for select to authenticated using (app.is_member());

-- ===================================================================== the hold for a month
-- held = round_half_up(discretionary / 3) when the month has the hold; moved = active releases and active fund or
-- savings contributions marked from_hold dated in the month; remaining never below zero.
create or replace function app.hold_status(p_month date, p_disc bigint, p_on boolean)
  returns table (held bigint, moved bigint, remaining bigint)
  language plpgsql stable security definer set search_path = '' as
$$
declare m0 date := app.month_start(p_month); m1 date := app.month_end(p_month); v_held bigint; v_moved bigint;
begin
  v_held := case when p_on then app.div_round(greatest(p_disc, 0), 3) else 0 end;
  v_moved := coalesce((select sum(r.amount_cents) from public.hold_releases r where r.month = m0 and r.status = 'active'), 0)
           + coalesce((select sum(f.amount_cents) from public.fund_movements f
                        where f.from_hold and f.status = 'active' and f.move_date between m0 and m1), 0)
           + coalesce((select sum(s.amount_cents) from public.savings_movements s
                        where s.from_hold and s.status = 'active' and s.move_date between m0 and m1), 0);
  return query select v_held, v_moved, greatest(0, v_held - v_moved);
end
$$;

-- ===================================================================== budget status (adds the hold; same as Phase 4 otherwise)
drop function public.budget_status(date, date);
create function public.budget_status(p_month date, p_as_of date default null)
  returns table (month date, budget_set boolean, is_partial boolean, discretionary bigint, carryforward_in bigint,
                 adjustments bigint, reserved_to_funds bigint, saved_from_budget bigint, carryforward_out bigint,
                 spendable bigint, spent bigint, spent_pending bigint, fronted_for_friends bigint,
                 friend_repayments bigint, used bigint, available bigint, deficit bigint, used_percent int,
                 warning_level int, days_left int, weekly_allowance bigint, closed boolean,
                 held_savings bigint, hold_moved bigint, hold_remaining bigint)
  language plpgsql stable security invoker set search_path = '' as
$$
declare
  m0 date := app.month_start(p_month);
  m1 date := app.month_end(p_month);
  today date := coalesce(p_as_of, app.today());
  b record; v_found boolean := false;
  v_disc bigint := 0; v_cfin bigint; v_adj bigint; v_res bigint; v_sav bigint; v_cfout bigint;
  v_spent bigint; v_pend bigint; v_front bigint; v_rep bigint; v_spendable bigint; v_used bigint; v_avail bigint;
  v_days int; v_week bigint; v_lvl int := 0; v_pct int; h record;
begin
  if not app.is_member() then return; end if;
  select * into b from public.monthly_budgets mb where mb.month = m0;
  v_found := found;
  if v_found then
    v_disc := case when b.prorate_from is null then b.amount_cents
                   else app.div_round(b.amount_cents * ((m1 - b.prorate_from) + 1), (m1 - m0) + 1) end;
  end if;
  v_cfin  := coalesce((select c.carryforward_cents from public.month_closes c where c.month = (m0 - interval '1 month')::date), 0);
  v_cfout := coalesce((select c.carryforward_cents from public.month_closes c where c.month = m0), 0);
  v_adj   := coalesce((select sum(a.amount_cents) from public.budget_adjustments a where a.month = m0 and a.status = 'active'), 0);
  v_res   := coalesce((select sum(f.amount_cents) from public.fund_movements f
                        where f.from_budget and f.status = 'active' and f.move_date between m0 and m1), 0);
  v_sav   := coalesce((select sum(s.amount_cents) from public.savings_movements s
                        where s.from_budget and s.status = 'active' and s.move_date between m0 and m1), 0);
  with ev as (
    select t.id, t.approval, t.status, 1 as sgn from public.transactions t
     where t.txn_date <= m1 and app.budget_month(t.txn_date, t.created_at) = m0
    union all
    select t.id, t.approval, t.status, -1 from public.transactions t
     where t.status = 'void' and t.txn_date <= m1 and app.budget_month(t.txn_date, t.voided_at) = m0)
  select coalesce(sum(ev.sgn * l.amount_cents) filter (where l.bearer in ('levi', 'friend_treated') and l.fund_id is null), 0),
         coalesce(sum(l.amount_cents) filter (where l.bearer in ('levi', 'friend_treated') and l.fund_id is null
                                                and ev.status = 'active' and ev.approval in ('pending', 'rejected')), 0),
         coalesce(sum(ev.sgn * l.amount_cents) filter (where l.bearer = 'friend_repay'), 0)
    into v_spent, v_pend, v_front
    from ev join public.allocation_lines l on l.transaction_id = ev.id;
  v_rep := coalesce((select sum(x.sgn * x.amount_cents) from (
             select e.amount_cents, 1 as sgn from public.friend_events e
              where e.kind = 'repayment' and e.event_date <= m1 and app.budget_month(e.event_date, e.created_at) = m0
             union all
             select e.amount_cents, -1 from public.friend_events e
              where e.kind = 'repayment' and e.status = 'void' and e.event_date <= m1
                and app.budget_month(e.event_date, e.voided_at) = m0) x), 0);

  select * into h from app.hold_status(m0, v_disc, v_found and b.hold_one_third);
  v_spendable := v_disc + v_cfin + v_adj - v_res - v_sav - v_cfout - h.remaining;
  v_used      := v_spent + v_front - v_rep;
  v_avail     := v_spendable - v_used;

  v_days := case when today < m0 then (m1 - m0) + 1 when today > m1 then 0 else (m1 - today) + 1 end;
  v_week := case when v_days = 0 then null
                 when v_avail <= 0 then 0
                 else least(v_avail, (v_avail * 7) / v_days) end;
  v_pct := case when v_spendable > 0 then ((v_used * 100) / v_spendable)::int end;
  v_lvl := case when v_used <= 0 then 0
                when v_spendable <= 0 or v_used >= v_spendable then 100
                when v_used * 100 >= v_spendable * 90 then 90
                when v_used * 100 >= v_spendable * 75 then 75
                else 0 end;

  return query select m0, v_found, v_found and b.prorate_from is not null, v_disc, v_cfin, v_adj, v_res, v_sav, v_cfout,
                      v_spendable, v_spent, v_pend, v_front, v_rep, v_used, v_avail, greatest(0, -v_avail),
                      v_pct, v_lvl, v_days, v_week, exists (select 1 from public.month_closes c where c.month = m0),
                      h.held, h.moved, h.remaining;
end
$$;

-- ===================================================================== budgets take the family's hold setting
create or replace function public.set_monthly_budget(p_month date, p_amount bigint, p_prorate_from date default null) returns void
  language plpgsql security definer set search_path = '' as
$$
declare m date := app.month_start(p_month);
begin
  perform app.require_levi();
  if app.month_closed(m) then perform app.fail('this month is closed'); end if;
  insert into public.monthly_budgets (month, amount_cents, prorate_from, set_by, hold_one_third)
  values (m, p_amount, p_prorate_from, auth.uid(), (select s.hold_one_third from public.family_settings s where s.id))
  on conflict (month) do update set amount_cents = excluded.amount_cents, prorate_from = excluded.prorate_from, set_by = excluded.set_by;
end
$$;

-- ===================================================================== moving the hold (Levi only)
-- p_to: 'available' | 'fund' (p_target = fund id) | 'savings' (p_target = savings or investment pot id)
create or replace function public.move_hold(p_month date, p_to text, p_amount bigint, p_target bigint default null) returns bigint
  language plpgsql security definer set search_path = '' as
$$
declare
  m0 date := app.month_start(p_month); m1 date := app.month_end(p_month);
  d date := least(greatest(app.today(), m0), m1); s record; i bigint;
begin
  perform app.require_levi();
  if p_amount is null or p_amount <= 0 then perform app.fail('amount must be positive'); end if;
  if app.month_closed(m0) then perform app.fail('that month is closed'); end if;
  select * into s from public.budget_status(m0);
  if p_amount > s.hold_remaining then
    perform app.fail(format('only %s cents are left in 1/3rd Monthly Savings', s.hold_remaining));
  end if;
  if p_to = 'available' then
    insert into public.hold_releases (month, amount_cents, created_by) values (m0, p_amount, auth.uid()) returning id into i;
  elsif p_to = 'fund' then
    if not exists (select 1 from public.funds where id = p_target and status = 'open') then perform app.fail('fund not found or closed'); end if;
    insert into public.fund_movements (fund_id, move_date, kind, amount_cents, from_budget, from_hold, notes, created_by)
    values (p_target, d, 'contribution', p_amount, true, true, 'from 1/3rd Monthly Savings', auth.uid()) returning id into i;
  elsif p_to = 'savings' then
    if not exists (select 1 from public.savings_pots where id = p_target and status = 'open') then perform app.fail('not found or closed'); end if;
    insert into public.savings_movements (pot_id, move_date, kind, amount_cents, from_budget, from_hold, notes, created_by)
    values (p_target, d, 'contribution', p_amount, true, true, 'from 1/3rd Monthly Savings', auth.uid()) returning id into i;
  else
    perform app.fail('choose Available, a fund, or savings');
  end if;
  return i;
end
$$;

create or replace function public.void_hold_release(p_id bigint, p_reason text) returns void
  language plpgsql security definer set search_path = '' as
$$
declare m date;
begin
  perform app.require_levi();
  if nullif(trim(p_reason), '') is null then perform app.fail('a reason is required'); end if;
  select month into m from public.hold_releases where id = p_id and status = 'active';
  if m is null then perform app.fail('not found or already void'); end if;
  if app.month_closed(m) then perform app.fail('that month is closed'); end if;
  perform app.set_reason(p_reason);
  update public.hold_releases set status = 'void', void_reason = p_reason, voided_by = auth.uid(), voided_at = now() where id = p_id;
end
$$;

-- ===================================================================== month end: the hold must be empty first
create or replace function public.close_month(p_month date, p_carryforward bigint, p_choices jsonb default '[]'::jsonb) returns void
  language plpgsql security definer set search_path = '' as
$$
declare
  m0 date := app.month_start(p_month); m1 date := app.month_end(p_month);
  s record; c record; v_total bigint := 0;
begin
  perform app.require_levi();
  if app.today() < m1 then perform app.fail('a month can be closed from its last day onward'); end if;
  if app.month_closed(m0) then perform app.fail('this month is already closed'); end if;
  if exists (select 1 from public.month_closes where month > m0) then perform app.fail('a later month is already closed'); end if;
  select * into s from public.budget_status(m0, m1);
  if s.hold_remaining > 0 then
    perform app.fail(format('move the %s cents left in 1/3rd Monthly Savings first (to Available, a fund, savings or investments)', s.hold_remaining));
  end if;
  if s.available < 0 then
    if p_carryforward <> s.available or jsonb_array_length(coalesce(p_choices, '[]')) > 0 then
      perform app.fail(format('the month ended %s cents over budget; that deficit carries forward', -s.available));
    end if;
  else
    if p_carryforward < 0 then perform app.fail('carryforward cannot be negative'); end if;
    v_total := p_carryforward + coalesce((select sum((x ->> 'amount_cents')::bigint) from jsonb_array_elements(p_choices) x), 0);
    if v_total > s.available then
      perform app.fail(format('choices add up to %s cents but only %s cents are left', v_total, s.available));
    end if;
  end if;
  insert into public.month_closes (month, carryforward_cents, closed_by) values (m0, p_carryforward, auth.uid());
  for c in select (x ->> 'type') t, (x ->> 'id')::bigint i, (x ->> 'amount_cents')::bigint a from jsonb_array_elements(p_choices) x loop
    if c.a is null or c.a <= 0 then perform app.fail('each choice needs a positive amount'); end if;
    if c.t = 'fund' then
      if not exists (select 1 from public.funds where id = c.i and status = 'open') then perform app.fail('fund not open'); end if;
      insert into public.fund_movements (fund_id, move_date, kind, amount_cents, from_budget, month_close, created_by)
      values (c.i, m1, 'contribution', c.a, true, m0, auth.uid());
    elsif c.t = 'savings' then
      if not exists (select 1 from public.savings_pots where id = c.i and status = 'open') then perform app.fail('savings not open'); end if;
      insert into public.savings_movements (pot_id, move_date, kind, amount_cents, from_budget, month_close, created_by)
      values (c.i, m1, 'contribution', c.a, true, m0, auth.uid());
    else
      perform app.fail('choice type must be savings or fund');
    end if;
  end loop;
end
$$;

-- ===================================================================== grants
revoke all on function app.hold_status(date, bigint, boolean) from public;
grant execute on function app.hold_status(date, bigint, boolean) to authenticated;
do $$
declare f text;
begin
  foreach f in array array['public.budget_status(date, date)', 'public.move_hold(date, text, bigint, bigint)',
                           'public.void_hold_release(bigint, text)', 'public.set_monthly_budget(date, bigint, date)',
                           'public.close_month(date, bigint, jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
