-- Phase 7: 1/3rd Monthly Savings (D-013). Rules: docs/FINANCIAL_MODEL.md §16.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-00000000000a', 'levi@test.local',    'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000b', 'jeff@test.local',    'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000d', 'stranger@test.local','authenticated', 'authenticated');
insert into public.members (user_id, role, display_name) values
  ('00000000-0000-0000-0000-00000000000a', 'levi',   'Levi'),
  ('00000000-0000-0000-0000-00000000000b', 'parent', 'Jeff');

create function pg_temp.login(who text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub',
           case who when 'levi' then '00000000-0000-0000-0000-00000000000a' when 'jeff' then '00000000-0000-0000-0000-00000000000b'
                    else '00000000-0000-0000-0000-00000000000d' end, 'role', 'authenticated')::text, true),
         set_config('role', 'authenticated', true);
$$;
create function pg_temp.col(m date, c text) returns bigint language plpgsql as $$
declare v bigint; begin execute format('select %I from public.budget_status($1)', c) into v using m; return v; end $$;

select pg_temp.login('levi');
select public.add_payment_method('Debit card', public.add_payment_account('levi_debit', 'Levi debit'));
select public.create_fund('Trip');
select public.create_savings_pot('savings', 'Long-term');
select public.create_savings_pot('investment', 'Roth IRA');

-- ---------------------------------------------------------------- the hold
select public.set_monthly_budget('2026-03-01', 90000);
select is(pg_temp.col('2026-03-01', 'held_savings'), 30000::bigint, '$900 budget holds $300');
select is(pg_temp.col('2026-03-01', 'spendable'), 60000::bigint, 'spendable is $600');
select is(pg_temp.col('2026-03-01', 'available'), 60000::bigint, 'Available is $600');

select public.set_monthly_budget('2026-04-01', 10000);
select is(pg_temp.col('2026-04-01', 'held_savings'), 3333::bigint, '$100 holds $33.33 (rounded half up)');
select is(pg_temp.col('2026-04-01', 'spendable'), 6667::bigint, 'and leaves $66.67, nothing lost');

select public.set_monthly_budget('2026-06-01', 30000, '2026-06-16');   -- partial month: 15 of 30 days = $150
select is(pg_temp.col('2026-06-01', 'held_savings'), 5000::bigint, 'partial month holds a third of the prorated budget');

-- carryforward and gifts are not held
select public.add_budget_adjustment('2026-03-01', 6000, 'birthday money to spend');
select is(pg_temp.col('2026-03-01', 'held_savings'), 30000::bigint, 'a budget adjustment is not held');
select is(pg_temp.col('2026-03-01', 'spendable'), 66000::bigint, 'but it is spendable');

-- ---------------------------------------------------------------- moves
select public.move_hold('2026-03-01', 'available', 5000);
select is(pg_temp.col('2026-03-01', 'hold_remaining'), 25000::bigint, '$50 to Available leaves $250 held');
select is(pg_temp.col('2026-03-01', 'spendable'), 71000::bigint, 'and adds $50 to spendable');

select public.move_hold('2026-03-01', 'fund', 10000, (select id from public.funds where name = 'Trip'));
select is(pg_temp.col('2026-03-01', 'hold_remaining'), 15000::bigint, '$100 to the Trip fund leaves $150 held');
select is(pg_temp.col('2026-03-01', 'spendable'), 71000::bigint, 'moving to a fund does not change spendable');
select is((select balance from public.fund_balances() where name = 'Trip'), 10000::bigint, 'the fund has $100');

select public.move_hold('2026-03-01', 'savings', 8000, (select id from public.savings_pots where name = 'Long-term'));
select public.move_hold('2026-03-01', 'savings', 2000, (select id from public.savings_pots where name = 'Roth IRA'));
select is(pg_temp.col('2026-03-01', 'hold_remaining'), 5000::bigint, '$80 savings + $20 investment leave $50 held');
select is(pg_temp.col('2026-03-01', 'spendable'), 71000::bigint, 'spendable still unchanged');
select is((select move_date from public.savings_movements where notes = 'from 1/3rd Monthly Savings' order by id limit 1),
          '2026-03-31'::date, 'a move for a past open month is dated its last day');
select ok((select bool_and(from_budget and from_hold and kind = 'contribution') from public.savings_movements where from_hold),
          'savings moves are ordinary contributions from the budget, marked from the hold');

