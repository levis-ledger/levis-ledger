-- Phase 4 gate: end-to-end reconciliation with no double counting (spec §29 phase 4, §30 "Reconciliation").
-- Rules: docs/FINANCIAL_MODEL.md §14.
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
create temp table ids (k text primary key, v text);
grant all on ids to authenticated;
create function pg_temp.login(who text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub',
           case who when 'levi' then '00000000-0000-0000-0000-00000000000a' when 'jeff' then '00000000-0000-0000-0000-00000000000b'
                    when 'valerie' then '00000000-0000-0000-0000-00000000000c' else '00000000-0000-0000-0000-00000000000d' end,
           'role', 'authenticated')::text, true),
         set_config('role', 'authenticated', true);
$$;
create function pg_temp.put(key text, val text) returns text language sql as $$
  insert into ids values (key, val) on conflict (k) do update set v = excluded.v returning v $$;
create function pg_temp.id(key text) returns uuid language sql as $$ select v::uuid from ids where k = key $$;
create function pg_temp.pid(key text) returns bigint language sql as $$ select v::bigint from ids where k = key $$;
create function pg_temp.cat(n text) returns bigint language sql as $$ select id from public.categories where name ilike n || '%' $$;
create function pg_temp.pm(n text) returns bigint language sql as $$ select id from public.payment_methods where nickname = n $$;
create function pg_temp.fr(n text) returns bigint language sql as $$ select id from public.friends where name = n $$;
create function pg_temp.l(amount bigint, bearer text, cat text, friend text default null) returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('amount_cents', amount, 'bearer', bearer, 'category_id', pg_temp.cat(cat),
                                              'friend_id', pg_temp.fr(friend))) $$;
create function pg_temp.expj(key text, method text, total bigint, lines jsonb, d date, extra jsonb default '{}') returns jsonb
  language sql as $$
  select jsonb_build_object('idempotency_key', gen_random_uuid(), 'txn_date', d, 'merchant', key,
         'payment_method_id', pg_temp.pm(method), 'total_cents', total, 'lines', lines) || extra $$;
create function pg_temp.exp(key text, method text, total bigint, lines jsonb, d date, extra jsonb default '{}') returns uuid
  language sql as $$ select pg_temp.put(key, public.post_expense(pg_temp.expj(key, method, total, lines, d, extra))::text)::uuid $$;
create function pg_temp.fp(key text) returns text language sql as $$
  select fingerprint from public.settlement_summary(pg_temp.pid(key)) $$;
create function pg_temp.pay(key text, method text, amount bigint, income text default null, note text default null) returns bigint
  language sql as $$
  select public.record_settlement_payment(jsonb_strip_nulls(jsonb_build_object('idempotency_key', gen_random_uuid(),
           'period_id', pg_temp.pid(key), 'method', method, 'amount_cents', amount, 'paid_on', '2026-12-01',
           'income_id', pg_temp.id(income), 'note', note))) $$;
create function pg_temp.bal() returns table (lo bigint, po bigint, net bigint, dir text) language sql as $$
  select levi_owes_parents_approved, parents_owe_levi_approved, net_cents, net_direction from public.family_balances() $$;

-- ---------------------------------------------------------------- setup
select pg_temp.login('levi');
select public.add_payment_method('Debit card', public.add_payment_account('levi_debit', 'Levi checking debit', '1234'));
select public.add_payment_method('Physical', public.add_payment_account('parent_credit', 'Parents Visa', '9876'));
select public.add_friend('Sam');

-- ================================================================= spec §18 worked example: $186.42 vs $74.85
-- Levi enters both; neither counts until a parent approves.
select pg_temp.exp('dinner', 'Physical', 18642, jsonb_build_array(pg_temp.l(18642, 'levi', 'Dating')), '2026-11-05');
select pg_temp.exp('gas', 'Debit card', 7485, jsonb_build_array(pg_temp.l(7485, 'parents', 'Gas')), '2026-11-08');
select pg_temp.exp('late', 'Physical', 1000, jsonb_build_array(pg_temp.l(1000, 'levi', 'Misc')), '2026-11-29');

