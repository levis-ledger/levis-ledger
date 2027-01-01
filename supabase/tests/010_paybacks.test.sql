-- Cash already paid back to Levi before a settlement (D-016). Rules: docs/FINANCIAL_MODEL.md §19.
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

create temp table ids (k text primary key, v text);
grant all on ids to authenticated;
create function pg_temp.login(who text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub',
           case who when 'levi' then '00000000-0000-0000-0000-00000000000a' when 'jeff' then '00000000-0000-0000-0000-00000000000b'
                    else '00000000-0000-0000-0000-00000000000d' end, 'role', 'authenticated')::text, true),
         set_config('role', 'authenticated', true) $$;
create function pg_temp.put(key text, val text) returns text language sql as $$
  insert into ids values (key, val) on conflict (k) do update set v = excluded.v returning v $$;
create function pg_temp.get(key text) returns text language sql as $$ select v from ids where k = key $$;
create function pg_temp.cat(n text) returns bigint language sql as $$ select id from public.categories where name ilike n || '%' $$;
create function pg_temp.pm(n text) returns bigint language sql as $$ select id from public.payment_methods where nickname = n $$;
create function pg_temp.exp(key text, method text, total bigint, bearer text, d date, extra jsonb default '{}') returns text language sql as $$
  select pg_temp.put(key, public.post_expense(jsonb_build_object('idempotency_key', gen_random_uuid(), 'txn_date', d, 'merchant', key,
    'payment_method_id', pg_temp.pm(method), 'total_cents', total,
    'lines', jsonb_build_array(jsonb_build_object('amount_cents', total, 'bearer', bearer, 'category_id', pg_temp.cat('Gas')))) || extra)::text) $$;
create function pg_temp.back(amount bigint, keys text[], paid date default '2026-12-20', ikey uuid default gen_random_uuid()) returns bigint
  language sql as $$ select public.record_payback(jsonb_build_object('idempotency_key', ikey, 'paid_on', paid, 'amount_cents', amount, 'keys', keys)) $$;
create function pg_temp.t(key text) returns text language sql as $$ select 'txn:' || pg_temp.get(key) $$;
create function pg_temp.po() returns bigint language sql as $$ select parents_owe_levi_approved from public.family_balances() $$;
create function pg_temp.confirm(key text) returns text language sql as $$
  select public.confirm_settlement(pg_temp.get(key)::bigint, (select fingerprint from public.settlement_summary(pg_temp.get(key)::bigint))) $$;

select pg_temp.login('levi');
select public.add_payment_method('Debit', public.add_payment_account('levi_debit', 'Levi debit', '1234'));
select public.add_payment_method('Visa', public.add_payment_account('parent_credit', 'Parents Visa', '9876'));
select pg_temp.exp('Shell', 'Debit', 3000, 'parents', '2026-11-10');
select pg_temp.exp('Kroger', 'Debit', 2000, 'parents', '2026-11-12');
select pg_temp.exp('Dinner', 'Visa', 10000, 'levi', '2026-11-15');
select is((select count(*)::int from public.payback_options()), 0, 'nothing can be paid back before approval');

-- ---------------------------------------------------------------- who, and limits
select pg_temp.login('jeff');
select throws_ok($$ select pg_temp.back(3000, array[pg_temp.t('Shell')]) $$, 'P0001', null, 'a pending purchase cannot be paid back');
select public.approve_transactions(array[pg_temp.get('Shell'), pg_temp.get('Kroger'), pg_temp.get('Dinner')]::uuid[]);
select results_eq($$ select key, owed_cents, paid_cents from public.payback_options() $$,
  $$ values (pg_temp.t('Shell'), 3000::bigint, 0::bigint), (pg_temp.t('Kroger'), 2000::bigint, 0::bigint) $$,
  'parents see what they owe, oldest first; what Levi owes is not listed');
select throws_ok($$ select pg_temp.back(3001, array[pg_temp.t('Shell')]) $$, 'P0001', null, 'never more than is owed');
select throws_ok($$ select pg_temp.back(0, array[pg_temp.t('Shell')]) $$, 'P0001', null, 'zero refused');
select throws_ok($$ select pg_temp.back(-5, array[pg_temp.t('Shell')]) $$, 'P0001', null, 'negative refused');
select throws_ok($$ select pg_temp.back(100, array[]::text[]) $$, 'P0001', null, 'must say what it was for');
select throws_ok($$ select pg_temp.back(100, array[pg_temp.t('Dinner')]) $$, 'P0001', null, 'not for something Levi owes');
select throws_ok($$ select pg_temp.back(100, array[pg_temp.t('Shell')], '2099-01-01') $$, 'P0001', null, 'not in the future');
select pg_temp.login('levi');
select throws_ok($$ select pg_temp.back(3000, array[pg_temp.t('Shell')]) $$, '42501', null, 'Levi cannot record one');
select pg_temp.login('stranger');
select throws_ok($$ select pg_temp.back(3000, array[pg_temp.t('Shell')]) $$, '42501', null, 'an outsider cannot record one');
select is((select count(*)::int from public.payback_options()), 0, 'an outsider sees nothing');

