-- Phase 2 gate: deterministic accounting tests (spec §29 phase 2, §30). Rules: docs/FINANCIAL_MODEL.md.
-- Settlement / reconciliation tests arrive with Phase 4.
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

-- ================================================================= setup by Levi: accounts, nicknames, friends
select pg_temp.login('levi');
select lives_ok($$
  select public.add_payment_method('Debit card', public.add_payment_account('levi_debit', 'Levi checking debit', '1234'));
  select public.add_payment_method('Cash', public.add_payment_account('levi_cash', 'Levi cash'));
  select public.add_payment_method('Physical', public.add_payment_account('parent_credit', 'Parents Visa'));
  select public.add_payment_method('Digital', (select id from public.payment_accounts where label = 'Parents Visa'));
  select public.add_friend('Sam'); select public.add_friend('Alex'); select public.add_friend('Jordan'); select public.add_friend('Casey');
$$, 'Levi sets up payment methods and friends');
select is((select count(distinct account_id)::int from public.payment_methods where nickname in ('Physical', 'Digital')), 1,
          'Physical and Digital are two nicknames for ONE underlying account');
select throws_ok($$ select public.add_payment_account('levi_debit', 'bad', '1234567812345678') $$, '23514', null,
                 'a full card number cannot be stored');

-- ================================================================= basic expenses: the four family combinations (spec §6)
select pg_temp.exp('b1', 'Debit card', 2000, jsonb_build_array(pg_temp.l(2000, 'levi', 'Gifts')), '2026-03-02');
select pg_temp.exp('b2', 'Debit card', 3000, jsonb_build_array(pg_temp.l(3000, 'parents', 'Gas')), '2026-03-03');
select pg_temp.exp('b3', 'Physical',   1500, jsonb_build_array(pg_temp.l(1500, 'levi', 'Entertainment')), '2026-03-04');
select pg_temp.exp('b4', 'Digital',    4000, jsonb_build_array(pg_temp.l(4000, 'parents', 'Clothing')), '2026-03-05');
select pg_temp.exp('b5', 'Cash',        500, jsonb_build_array(pg_temp.l(500, 'levi', 'Misc')), '2026-03-06');
select pg_temp.exp('b6', 'Physical',  15000, jsonb_build_array(pg_temp.l(10000, 'parents', 'Clothing'), pg_temp.l(5000, 'levi', 'Clothing')), '2026-03-07');

select is(pg_temp.eff('b1', 'personal_expense'), 2000::bigint, 'Levi debit + Levi responsible: personal expense');
select is((select count(*)::int from public.ledger_effects where source_id = pg_temp.id('b1') and effect like '%owe%'), 0, '...and no obligation');
select is((select approval::text from public.transactions where id = pg_temp.id('b1')), 'not_required', '...and no approval needed (personal only)');
select is(pg_temp.eff('b2', 'parents_owe_levi'), 3000::bigint, 'Levi debit + parents responsible: parents owe Levi');
select is((select approval::text from public.transactions where id = pg_temp.id('b2')), 'pending', '...pending parent approval');
select is(pg_temp.eff('b3', 'levi_owes_parents'), 1500::bigint, 'parent credit + Levi responsible: Levi owes parents');
select is(pg_temp.eff('b3', 'personal_expense'), 1500::bigint, '...and it is Levi''s personal expense');
select is(pg_temp.eff('b4', 'parent_covered'), 4000::bigint, 'parent credit + parents responsible: parent-covered');
select is((select count(*)::int from public.ledger_effects where source_id = pg_temp.id('b4') and effect like '%owe%'), 0, '...no reimbursement either way');
select is(pg_temp.eff('b5', 'personal_expense'), 500::bigint, 'cash + Levi: personal expense');
select is(pg_temp.eff('b6', 'levi_owes_parents'), 5000::bigint, 'mixed $150 (parents $100 / Levi $50) on parent card: Levi owes $50');
select is(pg_temp.eff('b6', 'parent_covered'), 10000::bigint, '...parents cover $100');

select is((select levi_owes_parents_approved + parents_owe_levi_approved from public.family_balances()), 0::bigint,
          'nothing counts as owed until a parent approves');
select is((select levi_owes_parents_pending from public.family_balances()), 6500::bigint, 'pending Levi-owes shown separately');
select throws_ok($$ select public.approve_transactions(array[pg_temp.id('b2')]) $$, '42501', null, 'Levi cannot approve as a parent');

select pg_temp.login('jeff');
select is(public.approve_transactions(array[pg_temp.id('b2'), pg_temp.id('b3'), pg_temp.id('b4'), pg_temp.id('b6')]), 4, 'Jeff batch-approves four');
select results_eq($$ select levi_owes_parents_approved, parents_owe_levi_approved, net_cents, net_direction from public.family_balances() $$,
                  $$ values (6500::bigint, 3000::bigint, 3500::bigint, 'levi_owes_parents'::text) $$,
                  'gross both ways kept; net = $65.00 - $30.00 = Levi owes $35.00');