select pg_temp.login('jeff');
select throws_ok($$ select public.open_settlement('2099-01-01') $$, 'P0001', null, 'cut-off cannot be in the future');
select pg_temp.put('p1', public.open_settlement('2026-11-30', 'November')::text);
select throws_ok($$ select public.open_settlement('2026-11-30') $$, 'P0001', null, 'only one settlement open at a time');
select pg_temp.login('levi');
select throws_ok($$ select public.open_settlement('2026-11-30') $$, '42501', null, 'Levi cannot open a settlement');
select throws_ok($$ select public.cancel_settlement(pg_temp.pid('p1'), 'x') $$, '42501', null, 'Levi cannot cancel one');

select results_eq($$ select state, levi_owes_cents, parents_owe_cents, pending_count, pending_levi_owes_cents, pending_parents_owe_cents
                       from public.settlement_summary(pg_temp.pid('p1')) $$,
                  $$ values ('pending_approvals'::text, 0::bigint, 0::bigint, 3, 19642::bigint, 7485::bigint) $$,
                  'provisional (pending) amounts are shown separately and settle nothing');
select throws_ok($$ select public.confirm_settlement(pg_temp.pid('p1'), pg_temp.fp('p1')) $$, 'P0001', null,
                 'cannot confirm while items in the period wait for approval');

select pg_temp.login('jeff');
select is(public.approve_transactions(array[pg_temp.id('dinner'), pg_temp.id('gas')]), 2, 'Jeff approves two');
select lives_ok($$ select public.reject_transaction(pg_temp.id('late'), 'not ours') $$, 'Jeff rejects one');
select results_eq($$ select state, levi_owes_cents, parents_owe_cents, net_cents, net_direction, rejected_count
                       from public.settlement_summary(pg_temp.pid('p1')) $$,
                  $$ values ('ready'::text, 18642::bigint, 7485::bigint, 11157::bigint, 'levi_owes_parents'::text, 1) $$,
                  'gross both ways kept, net $111.57 Levi owes; rejected expense is listed but not settled');

-- An item dated after the cut-off waits for the next settlement.
select pg_temp.exp('december', 'Physical', 2000, jsonb_build_array(pg_temp.l(2000, 'levi', 'Misc')), '2026-12-02');
select is((select count(*)::int from public.settlement_lines(pg_temp.pid('p1')) where transaction_id = pg_temp.id('december')), 0,
          'an item after the cut-off is not in this settlement');

-- ================================================================= employment deduction (spec §7 example shape)
select pg_temp.login('levi');
select pg_temp.put('pay1', public.record_income(jsonb_build_object('idempotency_key', gen_random_uuid(), 'income_date', '2026-11-28',
         'source', 'employment', 'pay_period', 'Nov 2026', 'gross_cents', 60000, 'family_deduction_cents', 10000))::text);
select is((select unapplied_deduction_cents from public.settlement_summary(pg_temp.pid('p1'))), 10000::bigint,
          'a pay deduction not yet applied is flagged');
select is((select state from public.settlement_summary(pg_temp.pid('p1'))), 'needs_attention', '...and the period needs attention');
select throws_ok($$ select public.confirm_settlement(pg_temp.pid('p1'), pg_temp.fp('p1')) $$, 'P0001', null,
                 'cannot confirm while a deduction is unapplied (money withheld but not credited)');
select throws_ok($$ select pg_temp.pay('p1', 'employment_deduction', 9000, 'pay1') $$, 'P0001', null,
                 'the deduction payment must equal the deduction on the pay record');
select throws_ok($$ select pg_temp.pay('p1', 'cash', 20000) $$, 'P0001', null, 'a payment cannot exceed what is owed');
select throws_ok($$ select pg_temp.pay('p1', 'other', 100) $$, '23514', null, '"other" needs a note saying how');
select pg_temp.put('pp1', pg_temp.pay('p1', 'employment_deduction', 10000, 'pay1')::text);
select throws_ok($$ select pg_temp.pay('p1', 'employment_deduction', 10000, 'pay1') $$, 'P0001', null,
                 'the same deduction cannot be applied twice');
select results_eq($$ select paid_cents, remaining_cents, unapplied_deduction_cents, state from public.settlement_summary(pg_temp.pid('p1')) $$,
                  $$ values (10000::bigint, 1157::bigint, 0::bigint, 'ready'::text) $$, 'partial payment by deduction; $11.57 still owed');
select is((select gross_cents from public.income where id = pg_temp.id('pay1')), 60000::bigint, 'income stays $600 (deduction is not an expense)');
select throws_ok($$ select public.void_income(pg_temp.id('pay1'), 'oops') $$, 'P0001', null,
                 'a pay record whose deduction is in a settlement cannot be voided');
