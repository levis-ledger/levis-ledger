-- Phase 5: report figures (spec §21). Every chart and report number must equal the ledger, with no double counting.
-- Rules: docs/FINANCIAL_MODEL.md §15.
begin;
-- Rules here predate the 1/3rd Monthly Savings hold (D-013); it is tested in 007_monthly_hold.test.sql.
update public.family_settings set hold_one_third = false where id;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-00000000000a', 'levi@test.local',    'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000b', 'jeff@test.local',    'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000c', 'valerie@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000d', 'stranger@test.local','authenticated', 'authenticated');
insert into public.members (user_id, role, display_name) values
  ('00000000-0000-0000-0000-00000000000a', 'levi',   'Levi'),
  ('00000000-0000-0000-0000-00000000000b', 'parent', 'Jeff'),
  ('00000000-0000-0000-0000-00000000000c', 'parent', 'Valerie');

-- ---------------------------------------------------------------- helpers
create temp table ids (k text primary key, v uuid);
grant all on ids to authenticated;

create function pg_temp.login(who text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub',
           case who when 'levi' then '00000000-0000-0000-0000-00000000000a' when 'jeff' then '00000000-0000-0000-0000-00000000000b'
                    when 'valerie' then '00000000-0000-0000-0000-00000000000c' else '00000000-0000-0000-0000-00000000000d' end,
           'role', 'authenticated')::text, true),
         set_config('role', 'authenticated', true);
$$;
create function pg_temp.id(key text) returns uuid language sql as $$ select v from ids where k = key $$;
create function pg_temp.cat(n text) returns bigint language sql as $$ select id from public.categories where name ilike n || '%' $$;
create function pg_temp.pm(n text) returns bigint language sql as $$ select id from public.payment_methods where nickname = n $$;
create function pg_temp.fr(n text) returns bigint language sql as $$ select id from public.friends where name = n $$;
create function pg_temp.fund(n text) returns bigint language sql as $$ select id from public.funds where name = n $$;
create function pg_temp.pot(n text) returns bigint language sql as $$ select id from public.savings_pots where name = n $$;
-- one allocation line
create function pg_temp.l(amount bigint, bearer text, cat text, friend text default null, fund text default null) returns jsonb
  language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('amount_cents', amount, 'bearer', bearer, 'category_id', pg_temp.cat(cat),
                                              'friend_id', pg_temp.fr(friend), 'fund_id', pg_temp.fund(fund)))
$$;
-- post an expense and remember its id under a key
create function pg_temp.exp(key text, method text, total bigint, lines jsonb, d date, extra jsonb default '{}') returns uuid
  language plpgsql as $$
declare i uuid;
begin
  i := public.post_expense(jsonb_build_object('idempotency_key', gen_random_uuid(), 'txn_date', d, 'merchant', key,
         'payment_method_id', pg_temp.pm(method), 'total_cents', total, 'lines', lines) || extra);
  insert into ids values (key, i) on conflict (k) do update set v = excluded.v;
  return i;
end $$;
create function pg_temp.eff(key text, e text) returns bigint language sql as $$
  select coalesce(sum(amount_cents), 0)::bigint from public.ledger_effects where source_id = pg_temp.id(key) and effect = e
$$;
create function pg_temp.owed(friend text) returns bigint language sql as $$
  select outstanding from public.friend_balances() where name = friend
$$;

select pg_temp.login('levi');
select public.add_payment_method('Debit card', public.add_payment_account('levi_debit', 'Levi checking debit', '1234'));
select public.add_payment_method('Physical', public.add_payment_account('parent_credit', 'Parents Visa'));
select public.add_friend('Sam');
select public.create_fund('Trip', null, 60000);
select public.create_savings_pot('savings', 'Long-term');
select public.create_savings_pot('investment', 'Roth IRA', null, null, 100000, '2026-03-01');