-- ---------------------------------------------------------------- partial, then the rest; double tap
select pg_temp.login('jeff');
select is(pg_temp.back(1000, array[pg_temp.t('Shell')], '2026-12-20', '00000000-0000-0000-0000-0000000000f1'), 1000::bigint, '$10 of $30 recorded');
select is(pg_temp.back(1000, array[pg_temp.t('Shell')], '2026-12-20', '00000000-0000-0000-0000-0000000000f1'), 1000::bigint, 'double tap returns the same');
select is(pg_temp.po(), 4000::bigint, '...and counts once');
select is((select levi_owes_parents_approved from public.family_balances()), 10000::bigint, 'what Levi owes is unchanged');
select results_eq($$ select owed_cents, paid_cents from public.payback_options() where key = pg_temp.t('Shell') $$,
  $$ values (2000::bigint, 1000::bigint) $$, 'the rest stays owed');
select pg_temp.back(2500, array[pg_temp.t('Kroger'), pg_temp.t('Shell')]);
select results_eq($$ select key, owed_cents from public.payback_options() $$, $$ values (pg_temp.t('Kroger'), 1500::bigint) $$,
  '$25 for both fills the older one first');
select throws_ok($$ select pg_temp.back(100, array[pg_temp.t('Shell')]) $$, 'P0001', null, 'a paid-back purchase cannot be paid again');
select is((select count(*)::int from public.report_months('2026-12-01', '2026-12-01') where other_income <> 0 or employment_gross <> 0 or personal_spent <> 0), 0,
  'a payback is neither income nor spending');

select pg_temp.login('levi');
select is((select count(*)::int from public.notifications where title = 'A parent recorded cash paid to you'), 2, 'Levi is told once per payback');
select throws_ok($$ select public.void_family_entry((select id from public.family_entries where kind = 'payback' limit 1), 'no') $$, 'P0001', null,
  'Levi cannot remove one');
select throws_ok($$ insert into public.family_entries (entry_date, direction, kind, amount_cents, reason, approval) values
  ('2026-12-01', 'parents_owe_levi', 'payback', -1, 'x', 'approved') $$, '42501', null, 'no direct writes');
select throws_ok($$ select public.record_family_entry('2026-12-01', 'parents_owe_levi', 'payback', -100, 'sneaky') $$, '23514', null,
  'a payback cannot come in through starting amounts');

-- ---------------------------------------------------------------- removing one
select pg_temp.login('jeff');
select public.void_family_entry((select id from public.family_entries where kind = 'payback' and amount_cents = -500), 'wrong item');
select is(pg_temp.po(), 2000::bigint, 'removing puts the amount back');

-- ---------------------------------------------------------------- settlement: cash moved after the cut-off still counts with its purchase
select pg_temp.put('p1', public.open_settlement('2026-11-30', 'November')::text);
select results_eq($$ select levi_owes_cents, parents_owe_cents, net_cents from public.settlement_summary() $$,
  $$ values (10000::bigint, 2000::bigint, 8000::bigint) $$, 'paid Dec 20 for a Nov 10 purchase: both are in the November settlement');
select is(pg_temp.confirm('p1'), 'pending_levi', 'parent confirms');
select pg_temp.back(2000, array[pg_temp.t('Kroger')]);
select results_eq($$ select parents_owe_cents, net_cents, parent_confirmed_by from public.settlement_summary() $$,
  $$ values (0::bigint, 10000::bigint, null::text) $$, 'a new payback changes the net and clears the confirmation');
select public.record_settlement_payment(jsonb_build_object('idempotency_key', gen_random_uuid(), 'period_id', pg_temp.get('p1')::bigint,
  'method', 'cash', 'amount_cents', 10000, 'paid_on', '2026-12-21'));
select pg_temp.confirm('p1');
select pg_temp.login('levi');
select is(pg_temp.confirm('p1'), 'complete', 'settled');
select results_eq($$ select levi_owes_parents_approved, parents_owe_levi_approved from public.family_balances() $$, $$ values (0::bigint, 0::bigint) $$, 'everything is even');
select is((select count(*)::int from public.payback_options()), 0, 'nothing left to pay back');