select is(public.record_settlement_payment(jsonb_build_object('idempotency_key', '33333333-3333-3333-3333-333333333333',
            'period_id', pg_temp.pid('p1'), 'method', 'cash', 'amount_cents', 157, 'paid_on', '2026-12-01')),
          public.record_settlement_payment(jsonb_build_object('idempotency_key', '33333333-3333-3333-3333-333333333333',
            'period_id', pg_temp.pid('p1'), 'method', 'cash', 'amount_cents', 157, 'paid_on', '2026-12-01')),
          'the same payment sent twice is recorded once');
select is((select paid_cents from public.settlement_summary(pg_temp.pid('p1'))), 10157::bigint, '...only once');
select lives_ok($$ select public.void_settlement_payment((select id from public.settlement_payments where amount_cents = 157), 'changed my mind') $$,
                'a payment can be voided while the settlement is open');

-- ================================================================= dual confirmation and invalidation
select pg_temp.put('fp_old', pg_temp.fp('p1'));
select is(public.confirm_settlement(pg_temp.pid('p1'), pg_temp.fp('p1')), 'pending_parent', 'Levi confirms; waiting for a parent');
select is((select levi_confirmed from public.settlement_summary(pg_temp.pid('p1'))), true, 'Levi''s confirmation shows');

-- A parent adds a forgotten charge inside the period: the confirmation no longer counts.
select pg_temp.login('valerie');
select pg_temp.exp('forgot', 'Physical', 843, jsonb_build_array(pg_temp.l(843, 'levi', 'Misc')), '2026-11-20');
select results_eq($$ select levi_confirmed, levi_owes_cents, state from public.settlement_summary(pg_temp.pid('p1')) $$,
                  $$ values (false, 19485::bigint, 'ready'::text) $$, 'a change clears Levi''s confirmation');
select throws_ok($$ select public.confirm_settlement(pg_temp.pid('p1'), (select v from ids where k = 'fp_old')) $$, 'P0001', null,
                 'confirming what was seen before the change is refused');
select is(public.confirm_settlement(pg_temp.pid('p1'), pg_temp.fp('p1')), 'pending_levi', 'Valerie confirms the new version');
select pg_temp.login('jeff');
select is(public.confirm_settlement(pg_temp.pid('p1'), pg_temp.fp('p1')), 'pending_levi', 'both parents confirming is not enough without Levi');
select is((select status from public.settlement_periods where id = pg_temp.pid('p1')), 'open', '...still open');
select pg_temp.login('stranger');
select throws_ok($$ select public.confirm_settlement(1, 'x') $$, '42501', null, 'an outsider cannot confirm');
select is((select count(*)::int from public.settlement_summary(null)), 0, 'an outsider sees no settlement');

select pg_temp.login('levi');
select is(public.confirm_settlement(pg_temp.pid('p1'), pg_temp.fp('p1')), 'partial', 'Levi confirms: settled, remainder carried');
select results_eq($$ select status, levi_owes_cents, parents_owe_cents, net_cents, paid_cents, carried_cents
                       from public.settlement_periods where id = pg_temp.pid('p1') $$,
                  $$ values ('completed'::text, 19485::bigint, 7485::bigint, 12000::bigint, 10000::bigint, 2000::bigint) $$,
                  'completed period keeps gross, net, paid and carried amounts');
select is((select state from public.settlement_summary(pg_temp.pid('p1'))), 'partial', 'state is partial');
select is((select count(*)::int from public.settlement_items where period_id = pg_temp.pid('p1')), 3, 'three obligations settled');

-- ================================================================= no reuse, no double counting
select results_eq($$ select * from pg_temp.bal() $$, $$ values (4000::bigint, 0::bigint, 4000::bigint, 'levi_owes_parents'::text) $$,
                  'balances now: $20 carried + $20 December charge (settled items gone, nothing counted twice)');
select throws_ok($$ select pg_temp.pay('p1', 'cash', 100) $$, 'P0001', null, 'no payments on a completed settlement');
select throws_ok($$ select public.void_settlement_payment(pg_temp.pid('pp1'), 'x') $$, 'P0001', null, 'completed payments cannot be voided');
select throws_ok($$ select public.void_income(pg_temp.id('pay1'), 'x') $$, 'P0001', null, 'settled pay record cannot be voided');
select throws_ok($$ update public.settlement_periods set carried_cents = 0 $$, '42501', null, 'nobody edits a settlement directly');
reset role;
select throws_ok($$ insert into public.settlement_items (period_id, obligation_key, kind, effect_date, direction, amount_cents)
                    select period_id, obligation_key, kind, effect_date, direction, amount_cents from public.settlement_items limit 1 $$,
                 '23505', null, 'even the administrator cannot settle the same obligation twice');