select pg_temp.exp('b7', 'Physical', 2500, jsonb_build_array(pg_temp.l(2500, 'levi', 'Misc')), '2026-03-08');
select is((select approval::text from public.transactions where id = pg_temp.id('b7')), 'approved', 'a parent entering an expense approves it');
select lives_ok($$ select public.void_transaction(pg_temp.id('b7'), 'entered by mistake') $$, 'a parent can void with a reason');

-- worked example spec §18: Levi owes 186.42, parents owe 74.85 -> net 111.57 (on top of the above)
select public.record_family_entry('2026-03-01', 'levi_owes_parents', 'opening', 18642 - 6500, 'opening balance');
select public.record_family_entry('2026-03-01', 'parents_owe_levi', 'opening', 7485 - 3000, 'opening balance');
select results_eq($$ select levi_owes_parents_approved, parents_owe_levi_approved, net_cents from public.family_balances() $$,
                  $$ values (18642::bigint, 7485::bigint, 11157::bigint) $$, 'spec §18: $186.42 vs $74.85 nets to $111.57');

-- rejection and correction
select pg_temp.login('levi');
select pg_temp.exp('b8', 'Physical', 1000, jsonb_build_array(pg_temp.l(1000, 'parents', 'Dating')), '2026-03-09');
select pg_temp.login('valerie');
select lives_ok($$ select public.reject_transaction(pg_temp.id('b8'), 'dating is Levi''s cost') $$, 'Valerie rejects an expense');
select is((select levi_owes_parents_rejected + parents_owe_levi_rejected from public.family_balances()), 0::bigint,
          'rejected parent-covered card charge creates no obligation');
select is((select count(*)::int from public.transactions where id = pg_temp.id('b8') and status = 'active'), 1, 'a rejected expense stays in the ledger');
select pg_temp.login('levi');
select pg_temp.exp('b8fix', 'Physical', 1000, jsonb_build_array(pg_temp.l(1000, 'levi', 'Dating')), '2026-03-09',
                   jsonb_build_object('replaces_id', pg_temp.id('b8'), 'reason', 'my cost'));
select is((select status::text from public.transactions where id = pg_temp.id('b8')), 'void', 'correction voids the original');
select is((select replaces_id from public.transactions where id = pg_temp.id('b8fix')), pg_temp.id('b8'), 'correction links to the original');
select is((select levi_owes_parents_pending from public.family_balances()), 1000::bigint, 'corrected expense awaits approval');

-- material edit after approval goes back to pending
select pg_temp.exp('b3fix', 'Physical', 1600, jsonb_build_array(pg_temp.l(1600, 'levi', 'Entertainment')), '2026-03-04',
                   jsonb_build_object('replaces_id', pg_temp.id('b3'), 'reason', 'tip added'));
select is((select levi_owes_parents_approved from public.family_balances()), (18642 - 1500)::bigint, 'approved amount drops when Levi edits it');
select is((select approval::text from public.transactions where id = pg_temp.id('b3fix')), 'pending', 'edited expense needs re-approval');
select throws_ok($$ select pg_temp.exp('b3again', 'Physical', 1600, '[]', '2026-03-04') $$, 'P0001', null, 'an expense needs lines');
select throws_ok($$ select public.post_expense(jsonb_build_object('idempotency_key', gen_random_uuid(), 'txn_date', '2026-03-04', 'merchant', 'x',
                    'payment_method_id', pg_temp.pm('Debit card'), 'total_cents', 1000, 'replaces_id', pg_temp.id('b3'),
                    'lines', jsonb_build_array(pg_temp.l(1000, 'levi', 'Misc')))) $$, 'P0001', null, 'a void record cannot be corrected twice');

-- idempotency: the same submission twice is one record
select is((select public.post_expense(jsonb_build_object('idempotency_key', '11111111-1111-1111-1111-111111111111', 'txn_date', '2026-03-10',
             'merchant', 'dup', 'payment_method_id', pg_temp.pm('Cash'), 'total_cents', 100, 'lines', jsonb_build_array(pg_temp.l(100, 'levi', 'Misc'))))),
          (select public.post_expense(jsonb_build_object('idempotency_key', '11111111-1111-1111-1111-111111111111', 'txn_date', '2026-03-10',
             'merchant', 'dup', 'payment_method_id', pg_temp.pm('Cash'), 'total_cents', 100, 'lines', jsonb_build_array(pg_temp.l(100, 'levi', 'Misc'))))),
          'resubmitting the same expense returns the same record');
select is((select count(*)::int from public.transactions where merchant = 'dup'), 1, '...and stores it once');