-- ---------------------------------------------------------------- corrections: the payback follows the purchase
select pg_temp.exp('Shell2', 'Debit', 3500, 'parents', '2026-11-10', jsonb_build_object('replaces_id', pg_temp.get('Shell'), 'reason', 'was 35'));
select pg_temp.login('jeff');
select public.approve_transactions(array[pg_temp.get('Shell2')]::uuid[]);
select is(pg_temp.po(), 500::bigint, 'corrected after settling from $30 to $35: $5 owed');
select results_eq($$ select key, owed_cents from public.payback_options() $$, $$ values (pg_temp.t('Shell2'), 500::bigint) $$, '...and $5 can be paid back');
select pg_temp.back(500, array[pg_temp.t('Shell2')]);

select pg_temp.login('levi');
select pg_temp.exp('BP', 'Debit', 4000, 'parents', '2026-12-05');
select pg_temp.login('jeff');
select public.approve_transactions(array[pg_temp.get('BP')]::uuid[]);
select pg_temp.back(4000, array[pg_temp.t('BP')]);
select pg_temp.exp('BP2', 'Debit', 4200, 'parents', '2026-12-05', jsonb_build_object('replaces_id', pg_temp.get('BP'), 'reason', 'was 42'));
select results_eq($$ select key, owed_cents, paid_cents from public.payback_options() $$, $$ values (pg_temp.t('BP2'), 200::bigint, 4000::bigint) $$,
  'corrected before settling: only the $2 difference is owed');

-- A refund shrinks the total that can be paid back.
select pg_temp.exp('BP refund', 'Debit', -150, 'parents', '2026-12-06');
select throws_ok($$ select pg_temp.back(200, array[pg_temp.t('BP2')]) $$, 'P0001', null, 'never more than is owed in all, after a refund');
select is(pg_temp.back(50, array[pg_temp.t('BP2')]), 50::bigint, 'the true remainder is fine');
select is(pg_temp.po(), 0::bigint, 'even again');

-- The purchase is voided after cash was paid: Levi has the money, so it comes back through the net.
select public.void_transaction(pg_temp.get('BP2')::uuid, 'never happened');
select results_eq($$ select net_cents, net_direction from public.family_balances() $$, $$ values (4200::bigint, 'levi_owes_parents') $$,
  'paid $40.50, refund $1.50: Levi owes $42 back');

-- ---------------------------------------------------------------- starting amounts, carried remainders, and the same cash entered twice
select pg_temp.put('open', public.record_family_entry('2026-12-01', 'parents_owe_levi', 'opening', 10000, 'before the app')::text);
select pg_temp.back(1000, array['entry:' || pg_temp.get('open')]);
select results_eq($$ select owed_cents, paid_cents from public.payback_options() where key = 'entry:' || pg_temp.get('open') $$,
  $$ values (9000::bigint, 1000::bigint) $$, 'a starting amount can be paid back in part');
select pg_temp.put('p2', public.open_settlement('2026-12-31', 'December')::text);
select results_eq($$ select net_cents, net_direction from public.settlement_summary() $$, $$ values (4800::bigint, 'parents_owe_levi') $$, 'December: $48 to Levi');
select pg_temp.put('pay', public.record_settlement_payment(jsonb_build_object('idempotency_key', gen_random_uuid(), 'period_id', pg_temp.get('p2')::bigint,
  'method', 'cash', 'amount_cents', 4000, 'paid_on', '2026-12-31'))::text);
select throws_ok($$ select pg_temp.back(4000, array['entry:' || pg_temp.get('open')]) $$, 'P0001', null, 'the same cash cannot also be a settlement payment');
select pg_temp.confirm('p2');
select pg_temp.login('levi');
select is(pg_temp.confirm('p2'), 'partial', '$8 carried');
select pg_temp.login('jeff');
select results_eq($$ select description, item_date, owed_cents from public.payback_options() $$, $$ values ('Unpaid from December', '2026-12-31'::date, 800::bigint) $$,
  'a carried remainder can be paid back');
select pg_temp.back(800, (select array_agg(key) from public.payback_options()));
select is(pg_temp.po(), 0::bigint, 'carried remainder paid');
select pg_temp.put('p3', public.open_settlement('2026-12-31', 'Again')::text);
select results_eq($$ select parents_owe_cents, net_direction from public.settlement_summary() $$, $$ values (0::bigint, 'even') $$,
  'the next settlement covers the remainder and its payback together');

select * from finish();
rollback;