select throws_ok($$ update public.settlement_periods set carried_cents = 0 $$, 'P0001', null,
                 'even the administrator cannot rewrite a completed settlement');
select throws_ok($$ delete from public.settlement_items $$, 'P0001', null, 'settled items cannot be deleted');
select ok((select count(*) from public.audit_log where table_name = 'settlement_periods') >= 2, 'settlement changes are audited');

-- ================================================================= corrections after settlement
-- Levi can no longer simply void a parent-approved obligation.
select pg_temp.login('levi');
select throws_ok($$ select public.void_transaction(pg_temp.id('gas'), 'oops') $$, 'P0001', null,
                 'Levi cannot void a parent-approved obligation on his own');
-- Levi corrects the settled $186.42 dinner to $150.00: it waits for a parent, and changes nothing until approved.
select pg_temp.exp('dinner_fix', 'Physical', 15000, jsonb_build_array(pg_temp.l(15000, 'levi', 'Dating')), '2026-11-05',
                   jsonb_build_object('replaces_id', pg_temp.id('dinner'), 'reason', 'charged twice for dessert'));
select results_eq($$ select lo, po from pg_temp.bal() $$, $$ values (4000::bigint - 18642, 0::bigint) $$,
                  'the settled dinner is reversed (-$186.42) at once...');
select is((select levi_owes_parents_pending from public.family_balances()), 15000::bigint, '...and the $150 replacement waits for approval');
select pg_temp.login('jeff');
select is(public.approve_transactions(array[pg_temp.id('dinner_fix')]), 1, 'Jeff approves the correction');
select results_eq($$ select * from pg_temp.bal() $$, $$ values (4000::bigint - 18642 + 15000, 0::bigint, 358::bigint, 'levi_owes_parents'::text) $$,
                  'net effect of the correction is exactly the difference (-$36.42)');
select is((select adjusted_later from public.settlement_summary(pg_temp.pid('p1'))), true, 'the completed period shows it was adjusted later');
select is((select carried_cents from public.settlement_periods where id = pg_temp.pid('p1')), 2000::bigint, '...without being rewritten');

-- A refund after settlement, a friend-repay meal on the parent card, and a parent-covered expense.
select pg_temp.exp('refund', 'Physical', -2500, jsonb_build_array(pg_temp.l(-2500, 'levi', 'Misc')), '2026-12-03');
select pg_temp.exp('pizza', 'Physical', 3000, jsonb_build_array(pg_temp.l(1000, 'levi', 'Rest'), pg_temp.l(2000, 'friend_repay', 'Meals', 'Sam')), '2026-12-04');
select pg_temp.login('levi');
select public.record_friend_event(jsonb_build_object('idempotency_key', gen_random_uuid(), 'friend_id', pg_temp.fr('Sam'),
         'event_date', '2026-12-05', 'kind', 'repayment', 'amount_cents', 2000));
select is((select outstanding from public.friend_balances() where name = 'Sam'), 0::bigint, 'Sam repaid Levi in full');
select is((select lo from pg_temp.bal()), (358 - 2500 + 3000)::bigint,
          'friend repayment does not reduce what Levi owes his parents (never netted)');

-- ================================================================= second settlement: carryforward + reversal + new items
select pg_temp.login('valerie');
select pg_temp.put('p2', public.open_settlement('2026-12-05')::text);
select results_eq($$ select kind, amount_cents from public.settlement_lines(pg_temp.pid('p2')) order by kind, amount_cents $$,
                  $$ values ('carryforward'::text, 2000::bigint), ('line', -2500), ('line', 1000), ('line', 2000), ('line', 2000), ('line', 15000),
                            ('reversal', -18642) $$,
                  'next settlement: carried $20, reversal, corrected dinner, December charge, refund, pizza');
select is((select net_cents from public.settlement_summary(pg_temp.pid('p2'))), (2000 - 2500 + 1000 + 2000 + 2000 + 15000 - 18642)::bigint,
          'net is the sum of exactly those items');
