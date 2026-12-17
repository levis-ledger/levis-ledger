-- Phase 5: read-only figures for dashboards, charts and the monthly report (spec §20, §21).
-- Nothing here changes money; every number is derived from the same ledger the rest of the app uses.
-- Rules: docs/FINANCIAL_MODEL.md §15.

-- One row per calendar month (America/New_York dates) from p_from to p_to, at most 36 months.
-- Items waiting for approval are included; rejected items and voided records are not.
create or replace function public.report_months(p_from date, p_to date)
  returns table (month date, employment_gross bigint, other_income bigint, family_deductions bigint,
                 personal_spent bigint, parent_covered bigint, fronted_for_friends bigint, friend_repaid bigint,
                 reserved_to_funds bigint, fund_spent bigint, savings_net bigint, investment_net bigint,
                 savings_target bigint, savings_counted bigint, savings_balance_end bigint, investment_balance_end bigint,
                 pending_cents bigint)
  language plpgsql stable security invoker set search_path = '' as
$$
declare m0 date; m1 date; sp record; n int := 0;
begin
  if not app.is_member() then return; end if;
  if p_from is null or p_to is null or p_to < p_from then perform app.fail('choose a start month before the end month'); end if;
  m0 := app.month_start(p_from);
  while m0 <= app.month_start(p_to) loop
    n := n + 1;
    if n > 36 then perform app.fail('choose 36 months or fewer'); end if;
    m1 := app.month_end(m0);
    select * into sp from public.savings_progress(m0, m1);
    return query
    with fx as (
      select e.effect, e.amount_cents, e.source, e.fund_id, e.approval
        from public.ledger_effects e
       where e.effect_date between m0 and m1 and e.approval <> 'rejected')
    select m0,
      coalesce((select sum(i.gross_cents) from public.income i where i.status = 'active' and i.source = 'employment'
                 and i.income_date between m0 and m1), 0)::bigint,
      coalesce((select sum(i.gross_cents) from public.income i where i.status = 'active' and i.source <> 'employment'
                 and i.income_date between m0 and m1), 0)::bigint,
      coalesce((select sum(i.family_deduction_cents) from public.income i where i.status = 'active'
                 and i.income_date between m0 and m1), 0)::bigint,
      coalesce((select sum(x.amount_cents) from fx x where x.effect = 'personal_expense'), 0)::bigint,
      coalesce((select sum(x.amount_cents) from fx x where x.effect = 'parent_covered'), 0)::bigint,
      coalesce((select sum(x.amount_cents) from fx x where x.effect = 'friend_owes_levi' and x.source = 'transaction'), 0)::bigint,
      coalesce((select sum(x.amount_cents) from fx x where x.effect = 'friend_repaid'), 0)::bigint,
      coalesce((select sum(f.amount_cents) from public.fund_movements f where f.status = 'active' and f.from_budget
                 and f.move_date between m0 and m1), 0)::bigint,
      coalesce((select sum(x.amount_cents) from fx x where x.effect = 'personal_expense' and x.fund_id is not null), 0)::bigint,
      coalesce((select sum(s.amount_cents) from public.savings_movements s join public.savings_pots p on p.id = s.pot_id
                 where s.status = 'active' and p.kind = 'savings' and s.kind <> 'opening' and s.move_date between m0 and m1), 0)::bigint,
      coalesce((select sum(s.amount_cents) from public.savings_movements s join public.savings_pots p on p.id = s.pot_id
                 where s.status = 'active' and p.kind = 'investment' and s.kind <> 'opening' and s.move_date between m0 and m1), 0)::bigint,
      sp.target_cents, sp.actual_cents,
      coalesce((select sum(s.amount_cents) from public.savings_movements s join public.savings_pots p on p.id = s.pot_id
                 where s.status = 'active' and p.kind = 'savings' and s.move_date <= m1), 0)::bigint,
      coalesce((select sum(s.amount_cents) from public.savings_movements s join public.savings_pots p on p.id = s.pot_id
                 where s.status = 'active' and p.kind = 'investment' and s.move_date <= m1), 0)::bigint,
      coalesce((select sum(x.amount_cents) from fx x where x.approval = 'pending'
                 and x.effect in ('personal_expense', 'parent_covered')), 0)::bigint;
    m0 := (m0 + interval '1 month')::date;
  end loop;
end
$$;

-- Spending by category and month, kept apart by who bears it (Levi's own costs versus parent-covered).
create or replace function public.report_categories(p_from date, p_to date)
  returns table (month date, category_id bigint, category text, personal bigint, parent_covered bigint)
  language sql stable security invoker set search_path = '' as
$$
  select app.month_start(e.effect_date), c.id, c.name,
         coalesce(sum(e.amount_cents) filter (where e.effect = 'personal_expense'), 0)::bigint,
         coalesce(sum(e.amount_cents) filter (where e.effect = 'parent_covered'), 0)::bigint
    from public.ledger_effects e join public.categories c on c.id = e.category_id
   where app.is_member() and e.approval <> 'rejected' and e.effect in ('personal_expense', 'parent_covered')
     and e.effect_date between app.month_start(p_from) and app.month_end(p_to)
   group by 1, 2, 3
  having sum(e.amount_cents) <> 0
   order by 1, 2
$$;

do $$
declare f text;
begin
  for f in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('report_months', 'report_categories') loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