-- ================================================================= restaurants and splitting (spec §16)
select is(public.split_equal(1000, 3), array[334, 333, 333]::bigint[], 'equal split: penny goes to the first share');
select is(public.split_equal(-1000, 3), array[-334, -333, -333]::bigint[], 'equal split of a refund');
select is(public.split_percent(1001, array[5000, 5000]), array[501, 500]::bigint[], 'percentage split rounds to an exact total');
select throws_ok($$ select public.split_percent(1000, array[5000, 4000]) $$, 'P0001', null, 'percentages must total 100%');
select results_eq($$ select final_cents from public.split_receipt('[{"amount_cents":1000},{"amount_cents":1500},{"amount_cents":499,"taxable":false}]',
                    200, 600, 0, 300) order by item_no $$,
                  $$ values (1180::bigint), (1770::bigint), (549::bigint) $$,
                  'tax over taxable items only; tip and discount over all items, proportional, largest remainder');
select is((select sum(final_cents) from public.split_receipt('[{"amount_cents":1000},{"amount_cents":1500},{"amount_cents":499,"taxable":false}]',
             200, 600, 0, 300))::bigint, 3499::bigint, 'split receipt sums exactly to the final total');
select is((select sum(final_cents) from public.split_receipt('[{"amount_cents":333},{"amount_cents":333},{"amount_cents":334}]', 71, 199, 13, 7))::bigint,
          (1000 + 71 + 199 + 13 - 7)::bigint, 'awkward pennies still sum exactly');
select is(public.split_equal(900, 3), array[300, 300, 300]::bigint[], 'shared appetizer split equally');

-- $100 on parent card: Levi's food $25, friends $75, treated (spec §16 worked example)
select pg_temp.exp('r1', 'Physical', 10000, jsonb_build_array(pg_temp.l(2500, 'parents', 'Rest'), pg_temp.l(7500, 'friend_treated', 'Meals')), '2026-03-12');
select is(pg_temp.eff('r1', 'parent_covered'), 2500::bigint, 'treated friends: parents cover Levi''s $25');
select is(pg_temp.eff('r1', 'levi_owes_parents'), 7500::bigint, '...Levi owes parents $75');
select is(pg_temp.eff('r1', 'personal_expense'), 7500::bigint, '...Levi personal expense $75');
select is(pg_temp.eff('r1', 'friend_owes_levi'), 0::bigint, '...friend balance $0');
-- same bill, friends will repay (split between Sam and Alex)
select pg_temp.exp('r2', 'Physical', 10000, jsonb_build_array(pg_temp.l(2500, 'parents', 'Rest'),
       pg_temp.l(3750, 'friend_repay', 'Meals', 'Sam'), pg_temp.l(3750, 'friend_repay', 'Meals', 'Alex')), '2026-03-13');
select is(pg_temp.eff('r2', 'levi_owes_parents'), 7500::bigint, 'friends repay: Levi owes parents $75');
select is(pg_temp.eff('r2', 'friend_owes_levi'), 7500::bigint, '...friends owe Levi $75');
select is(pg_temp.eff('r2', 'personal_expense'), 0::bigint, '...Levi''s own expense is $0');
select throws_ok($$ select pg_temp.exp('bad', 'Physical', 10000, jsonb_build_array(pg_temp.l(2500, 'parents', 'Rest'), pg_temp.l(7499, 'levi', 'Rest')), '2026-03-13') $$,
                 'P0001', null, 'lines that do not add up to the total are refused');
select throws_ok($$ select pg_temp.exp('bad2', 'Physical', 1000, jsonb_build_array(pg_temp.l(1200, 'levi', 'Rest'), pg_temp.l(-200, 'levi', 'Rest')), '2026-03-13') $$,
                 'P0001', null, 'negative lines on a purchase are refused');
select throws_ok($$ select pg_temp.exp('bad3', 'Physical', 1000, jsonb_build_array(pg_temp.l(1000, 'friend_repay', 'Meals')), '2026-03-13') $$,
                 '23514', null, 'a friend-repay line must name the friend');
-- manual tip override on an item split: Levi's food 1200, friend 1800, tax 240, tip 700 entered manually as 300/400
select pg_temp.exp('r3', 'Debit card', 3940, jsonb_build_array(pg_temp.l(1200 + 96 + 300, 'parents', 'Rest'),
       pg_temp.l(1800 + 144 + 400, 'friend_treated', 'Meals')), '2026-03-14');
select is(pg_temp.eff('r3', 'parents_owe_levi'), 1596::bigint, 'Levi paid by debit: parents owe him only his own food with its tax and tip');

-- ================================================================= friend receivables (spec §17)
select pg_temp.exp('f1', 'Debit card', 2000, jsonb_build_array(pg_temp.l(2000, 'friend_repay', 'Meals', 'Jordan')), '2026-03-15');
select is((select approval::text from public.transactions where id = pg_temp.id('f1')), 'not_required', 'Levi-paid friend loan needs no parent approval');
select lives_ok($$ select public.record_friend_event(jsonb_build_object('idempotency_key', '22222222-2222-2222-2222-222222222222',
                    'friend_id', pg_temp.fr('Jordan'), 'event_date', '2026-03-16', 'kind', 'repayment', 'amount_cents', 500)) $$, 'partial repayment');