select is((select count(*)::int from public.settlement_lines(pg_temp.pid('p2')) where kind = 'line' and transaction_id = pg_temp.id('dinner')),
          0, 'the voided dinner line itself is not included again');
select pg_temp.pay('p2', 'cash', (select net_cents from public.settlement_summary(pg_temp.pid('p2'))), null, null);
select is(public.confirm_settlement(pg_temp.pid('p2'), pg_temp.fp('p2')), 'pending_levi', 'Valerie confirms');
select pg_temp.login('levi');
select is(public.confirm_settlement(pg_temp.pid('p2'), pg_temp.fp('p2')), 'complete', 'Levi confirms: paid in full');
select results_eq($$ select * from pg_temp.bal() $$, $$ values (0::bigint, 0::bigint, 0::bigint, 'even'::text) $$,
                  'everything settled exactly once: balances are zero');
select is((select count(*)::int from public.settlement_carryforwards), 1, 'nothing carried from a fully paid settlement');

-- ================================================================= parents owe Levi: cash, never a deduction
select pg_temp.exp('tires', 'Debit card', 12000, jsonb_build_array(pg_temp.l(12000, 'parents', 'Vehicle')), '2026-12-06');
select pg_temp.put('pay2', public.record_income(jsonb_build_object('idempotency_key', gen_random_uuid(), 'income_date', '2026-12-06',
         'source', 'employment', 'pay_period', 'Dec 2026 a', 'gross_cents', 50000, 'family_deduction_cents', 5000))::text);
select pg_temp.login('jeff');
select public.approve_transactions(array[pg_temp.id('tires')]);
select pg_temp.put('p3', public.open_settlement('2026-12-06')::text);
select results_eq($$ select net_cents, net_direction from public.settlement_summary(pg_temp.pid('p3')) $$,
                  $$ values (12000::bigint, 'parents_owe_levi'::text) $$, 'parents owe Levi $120');
select throws_ok($$ select pg_temp.pay('p3', 'employment_deduction', 5000, 'pay2') $$, 'P0001', null,
                 'a deduction cannot pay what parents owe Levi');
select lives_ok($$ select public.cancel_settlement(pg_temp.pid('p3'), 'will redo after fixing the pay record') $$, 'a parent can cancel an open settlement');
select is((select count(*)::int from public.settlement_items where period_id = pg_temp.pid('p3')), 0, 'a cancelled settlement settles nothing');
select is((select po from pg_temp.bal()), 12000::bigint, '...and balances are unchanged');

-- ================================================================= manual credit card statement check (spec §19)
select results_eq($$ select merchant, total_cents, check_result, (receipt_id is not null) from public.statement_charges('2026-11-01', '2026-12-31')
                       order by txn_date, merchant $$,
                  $$ values ('dinner_fix'::text, 15000::bigint, null::text, false), ('forgot', 843, null, false), ('late', 1000, null, false),
                            ('december', 2000, null, false), ('refund', -2500, null, false), ('pizza', 3000, null, false) $$,
                  'parent-card charges and refunds listed with receipt and check status (Levi-card purchases are not)');
select pg_temp.login('levi');
select throws_ok($$ select public.check_statement_charge(pg_temp.id('december'), 'matched') $$, '42501', null,
                 'only a parent can mark a statement match');
select pg_temp.login('jeff');
select lives_ok($$ select public.check_statement_charge(pg_temp.id('december'), 'matched', '2026-12-03') $$, 'Jeff marks a match');
select throws_ok($$ select public.check_statement_charge(pg_temp.id('pizza'), 'different', '2026-12-05', 3500) $$, 'P0001', null,
                 'a difference needs a note');
select lives_ok($$ select public.check_statement_charge(pg_temp.id('pizza'), 'different', '2026-12-05', 3500, 'tip added on slip') $$,
                'Jeff records a tip difference');
select is((select difference_cents from public.statement_charges('2026-12-01', '2026-12-31') where merchant = 'pizza'), 500::bigint,
          'difference shown ($5 tip)');
select throws_ok($$ select public.check_statement_charge(pg_temp.id('tires'), 'matched') $$, 'P0001', null,
                 'Levi''s own card is not on the parents'' statement');

-- Missing charge: entered from the statement, then Levi's receipt is matched to it without a second expense.
select pg_temp.put('stmt', public.add_statement_charge(pg_temp.expj('Shell', 'Physical', 4210,
         jsonb_build_array(pg_temp.l(4210, 'parents', 'Gas')), '2026-12-04'))::text);
