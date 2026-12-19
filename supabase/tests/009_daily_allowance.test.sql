-- Phase 7: today's spending amount (D-015). Rules: docs/FINANCIAL_MODEL.md §18.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
update public.family_settings set hold_one_third = false where id;

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-00000000000a', 'levi@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000b', 'jeff@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000d', 'stranger@test.local', 'authenticated', 'authenticated');
insert into public.members (user_id, role, display_name) values
  ('00000000-0000-0000-0000-00000000000a', 'levi', 'Levi'),
  ('00000000-0000-0000-0000-00000000000b', 'parent', 'Jeff');

create temp table ids (k text primary key, v uuid);
grant all on ids to authenticated;
create function pg_temp.login(who text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub',
           case who when 'levi' then '00000000-0000-0000-0000-00000000000a' when 'jeff' then '00000000-0000-0000-0000-00000000000b'
                    else '00000000-0000-0000-0000-00000000000d' end, 'role', 'authenticated')::text, true),
         set_config('role', 'authenticated', true);
$$;
create function pg_temp.cat(n text) returns bigint language sql as $$ select id from public.categories where name ilike n || '%' $$;
create function pg_temp.pm(n text) returns bigint language sql as $$ select id from public.payment_methods where nickname = n $$;
create function pg_temp.fr(n text) returns bigint language sql as $$ select id from public.friends where name = n $$;
create function pg_temp.fund(n text) returns bigint language sql as $$ select id from public.funds where name = n $$;
create function pg_temp.l(amount bigint, bearer text, friend text default null, fund text default null) returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('amount_cents', amount, 'bearer', bearer, 'category_id', pg_temp.cat('Meals'),
                                              'friend_id', pg_temp.fr(friend), 'fund_id', pg_temp.fund(fund)))
$$;
create function pg_temp.exp(key text, method text, total bigint, lines jsonb, d date) returns uuid language plpgsql as $$
declare i uuid;
begin
  i := public.post_expense(jsonb_build_object('idempotency_key', gen_random_uuid(), 'txn_date', d, 'merchant', key,
         'payment_method_id', pg_temp.pm(method), 'total_cents', total, 'lines', lines));
  insert into ids values (key, i);
  return i;
end $$;
create function pg_temp.day(m date, d date) returns table (daily bigint, spent bigint, lft bigint, over bigint) language sql as $$
  select daily_allowance, spent_today, today_left, today_over from public.budget_status(m, d)
$$;

select pg_temp.login('levi');
select public.add_payment_method('Debit card', public.add_payment_account('levi_debit', 'Levi debit'));
select public.add_payment_method('Physical', public.add_payment_account('parent_credit', 'Parents Visa'));
select public.add_friend('Sam');
select public.create_fund('Trip');
select public.set_monthly_budget('2026-07-01', 31000);

-- ---------------------------------------------------------------- the even pace
select results_eq($$ select * from pg_temp.day('2026-07-01', '2026-07-01') $$, $$ values (1000::bigint, 0::bigint, 1000::bigint, 0::bigint) $$,
                  '$310 over 31 days: $10 today, nothing spent');
select pg_temp.exp('lunch', 'Debit card', 400, jsonb_build_array(pg_temp.l(400, 'levi')), '2026-07-01');
select results_eq($$ select * from pg_temp.day('2026-07-01', '2026-07-01') $$, $$ values (1000::bigint, 400::bigint, 600::bigint, 0::bigint) $$,
                  'spending $4 today leaves $6 today; the daily amount itself stays $10');
select is((select weekly_allowance from public.budget_status('2026-07-01', '2026-07-01')), 6909::bigint, 'weekly unchanged: $306 x 7 / 31');
select pg_temp.exp('dinner', 'Debit card', 900, jsonb_build_array(pg_temp.l(900, 'levi')), '2026-07-01');
select results_eq($$ select * from pg_temp.day('2026-07-01', '2026-07-01') $$, $$ values (1000::bigint, 1300::bigint, 0::bigint, 300::bigint) $$,
                  'over today: $0 left, $3 over shown separately, never negative');
select results_eq($$ select * from pg_temp.day('2026-07-01', '2026-07-02') $$, $$ values (990::bigint, 0::bigint, 990::bigint, 0::bigint) $$,
                  'next day recalculated: $297 over 30 days = $9.90');