select lives_ok($$ select public.record_friend_event(jsonb_build_object('idempotency_key', '22222222-2222-2222-2222-222222222222',
                    'friend_id', pg_temp.fr('Jordan'), 'event_date', '2026-03-16', 'kind', 'repayment', 'amount_cents', 500)) $$, 'same repayment resubmitted');
select public.record_friend_event(jsonb_build_object('idempotency_key', gen_random_uuid(), 'friend_id', pg_temp.fr('Jordan'),
       'event_date', '2026-03-17', 'kind', 'repayment', 'amount_cents', 700));
select is(pg_temp.owed('Jordan'), 800::bigint, 'two repayments (duplicate ignored): $20 - $5 - $7 = $8 outstanding');
select throws_ok($$ select public.record_friend_event(jsonb_build_object('idempotency_key', gen_random_uuid(), 'friend_id', pg_temp.fr('Jordan'),
                    'event_date', '2026-03-17', 'kind', 'repayment', 'amount_cents', 900)) $$, 'P0001', null, 'cannot repay more than is owed');
select public.record_friend_event(jsonb_build_object('idempotency_key', gen_random_uuid(), 'friend_id', pg_temp.fr('Jordan'),
       'event_date', '2026-03-18', 'kind', 'forgiveness', 'amount_cents', 800, 'category_id', pg_temp.cat('Gifts')));
select is(pg_temp.owed('Jordan'), 0::bigint, 'forgiven: nothing outstanding');
select is((select sum(amount_cents)::bigint from public.ledger_effects where source = 'friend_event' and effect = 'personal_expense'), 800::bigint,
          'forgiveness becomes Levi''s gift expense');
select throws_ok($$ select public.record_friend_event(jsonb_build_object('idempotency_key', gen_random_uuid(), 'friend_id', pg_temp.fr('Jordan'),
                    'event_date', '2026-03-18', 'kind', 'forgiveness', 'amount_cents', 100)) $$, 'P0001', 'forgiveness needs a category', 'forgiveness needs a category');
-- refund of something a friend was going to repay
select pg_temp.exp('f2', 'Debit card', 3000, jsonb_build_array(pg_temp.l(3000, 'friend_repay', 'Meals', 'Casey')), '2026-03-19');
select pg_temp.exp('f2r', 'Debit card', -1000, jsonb_build_array(pg_temp.l(-1000, 'friend_repay', 'Meals', 'Casey')), '2026-03-20');
select is(pg_temp.owed('Casey'), 2000::bigint, 'refund reduces what the friend owes');
select pg_temp.exp('f3', 'Debit card', 1000, jsonb_build_array(pg_temp.l(1000, 'friend_repay', 'Meals', 'Casey')), '2026-03-21');
select lives_ok($$ select public.void_transaction(pg_temp.id('f3'), 'duplicate entry') $$, 'reversal of a duplicate');
select is(pg_temp.owed('Casey'), 2000::bigint, 'voided purchase no longer owed');
select public.record_friend_event(jsonb_build_object('idempotency_key', '33333333-3333-3333-3333-333333333333', 'friend_id', pg_temp.fr('Casey'),
       'event_date', '2026-03-22', 'kind', 'repayment', 'amount_cents', 2000));
select is(pg_temp.owed('Casey'), 0::bigint, 'full repayment');
select lives_ok($$ select public.void_friend_event((select id from public.friend_events where idempotency_key = '33333333-3333-3333-3333-333333333333'), 'cash never arrived') $$,
                'a repayment can be reversed');
select is(pg_temp.owed('Casey'), 2000::bigint, '...and the balance comes back');
select is(pg_temp.owed('Sam'), 3750::bigint, 'Sam owes his share of the bill (pending parent approval of the card charge)');
select is((select owed_pending from public.friend_balances() where name = 'Sam'), 3750::bigint, '...shown as pending');
select is((select levi_owes_parents_approved from public.family_balances()), (18642 - 1500)::bigint,
          'friend receivables are never netted against family balances');

-- ================================================================= employment and income (spec §7)
select lives_ok($$ select public.record_income(jsonb_build_object('idempotency_key', '44444444-4444-4444-4444-444444444444', 'income_date', '2026-03-31',
                    'source', 'employment', 'pay_period', '2026-03', 'gross_cents', 60000, 'family_deduction_cents', 10000)) $$,
                'record $600 employment with $100 family deduction');
select is((select net_received_cents from public.income where pay_period = '2026-03'), 50000::bigint, 'net received $500');
select results_eq($$ select employment_gross, target_cents from public.savings_progress('2026-03-01', '2026-03-31') $$,
                  $$ values (60000::bigint, 19800::bigint) $$, 'income stays $600; 33% target is $198 (before deductions)');
select is((select public.record_income(jsonb_build_object('idempotency_key', '44444444-4444-4444-4444-444444444444', 'income_date', '2026-03-31',
             'source', 'employment', 'pay_period', '2026-03', 'gross_cents', 60000))),
          (select id from public.income where pay_period = '2026-03'), 'same income resubmitted returns the same record');