select throws_ok($$ select public.move_hold('2026-03-01', 'available', 5001) $$, 'P0001',
                 'only 5000 cents are left in 1/3rd Monthly Savings', 'cannot move more than is left');
select throws_ok($$ select public.move_hold('2026-03-01', 'available', 0) $$, 'P0001', 'amount must be positive', 'zero refused');
select throws_ok($$ select public.move_hold('2026-03-01', 'elsewhere', 100) $$, 'P0001', 'choose Available, a fund, or savings', 'unknown destination refused');
select throws_ok($$ select public.move_hold('2026-03-01', 'fund', 100, 999999) $$, 'P0001', 'fund not found or closed', 'missing fund refused');

-- ---------------------------------------------------------------- corrections give it back to the hold
select public.void_hold_release((select id from public.hold_releases where month = '2026-03-01'), 'meant to keep it');
select is(pg_temp.col('2026-03-01', 'hold_remaining'), 10000::bigint, 'voiding the release returns $50 to the hold');
select is(pg_temp.col('2026-03-01', 'spendable'), 66000::bigint, 'and takes it back out of spendable');
select public.void_fund_movement((select id from public.fund_movements where from_hold), 'wrong fund');
select is(pg_temp.col('2026-03-01', 'hold_remaining'), 20000::bigint, 'voiding the fund move returns $100 to the hold');
select is(pg_temp.col('2026-03-01', 'spendable'), 66000::bigint, 'spendable unchanged by that');
select throws_ok($$ select public.void_hold_release((select id from public.hold_releases limit 1), 'again') $$, 'P0001',
                 'not found or already void', 'a release can be voided once');

-- lowering the budget below what was moved never makes the hold negative
select public.set_monthly_budget('2026-03-01', 9000);   -- holds $30, $100 already moved
select is(pg_temp.col('2026-03-01', 'hold_remaining'), 0::bigint, 'hold never goes below zero');
select is(pg_temp.col('2026-03-01', 'spendable'), 5000::bigint, 'the extra $70 moved comes out of the rest: $90 + $60 gift - $100 saved = $50');
select public.set_monthly_budget('2026-03-01', 90000);

-- ---------------------------------------------------------------- savings target counts moves into savings and investments
select pg_temp.login('jeff');
select public.set_finance_options(true, null);
select pg_temp.login('levi');
select is((select actual_cents from public.savings_progress('2026-03-01', '2026-03-31')), 10000::bigint,
          'savings ($80) and investment ($20) moves count toward the target');

-- ---------------------------------------------------------------- month end
select throws_ok($$ select public.close_month('2026-03-01', 0) $$, 'P0001',
  'move the 20000 cents left in 1/3rd Monthly Savings first (to Available, a fund, savings or investments)',
  'a month with money left in the hold cannot be closed');
select public.move_hold('2026-03-01', 'available', 20000);
select is(pg_temp.col('2026-03-01', 'hold_remaining'), 0::bigint, 'hold emptied');
select lives_ok($$ select public.close_month('2026-03-01', (select available from public.budget_status('2026-03-01'))) $$, 'then the month closes');
select throws_ok($$ select public.move_hold('2026-03-01', 'available', 1) $$, 'P0001', 'that month is closed', 'closed month: no moves');

-- ---------------------------------------------------------------- who may do what
select pg_temp.login('jeff');
select throws_ok($$ select public.move_hold('2026-04-01', 'available', 100) $$, '42501', 'only Levi can do this', 'a parent cannot move the hold');
select is(pg_temp.col('2026-04-01', 'held_savings'), 3333::bigint, 'a parent can see it');
select pg_temp.login('stranger');
select is((select count(*) from public.hold_releases), 0::bigint, 'a stranger sees no releases');
select is((select count(*) from public.budget_status('2026-04-01')), 0::bigint, 'and no budget');
reset role;
select is((select has_function_privilege('anon', 'public.move_hold(date, text, bigint, bigint)', 'execute')), false, 'not callable signed out');

-- ---------------------------------------------------------------- setting and history
update public.family_settings set hold_one_third = false where id;
select pg_temp.login('levi');
select public.set_monthly_budget('2026-07-01', 90000);
select is(pg_temp.col('2026-07-01', 'held_savings'), 0::bigint, 'with the family setting off, a new budget has no hold');
select is(pg_temp.col('2026-04-01', 'held_savings'), 3333::bigint, 'months already set keep theirs');
reset role;
select throws_matching($$ update public.hold_releases set amount_cents = 1 where true $$, 'cannot be edited', 'history cannot be edited');

select * from finish();
rollback;