select results_eq($$ select approval::text, check_result from public.statement_charges('2026-12-04', '2026-12-04') where merchant = 'Shell' $$,
                  $$ values ('approved'::text, 'matched'::text) $$, 'statement charge is approved and matched in one step');
select pg_temp.login('levi');
select throws_ok($$ select public.add_statement_charge(pg_temp.expj('x', 'Physical', 100, jsonb_build_array(pg_temp.l(100, 'levi', 'Misc')), '2026-12-04')) $$,
                 '42501', null, 'Levi cannot add statement charges');
reset role;
insert into public.receipts (id, idempotency_key, source, status) values ('44444444-4444-4444-4444-444444444444', gen_random_uuid(), 'camera', 'extracted');
select pg_temp.login('levi');
select lives_ok($$ select public.link_receipt('44444444-4444-4444-4444-444444444444', pg_temp.id('stmt')) $$, 'Levi''s late receipt is attached to it');
select is((select count(*)::int from public.transactions where merchant = 'Shell'), 1, 'no duplicate expense');
select is((select receipt_id from public.statement_charges('2026-12-04', '2026-12-04') where merchant = 'Shell'),
          '44444444-4444-4444-4444-444444444444'::uuid, 'the charge now shows its receipt');

-- A correction after a statement match must be checked again.
select pg_temp.login('jeff');
select pg_temp.exp('december_fix', 'Physical', 2100, jsonb_build_array(pg_temp.l(2100, 'levi', 'Misc')), '2026-12-02',
                   jsonb_build_object('replaces_id', pg_temp.id('december'), 'reason', 'statement shows $21'));
select results_eq($$ select check_result, needs_recheck from public.statement_charges('2026-12-02', '2026-12-02') $$,
                  $$ values (null::text, true) $$, 'a corrected charge needs re-checking against the statement');

-- ================================================================= late entry into a closed month (FINANCIAL_MODEL §14.10)
select pg_temp.login('levi');
select public.set_monthly_budget('2026-10-01', 20000);
select pg_temp.exp('oct', 'Debit card', 5000, jsonb_build_array(pg_temp.l(5000, 'levi', 'Misc')), '2026-10-10');
select public.close_month('2026-10-01', 15000);
reset role;
set local session_replication_role = replica;     -- test only: make the close happen "earlier" than what follows
update public.month_closes set closed_at = closed_at - interval '1 hour' where month = '2026-10-01';
update public.transactions set created_at = created_at - interval '2 hours' where id = pg_temp.id('oct');
set local session_replication_role = origin;
select pg_temp.login('levi');
select public.set_monthly_budget('2026-11-01', 20000);
select pg_temp.put('nov_before', (select available from public.budget_status('2026-11-01', '2026-11-30'))::text);
select pg_temp.exp('oct_late', 'Debit card', 1200, jsonb_build_array(pg_temp.l(1200, 'levi', 'Misc')), '2026-10-20');
select results_eq($$ select spent, available from public.budget_status('2026-10-01', '2026-10-31') $$,
                  $$ values (5000::bigint, 0::bigint) $$, 'a closed month does not change when a late receipt arrives');
select is((select available from public.budget_status('2026-11-01', '2026-11-30')), (select v::bigint - 1200 from ids where k = 'nov_before'),
          '...the late receipt counts in the first open month instead');
select lives_ok($$ select public.void_transaction(pg_temp.id('oct'), 'returned') $$, 'Levi voids a closed-month personal expense');
select is((select spent from public.budget_status('2026-10-01', '2026-10-31')), 5000::bigint, 'the closed month still does not change');
select is((select available from public.budget_status('2026-11-01', '2026-11-30')), (select v::bigint - 1200 + 5000 from ids where k = 'nov_before'),
          '...the void credits the open month');

-- ================================================================= access
select pg_temp.login('stranger');
select is((select count(*)::int from public.settlement_periods), 0, 'an outsider sees no settlements');
select is((select count(*)::int from public.statement_charges('2026-01-01', '2026-12-31')), 0, 'an outsider sees no statement');
select is((select count(*)::int from public.family_obligations), 0, 'an outsider sees no obligations');
select throws_ok($$ select public.open_settlement('2026-12-01') $$, '42501', null, 'an outsider cannot open a settlement');
reset role;
select is((select count(*)::int from pg_tables where schemaname = 'public' and not rowsecurity), 0, 'every table has row-level security');

select * from finish();
rollback;