-- ---------------------------------------------------------------- what counts as spent today
select pg_temp.exp('parents', 'Physical', 2500, jsonb_build_array(pg_temp.l(2500, 'parents')), '2026-07-02');
select is((select spent from pg_temp.day('2026-07-01', '2026-07-02')), 0::bigint, 'parent-covered purchase does not count');
select pg_temp.exp('fronted', 'Debit card', 500, jsonb_build_array(pg_temp.l(500, 'friend_repay', 'Sam')), '2026-07-02');
select is((select spent from pg_temp.day('2026-07-01', '2026-07-02')), 500::bigint, 'money fronted for a friend counts');
select public.record_friend_event(jsonb_build_object('idempotency_key', gen_random_uuid(), 'friend_id', pg_temp.fr('Sam'),
       'event_date', '2026-07-02', 'kind', 'repayment', 'amount_cents', 200));
select is((select spent from pg_temp.day('2026-07-01', '2026-07-02')), 300::bigint, 'a repayment received today gives it back');
select results_eq($$ select * from pg_temp.day('2026-07-01', '2026-07-02') $$, $$ values (990::bigint, 300::bigint, 690::bigint, 0::bigint) $$,
                  'daily amount is unchanged by today''s activity');
select public.void_transaction((select v from ids where k = 'dinner'), 'entered twice');
select is((select spent from pg_temp.day('2026-07-01', '2026-07-01')), 400::bigint, 'a voided purchase no longer counts');
select is((select daily from pg_temp.day('2026-07-01', '2026-07-03')), 1044::bigint, 'and later days rise again: $303 over 29 days');

-- ---------------------------------------------------------------- other months
select results_eq($$ select * from pg_temp.day('2026-07-01', '2026-06-15') $$, $$ values (977::bigint, 0::bigint, 977::bigint, 0::bigint) $$,
                  'a future month shows its full-month pace ($303 already entered for July, over 31 days)');
select results_eq($$ select * from pg_temp.day('2026-07-01', '2026-08-02') $$, $$ values (null::bigint, null::bigint, null::bigint, null::bigint) $$,
                  'a past month has none');

select public.set_monthly_budget('2026-08-01', 1000);
select pg_temp.exp('big', 'Debit card', 2000, jsonb_build_array(pg_temp.l(2000, 'levi')), '2026-08-05');
select results_eq($$ select * from pg_temp.day('2026-08-01', '2026-08-05') $$, $$ values (37::bigint, 2000::bigint, 0::bigint, 1963::bigint) $$,
                  'overspent today: pace from the start of the day, the rest shown as over');
select results_eq($$ select * from pg_temp.day('2026-08-01', '2026-08-06') $$, $$ values (0::bigint, 0::bigint, 0::bigint, 0::bigint) $$,
                  'once the month is over budget, the daily amount is $0 (the deficit shows separately)');

select public.set_monthly_budget('2026-10-01', 31000);
select public.fund_contribute(pg_temp.fund('Trip'), 3100, '2026-10-01');
select is((select daily from pg_temp.day('2026-10-01', '2026-10-01')), 900::bigint, 'money moved into a fund is not spendable: $279 over 31 days');
select pg_temp.exp('trip', 'Debit card', 1000, jsonb_build_array(pg_temp.l(1000, 'levi', null, 'Trip')), '2026-10-01');
select is((select spent from pg_temp.day('2026-10-01', '2026-10-01')), 0::bigint, 'a purchase paid from a fund does not use today''s amount');

reset role;
update public.family_settings set hold_one_third = true where id;
select pg_temp.login('levi');
select public.set_monthly_budget('2026-09-01', 90000);
select is((select daily from pg_temp.day('2026-09-01', '2026-09-01')), 2000::bigint, '1/3rd Monthly Savings is not spendable: $600 over 30 days');

select pg_temp.login('jeff');
select is((select daily from pg_temp.day('2026-09-01', '2026-09-01')), 2000::bigint, 'parents see the same figure');
select pg_temp.login('stranger');
select is((select count(*) from public.budget_status('2026-09-01', '2026-09-01')), 0::bigint, 'a non-member sees nothing');

select * from finish();
rollback;