select throws_ok($$ select public.record_income(jsonb_build_object('idempotency_key', gen_random_uuid(), 'income_date', '2026-03-31',
                    'source', 'employment', 'pay_period', '2026-03', 'gross_cents', 60000)) $$, 'P0001', null, 'a second paycheck for the same period is refused');
select throws_ok($$ select public.record_income(jsonb_build_object('idempotency_key', gen_random_uuid(), 'income_date', '2026-03-31',
                    'source', 'employment', 'pay_period', '2026-03b', 'gross_cents', 100, 'family_deduction_cents', 200)) $$, '23514', null,
                 'deduction cannot exceed compensation');
select throws_ok($$ select public.record_income(jsonb_build_object('idempotency_key', gen_random_uuid(), 'income_date', '2026-03-31',
                    'source', 'gift', 'gross_cents', 100, 'family_deduction_cents', 50)) $$, '23514', null, 'gifts have no family deduction');
select public.record_income(jsonb_build_object('idempotency_key', '55555555-5555-5555-5555-555555555555', 'income_date', '2026-03-25',
       'source', 'gift', 'description', 'Grandma', 'gross_cents', 10000));
select is((select target_cents from public.savings_progress('2026-03-01', '2026-03-31')), 19800::bigint, 'a gift does not raise the 33% target');
select is((select count(*)::int from public.ledger_effects where effect = 'personal_expense' and effect_date = '2026-03-31'), 0,
          'the family deduction is not recorded as an expense');
select pg_temp.login('jeff');
select lives_ok($$ select public.record_income(jsonb_build_object('idempotency_key', gen_random_uuid(), 'income_date', '2026-04-30',
                    'source', 'employment', 'pay_period', '2026-04', 'gross_cents', 45000)) $$, 'a parent can record employment too');

-- ================================================================= savings and investments (spec §10)
select pg_temp.login('levi');
select public.create_savings_pot('savings', 'Long-term', 500000);
select public.create_savings_pot('investment', 'Roth IRA', null, null, 100000, '2026-03-01');
select public.savings_move(pg_temp.pot('Long-term'), 'contribution', 19800, '2026-03-31');
select results_eq($$ select target_cents, actual_cents, remaining_cents from public.savings_progress('2026-03-01', '2026-03-31') $$,
                  $$ values (19800::bigint, 19800::bigint, 0::bigint) $$, 'target met by actual contribution');
select public.savings_move(pg_temp.pot('Long-term'), 'withdrawal', 5000, '2026-03-31');
select is((select actual_cents from public.savings_progress('2026-03-01', '2026-03-31')), 14800::bigint, 'a withdrawal reduces actual savings');
select public.savings_move(pg_temp.pot('Roth IRA'), 'contribution', 3000, '2026-03-31');
select is((select actual_cents from public.savings_progress('2026-03-01', '2026-03-31')), 14800::bigint,
          'investments do not count toward the target until the family decides they do');
select public.set_finance_options(true, null);
select is((select actual_cents from public.savings_progress('2026-03-01', '2026-03-31')), 17800::bigint, '...and count once switched on');
select is((select balance from public.savings_balances() where name = 'Roth IRA'), 103000::bigint, 'opening balance + contribution; opening is not income');
select is((select actual_cents from public.savings_progress('2026-03-01', '2026-03-01')), 0::bigint, 'an opening balance is not a contribution');
select lives_ok($$ select public.savings_transfer(pg_temp.pot('Long-term'), pg_temp.pot('Roth IRA'), 1000, '2026-03-31') $$, 'transfer between pots');
select is((select actual_cents from public.savings_progress('2026-03-01', '2026-03-31')), 17800::bigint, 'a transfer between counted pots changes nothing');
select throws_ok($$ select public.savings_move(pg_temp.pot('Long-term'), 'withdrawal', 999999, '2026-03-31') $$, 'P0001', null, 'cannot withdraw more than the balance');
-- gift allocation
select lives_ok($$ select public.savings_move(pg_temp.pot('Long-term'), 'contribution', 6000, '2026-03-26', false,
                    (select id from public.income where idempotency_key = '55555555-5555-5555-5555-555555555555')) $$, 'part of a gift goes to savings');
select throws_ok($$ select public.add_budget_adjustment('2026-03-01', 5000, 'gift to spending',
                    (select id from public.income where idempotency_key = '55555555-5555-5555-5555-555555555555')) $$, 'P0001', null,
                 'cannot allocate more of a gift than was received');