-- ---------------------------------------------------------------- March 2026
select pg_temp.exp('m1', 'Debit card', 2000, jsonb_build_array(pg_temp.l(2000, 'levi', 'Gifts')), '2026-03-02');
select pg_temp.exp('m2', 'Debit card', 3000, jsonb_build_array(pg_temp.l(3000, 'parents', 'Gas')), '2026-03-03');
select pg_temp.exp('m3', 'Physical', 5000, jsonb_build_array(pg_temp.l(3000, 'parents', 'Clothing'), pg_temp.l(2000, 'levi', 'Clothing')), '2026-03-04');
select pg_temp.exp('m4', 'Debit card', 1600, jsonb_build_array(pg_temp.l(1000, 'friend_repay', 'Restaurants', 'Sam'), pg_temp.l(600, 'levi', 'Restaurants')), '2026-03-05');
select pg_temp.exp('m5', 'Physical', 900, jsonb_build_array(pg_temp.l(900, 'levi', 'Entertainment')), '2026-03-06');   -- will be rejected
select pg_temp.exp('m6', 'Debit card', 700, jsonb_build_array(pg_temp.l(700, 'levi', 'Gifts')), '2026-03-07');
select public.void_transaction(pg_temp.id('m6'), 'entered twice');
select public.record_friend_event(jsonb_build_object('idempotency_key', gen_random_uuid(), 'friend_id', pg_temp.fr('Sam'),
       'event_date', '2026-03-20', 'kind', 'repayment', 'amount_cents', 400));
select public.record_income(jsonb_build_object('idempotency_key', gen_random_uuid(), 'income_date', '2026-03-31',
       'source', 'employment', 'pay_period', '2026-03', 'gross_cents', 60000, 'family_deduction_cents', 10000));
select public.record_income(jsonb_build_object('idempotency_key', gen_random_uuid(), 'income_date', '2026-03-25',
       'source', 'gift', 'description', 'Grandma', 'gross_cents', 10000));
select public.fund_contribute(pg_temp.fund('Trip'), 20000, '2026-03-10');
select public.savings_move(pg_temp.pot('Long-term'), 'contribution', 19800, '2026-03-31');
select public.savings_move(pg_temp.pot('Roth IRA'), 'contribution', 3000, '2026-03-31');

-- ---------------------------------------------------------------- April 2026
select pg_temp.exp('a1', 'Debit card', 25000, jsonb_build_array(pg_temp.l(20000, 'levi', 'Entertainment', null, 'Trip'), pg_temp.l(5000, 'levi', 'Entertainment')), '2026-04-10');
select pg_temp.exp('a2', 'Debit card', -500, jsonb_build_array(pg_temp.l(-500, 'levi', 'Gifts')), '2026-04-11');   -- refund
select public.savings_transfer(pg_temp.pot('Long-term'), pg_temp.pot('Roth IRA'), 1000, '2026-04-15');

select pg_temp.login('jeff');
select public.approve_transactions(array[pg_temp.id('m3')]);
select public.reject_transaction(pg_temp.id('m5'), 'not covered');
select pg_temp.exp('j1', 'Physical', 1234, jsonb_build_array(pg_temp.l(1234, 'parents', 'Gas')), '2026-03-15');   -- parent entry, still counts

-- ================================================================= report_months
select pg_temp.login('levi');
select is((select count(*)::int from public.report_months('2026-03-17', '2026-05-02')), 3, 'one row per month, from any day in the first to any day in the last');
select results_eq($$ select employment_gross, other_income, family_deductions from public.report_months('2026-03-01', '2026-03-31') $$,
                  $$ values (60000::bigint, 10000::bigint, 10000::bigint) $$, 'income: employment gross, gifts kept apart, deduction shown separately');
select is((select personal_spent from public.report_months('2026-03-01', '2026-03-31')), 4600::bigint,
          'Levi''s own costs: $20 gift + $20 clothing share + $6 own meal; rejected and voided items excluded; friend loan is not his cost');
select is((select parent_covered from public.report_months('2026-03-01', '2026-03-31')), 7234::bigint,
          'parent-covered: $30 gas (pending, included) + $30 clothing + $12.34 gas');
select is((select pending_cents from public.report_months('2026-03-01', '2026-03-31')), 3000::bigint,
          'pending shown so a chart can say how much is still waiting: m2 $30 (a parent''s own entry needs no approval)');
