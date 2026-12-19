-- Today's spending amount on the budget (Jeff, 2026-12-19, D-015). Rules: docs/FINANCIAL_MODEL.md §18.
-- Display only: budget_status is re-created with exactly one change, four new columns at the end
-- (daily_allowance, spent_today, today_left, today_over). No table, stored data or other function changes.
-- Other functions call budget_status with "select * into <record>", so the extra columns don't affect them.

-- ===================================================================== budget status (adds today's amount; same as monthly_hold otherwise)
drop function public.budget_status(date, date);
create function public.budget_status(p_month date, p_as_of date default null)
  returns table (month date, budget_set boolean, is_partial boolean, discretionary bigint, carryforward_in bigint,
                 adjustments bigint, reserved_to_funds bigint, saved_from_budget bigint, carryforward_out bigint,
                 spendable bigint, spent bigint, spent_pending bigint, fronted_for_friends bigint,
                 friend_repayments bigint, used bigint, available bigint, deficit bigint, used_percent int,
                 warning_level int, days_left int, weekly_allowance bigint, closed boolean,
                 held_savings bigint, hold_moved bigint, hold_remaining bigint,
                 daily_allowance bigint, spent_today bigint, today_left bigint, today_over bigint)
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
  v_today bigint := 0; v_start bigint; v_daily bigint;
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
  -- Today's amount (FINANCIAL_MODEL §18): the same items as "used", active and dated today, in this month's budget.
  if today between m0 and m1 then
    v_today := coalesce((select sum(l.amount_cents) from public.transactions t
                           join public.allocation_lines l on l.transaction_id = t.id
                          where t.status = 'active' and t.txn_date = today and app.budget_month(t.txn_date, t.created_at) = m0
                            and ((l.bearer in ('levi', 'friend_treated') and l.fund_id is null) or l.bearer = 'friend_repay')), 0)
             - coalesce((select sum(e.amount_cents) from public.friend_events e
                          where e.kind = 'repayment' and e.status = 'active' and e.event_date = today
                            and app.budget_month(e.event_date, e.created_at) = m0), 0);
  end if;
  v_start := v_avail + v_today;
  v_daily := case when v_days = 0 then null
                  when v_start <= 0 then 0
                  else v_start / v_days end;

  v_pct := case when v_spendable > 0 then ((v_used * 100) / v_spendable)::int end;
  v_lvl := case when v_used <= 0 then 0
                when v_spendable <= 0 or v_used >= v_spendable then 100
                when v_used * 100 >= v_spendable * 90 then 90
                when v_used * 100 >= v_spendable * 75 then 75
                else 0 end;

  return query select m0, v_found, v_found and b.prorate_from is not null, v_disc, v_cfin, v_adj, v_res, v_sav, v_cfout,
                      v_spendable, v_spent, v_pend, v_front, v_rep, v_used, v_avail, greatest(0, -v_avail),
                      v_pct, v_lvl, v_days, v_week, exists (select 1 from public.month_closes c where c.month = m0),
                      h.held, h.moved, h.remaining,
                      v_daily, case when v_days = 0 then null else v_today end,
                      case when v_days = 0 then null else greatest(0, v_daily - v_today) end,
                      case when v_days = 0 then null else greatest(0, v_today - v_daily) end;
end
$$;

revoke all on function public.budget_status(date, date) from public, anon;
grant execute on function public.budget_status(date, date) to authenticated;