-- effective-dated rate change (future-dated so the test is stable)
select lives_ok($$ select public.set_savings_rate('2030-01-01', 2500) $$, 'Levi changes the savings rate from a future date');
select throws_ok($$ select public.set_savings_rate('2020-01-01', 2500) $$, 'P0001', null, 'a rate change cannot be backdated');
select public.record_income(jsonb_build_object('idempotency_key', gen_random_uuid(), 'income_date', '2029-12-31', 'source', 'employment', 'pay_period', '2029-12', 'gross_cents', 10000));
select public.record_income(jsonb_build_object('idempotency_key', gen_random_uuid(), 'income_date', '2030-01-31', 'source', 'employment', 'pay_period', '2030-01', 'gross_cents', 10000));
select is((select target_cents from public.savings_progress('2029-12-01', '2029-12-31')), 3300::bigint, 'income before the change keeps 33%');
select is((select target_cents from public.savings_progress('2030-01-01', '2030-01-31')), 2500::bigint, 'income after the change uses 25%');
select is((select target_cents from public.savings_progress('2026-01-01', '2026-12-31')), (19800 + 14850)::bigint, 'half-up rounding: 33% of $450 = $148.50');
select pg_temp.login('jeff');
select throws_ok($$ select public.set_savings_rate('2031-01-01', 1000) $$, '42501', null, 'a parent cannot change Levi''s savings rate');

-- ================================================================= planned spending funds across months (spec §11 worked example)
select pg_temp.login('levi');
select public.set_monthly_budget('2026-04-01', 50000);
select public.set_monthly_budget('2026-05-01', 50000);
select public.set_monthly_budget('2026-06-01', 50000);
select public.create_fund('Universal trip', 'summer trip', 60000);
select public.fund_contribute(pg_temp.fund('Universal trip'), 20000, '2026-04-05');
select results_eq($$ select spendable, spent, available from public.budget_status('2026-04-01', '2026-04-05') $$,
                  $$ values (30000::bigint, 0::bigint, 30000::bigint) $$, 'month 1: $500 budget, $200 reserved -> $300 unrestricted, no expense');
select public.fund_contribute(pg_temp.fund('Universal trip'), 20000, '2026-05-05');
select is((select balance from public.fund_balances() where name = 'Universal trip'), 40000::bigint, 'month 2: fund holds $400 (carried forward)');
select is((select available from public.budget_status('2026-05-01', '2026-05-05')), 30000::bigint, 'month 2 unrestricted is $300 again');
select pg_temp.exp('u1', 'Debit card', 35000, jsonb_build_array(pg_temp.l(35000, 'levi', 'Entertainment', null, 'Universal trip')), '2026-06-10');
select is((select balance from public.fund_balances() where name = 'Universal trip'), 5000::bigint, 'month 3: spend $350 -> $50 left in the fund');
select is((select available from public.budget_status('2026-06-01', '2026-06-10')), 50000::bigint, 'funded purchase does not reduce the budget a second time');
select is(pg_temp.eff('u1', 'personal_expense'), 35000::bigint, '...but it is a real personal expense');
select throws_ok($$ select pg_temp.exp('u2', 'Debit card', 6000, jsonb_build_array(pg_temp.l(6000, 'levi', 'Entertainment', null, 'Universal trip')), '2026-06-11') $$,
                 'P0001', null, 'spending more than the fund holds is refused');
select pg_temp.exp('u3', 'Debit card', 6000, jsonb_build_array(pg_temp.l(5000, 'levi', 'Entertainment', null, 'Universal trip'),
       pg_temp.l(1000, 'levi', 'Entertainment')), '2026-06-11');
select results_eq($$ select (select balance from public.fund_balances() where name = 'Universal trip'), available from public.budget_status('2026-06-01', '2026-06-11') $$,
                  $$ values (0::bigint, 49000::bigint) $$, 'excess split: $50 from the fund, $10 from unrestricted');
select is((select actual_cents from public.savings_progress('2026-04-01', '2026-05-31')), 0::bigint, 'fund contributions never count toward the savings target');
select public.create_fund('Christmas');
select public.fund_contribute(pg_temp.fund('Christmas'), 10000, '2026-06-01');
select public.fund_release(pg_temp.fund('Christmas'), 4000, '2026-06-20');
select is((select reserved_to_funds from public.budget_status('2026-06-01', '2026-06-20')), 6000::bigint, 'release returns reserve to unrestricted');
select throws_ok($$ select public.close_fund(pg_temp.fund('Christmas')) $$, 'P0001', null, 'a fund with money in it cannot be closed');
select public.fund_transfer(pg_temp.fund('Christmas'), 3000, '2026-06-21', null, pg_temp.pot('Long-term'));
select public.fund_transfer(pg_temp.fund('Christmas'), 3000, '2026-06-21', pg_temp.fund('Universal trip'));
select is((select balance from public.fund_balances() where name = 'Universal trip'), 3000::bigint, 'transfer to another fund');
select lives_ok($$ select public.close_fund(pg_temp.fund('Christmas')) $$, 'empty fund closes');
select is((select reserved_to_funds from public.budget_status('2026-06-01', '2026-06-30')), 6000::bigint, 'transfers do not touch the budget');
select pg_temp.login('jeff');
select throws_ok($$ select public.fund_contribute(pg_temp.fund('Universal trip'), 100, '2026-06-01') $$, '42501', null, 'a parent cannot move Levi''s fund money');