select results_eq($$ select fronted_for_friends, friend_repaid from public.report_months('2026-03-01', '2026-03-31') $$,
                  $$ values (1000::bigint, 400::bigint) $$, 'receivables apart from spending: $10 fronted, $4 repaid');
select results_eq($$ select reserved_to_funds, fund_spent from public.report_months('2026-03-01', '2026-04-30') $$,
                  $$ values (20000::bigint, 0::bigint), (0::bigint, 20000::bigint) $$,
                  'reserve transfers are not spending; the funded part of a purchase counts once, in the month it happened');
select is((select personal_spent from public.report_months('2026-04-01', '2026-04-30')), 24500::bigint, 'April: $250 trip purchase less a $5 refund');
select results_eq($$ select savings_net, investment_net, savings_balance_end, investment_balance_end from public.report_months('2026-03-01', '2026-04-30') $$,
                  $$ values (19800::bigint, 3000::bigint, 19800::bigint, 103000::bigint), (-1000::bigint, 1000::bigint, 18800::bigint, 104000::bigint) $$,
                  'savings and investments: opening balance is not a contribution; a transfer moves money without creating any');
select results_eq($$ select savings_target, savings_counted from public.report_months('2026-03-01', '2026-03-31') $$,
                  $$ select target_cents, actual_cents from public.savings_progress('2026-03-01', '2026-03-31') $$,
                  'savings target and counted contributions match savings_progress exactly');
select is((select sum(personal_spent + parent_covered + fronted_for_friends)::bigint from public.report_months('2026-03-01', '2026-03-31')),
          (select sum(l.amount_cents)::bigint from public.transactions t join public.allocation_lines l on l.transaction_id = t.id
            where t.status = 'active' and t.approval <> 'rejected' and t.txn_date between '2026-03-01' and '2026-03-31'),
          'every non-rejected allocation line is counted exactly once');
select is((select personal_spent from public.report_months('2026-03-01', '2026-03-31')),
          (select b.spent from public.budget_status('2026-03-01') b) - 900::bigint,
          'agrees with the budget''s spending once the rejected $9 (which the budget keeps until resolved) is set aside');
select throws_ok($$ select * from public.report_months('2026-01-01', '2029-12-01') $$, 'P0001', 'choose 36 months or fewer', 'range is limited');
select throws_ok($$ select * from public.report_months('2026-05-01', '2026-03-01') $$, 'P0001', null, 'start after end is refused');

-- ================================================================= report_categories
select results_eq($$ select category, personal, parent_covered from public.report_categories('2026-03-01', '2026-03-31') order by category_id $$,
                  $$ values ('Restaurants / fast food', 600::bigint, 0::bigint), ('Gas / fuel', 0::bigint, 4234::bigint),
                            ('Clothing / shoes', 2000::bigint, 3000::bigint), ('Gifts', 2000::bigint, 0::bigint) $$,
                  'by category, Levi''s costs and parent-covered kept apart; rejected/voided/friend loans excluded');
select is((select sum(personal)::bigint from public.report_categories('2026-03-01', '2026-03-31')),
          (select personal_spent from public.report_months('2026-03-01', '2026-03-31')), 'category totals equal the month total');
select is((select personal from public.report_categories('2026-04-01', '2026-04-30') where category like 'Gifts%'), -500::bigint, 'a refund lowers its category');

-- ================================================================= access
select pg_temp.login('valerie');
select is((select personal_spent from public.report_months('2026-03-01', '2026-03-31')), 4600::bigint, 'a parent sees the same figures');
select pg_temp.login('stranger');
select is((select count(*)::int from public.report_months('2026-03-01', '2026-03-31')), 0, 'a non-member gets nothing');
select is((select count(*)::int from public.report_categories('2026-03-01', '2026-03-31')), 0, '...from either function');
reset role;
select ok(not has_function_privilege('anon', 'public.report_months(date, date)', 'execute'), 'anonymous visitors cannot call it');

select * from finish();
rollback;