-- ================================================================= budget: monthly, weekly, warnings, partial, negative, month end (spec §9)
select throws_ok($$ select public.set_monthly_budget('2026-07-01', 99999) $$, '42501', null, 'a parent cannot change Levi''s budget');
select pg_temp.login('levi');
select public.set_monthly_budget('2026-07-01', 31000);
select results_eq($$ select days_left, weekly_allowance from public.budget_status('2026-07-01', '2026-07-01') $$,
                  $$ values (31, 7000::bigint) $$, 'first day: 31 days left, $310 x 7 / 31 = $70/week');
select results_eq($$ select days_left, weekly_allowance from public.budget_status('2026-07-01', '2026-07-31') $$,
                  $$ values (1, 31000::bigint) $$, 'last day: today counts; weekly capped at what is left');
select is((select weekly_allowance from public.budget_status('2026-07-01', '2026-07-28')), 31000::bigint, 'final partial week capped at remaining');
select is((select weekly_allowance from public.budget_status('2026-07-01', '2026-06-15')), 7000::bigint, 'future month uses all its days');
select is((select weekly_allowance from public.budget_status('2026-07-01', '2026-08-02')), null::bigint, 'no weekly allowance for a past month');
select pg_temp.exp('w1', 'Debit card', 23250, jsonb_build_array(pg_temp.l(23250, 'levi', 'Misc')), '2026-07-10');
select results_eq($$ select used_percent, warning_level from public.budget_status('2026-07-01', '2026-07-10') $$,
                  $$ values (75, 75) $$, '75% warning');
select results_eq($$ select warning_level_after, exceeds_budget from public.budget_check_purchase('2026-07-11', 5000) $$,
                  $$ values (90, false) $$, 'entering a purchase that reaches 90% warns at 90%');
select results_eq($$ select warning_level_after, exceeds_budget from public.budget_check_purchase('2026-07-11', 8000) $$,
                  $$ values (100, true) $$, 'entering an over-budget purchase is flagged');
-- parent-covered lines and expected reimbursements do not change Levi's budget
select pg_temp.exp('w2', 'Physical', 5000, jsonb_build_array(pg_temp.l(5000, 'parents', 'Gas')), '2026-07-12');
select pg_temp.exp('w3', 'Debit card', 4000, jsonb_build_array(pg_temp.l(4000, 'parents', 'Gas')), '2026-07-12');
select is((select available from public.budget_status('2026-07-01', '2026-07-12')), 7750::bigint,
          'parent-covered spending and money parents owe Levi do not change his available budget');
-- pending items count right away, labelled pending
select pg_temp.exp('w4', 'Physical', 1000, jsonb_build_array(pg_temp.l(1000, 'levi', 'Rest')), '2026-07-13');
select results_eq($$ select spent, spent_pending, available from public.budget_status('2026-07-01', '2026-07-13') $$,
                  $$ values (24250::bigint, 1000::bigint, 6750::bigint) $$, 'pending purchase counts against the budget, shown as pending');
-- money fronted for a friend reduces availability until repaid
select pg_temp.exp('w5', 'Debit card', 2000, jsonb_build_array(pg_temp.l(2000, 'friend_repay', 'Meals', 'Alex')), '2026-07-14');
select is((select available from public.budget_status('2026-07-01', '2026-07-14')), 4750::bigint, 'expected repayment is not available cash');
select public.record_friend_event(jsonb_build_object('idempotency_key', gen_random_uuid(), 'friend_id', pg_temp.fr('Alex'),
       'event_date', '2026-07-15', 'kind', 'repayment', 'amount_cents', 2000));
select is((select available from public.budget_status('2026-07-01', '2026-07-15')), 6750::bigint, 'repayment restores availability when received');
-- month end: Levi chooses; parents cannot
select pg_temp.login('jeff');
select throws_ok($$ select public.close_month('2026-07-01', 0) $$, '42501', null, 'a parent cannot close Levi''s month');
select pg_temp.login('levi');
select throws_ok($$ select public.close_month('2026-07-01', 6000, jsonb_build_array(jsonb_build_object('type', 'savings', 'id', pg_temp.pot('Long-term'), 'amount_cents', 1000))) $$,
                 'P0001', null, 'month-end choices cannot exceed what is left ($67.50)');
select lives_ok($$ select public.close_month('2026-07-01', 4000, jsonb_build_array(
                    jsonb_build_object('type', 'savings', 'id', pg_temp.pot('Long-term'), 'amount_cents', 1750),
                    jsonb_build_object('type', 'fund', 'id', pg_temp.fund('Universal trip'), 'amount_cents', 1000))) $$,
                'Levi closes July: $40 carry forward, $17.50 to savings, $10 to the trip fund');
select results_eq($$ select available, closed from public.budget_status('2026-07-01', '2026-07-31') $$,
                  $$ values (0::bigint, true) $$, 'July fully allocated by Levi');
select throws_ok($$ select public.set_monthly_budget('2026-07-01', 1) $$, 'P0001', null, 'a closed month cannot be re-budgeted');
-- partial onboarding month with carryforward in
select public.set_monthly_budget('2026-08-01', 31000, '2026-08-17');
select results_eq($$ select is_partial, discretionary, carryforward_in, spendable from public.budget_status('2026-08-01', '2026-08-17') $$,
                  $$ values (true, 15000::bigint, 4000::bigint, 19000::bigint) $$, 'partial month: $310 x 15/31 days = $150, plus $40 carried in');
-- negative balance and deficit carry
select public.set_monthly_budget('2026-09-01', 10000);
select pg_temp.exp('n1', 'Debit card', 12500, jsonb_build_array(pg_temp.l(12500, 'levi', 'Misc')), '2026-09-05');
select results_eq($$ select available, deficit, weekly_allowance, warning_level from public.budget_status('2026-09-01', '2026-09-05') $$,
                  $$ values (-2500::bigint, 2500::bigint, 0::bigint, 100) $$, 'overspent: deficit shown separately, weekly allowance is $0, never negative');
select lives_ok($$ select public.close_month('2026-08-01', 0) $$, 'close August, choosing not to carry anything');
select throws_ok($$ select public.close_month('2026-09-01', 0) $$, 'P0001', null, 'a deficit month cannot be closed as zero');
select lives_ok($$ select public.close_month('2026-09-01', -2500) $$, 'deficit carries forward');
select is((select carryforward_in from public.budget_status('2026-10-01', '2026-10-01')), -2500::bigint, 'next month starts $25 short');
select throws_ok($$ select public.close_month('2026-06-01', 0) $$, 'P0001', null, 'cannot close a month after a later one is closed');

-- ================================================================= optional account balances
select public.add_payment_method('Wallet', public.add_payment_account('levi_cash', 'Wallet'));
select public.record_account_entry((select id from public.payment_accounts where label = 'Wallet'), 'opening', 5000, '2026-10-01');
select pg_temp.exp('c1', 'Wallet', 1200, jsonb_build_array(pg_temp.l(1200, 'levi', 'Misc')), '2026-10-02');
select is((select balance from public.account_balances() where label = 'Wallet'), 3800::bigint, 'optional cash balance: opening $50 - $12 spent');
select throws_ok($$ select public.record_account_entry((select id from public.payment_accounts where label = 'Parents Visa'), 'opening', 1, '2026-10-01') $$,
                 'P0001', null, 'parent card balances are not tracked');

-- ================================================================= security and permanence
select throws_ok($$ insert into public.transactions (idempotency_key, txn_date, merchant, payment_method_id, account_id, payer, total_cents, approval)
                    values (gen_random_uuid(), '2026-10-01', 'x', 1, 1, 'levi', 1, 'approved') $$, '42501', null, 'no direct writes to the ledger');
select throws_ok($$ update public.transactions set approval = 'approved' where id = pg_temp.id('b8fix') $$, '42501', null, 'Levi cannot self-approve by editing a row');
select throws_ok($$ select public.set_category_coverage(pg_temp.cat('Dating'), 'parents') $$, '42501', null, 'Levi cannot change coverage rules');
select pg_temp.login('valerie');
select lives_ok($$ select public.set_category_coverage(pg_temp.cat('Dating'), 'levi') $$, 'a parent sets coverage defaults');
select pg_temp.login('stranger');
select is((select count(*)::int from public.transactions), 0, 'an outsider sees no transactions');
select is((select count(*)::int from public.family_balances() where levi_owes_parents_approved > 0), 0, 'an outsider sees no balances');
select is((select count(*)::int from public.budget_status('2026-07-01')), 0, 'an outsider sees no budget');
select throws_ok($$ select pg_temp.exp('s1', 'Cash', 100, jsonb_build_array(pg_temp.l(100, 'levi', 'Misc')), '2026-10-01') $$, '42501', null,
                 'an outsider cannot post an expense');
reset role;
select throws_ok($$ update public.allocation_lines set amount_cents = 1 where transaction_id = pg_temp.id('b1') $$, 'P0001', null,
                 'even the administrator cannot edit a posted line');
select throws_ok($$ delete from public.transactions where id = pg_temp.id('b1') $$, 'P0001', null, 'even the administrator cannot delete history');
select throws_ok($$ update public.transactions set total_cents = 1 where id = pg_temp.id('b1') $$, 'P0001', null, 'amounts are never edited in place');
select ok((select count(*) from public.audit_log where table_name = 'transactions' and action = 'UPDATE' and reason = 'my cost') >= 1,
          'corrections are audited with their reason');
select is((select count(*)::int from pg_tables where schemaname = 'public' and not rowsecurity), 0, 'every table has row-level security');

select * from finish();
rollback;
