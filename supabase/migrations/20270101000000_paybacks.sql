-- Levi's Ledger: cash the parents already paid Levi back, before the settlement (D-016).
-- Rules: docs/FINANCIAL_MODEL.md §19 (read it first). Additive: new columns on family_entries, two new functions.
--
-- A payback is a family entry that lowers "parents owe Levi" by the cash handed over. Because it is an ordinary
-- family obligation (a negative one), balances, settlements, fingerprints, reversals, exports and backups already
-- handle it: it is settled exactly once, together with the purchase it paid for.

alter table public.family_entries
  add column paid_on              date,     -- the day the cash was handed over
  add column payback_key          uuid,     -- one per submission (a submission can pay for several purchases)
  add column pays_transaction_id  uuid   references public.transactions,
  add column pays_entry_id        uuid   references public.family_entries,
  add column pays_carryforward_id bigint references public.settlement_carryforwards;

alter table public.family_entries drop constraint family_entries_kind_check;
alter table public.family_entries add constraint family_entries_kind_check check (kind in ('opening', 'adjustment', 'payback'));
-- A payback always says what it paid for; nothing else can carry these fields.
alter table public.family_entries add constraint family_entries_payback_check check (
  case when kind = 'payback'
       then direction = 'parents_owe_levi' and amount_cents < 0 and approval = 'approved'
            and paid_on is not null and payback_key is not null
            and num_nonnulls(pays_transaction_id, pays_entry_id, pays_carryforward_id) = 1
       else num_nonnulls(paid_on, payback_key, pays_transaction_id, pays_entry_id, pays_carryforward_id) = 0 end);
create index family_entries_payback on public.family_entries (payback_key) where kind = 'payback';

-- What parents still owe Levi, per purchase (or starting amount, or remainder of an earlier settlement): approved and
-- not settled, less cash already paid back. A corrected purchase keeps the paybacks made for the original.
create or replace function public.payback_options()
  returns table (key text, item_date date, description text, owed_cents bigint, paid_cents bigint)
  language sql stable security invoker set search_path = '' as
$$
  with o as (
    select case
             when coalesce(fe.pays_transaction_id, x.transaction_id) is not null
               then 'txn:' || app.current_transaction(coalesce(fe.pays_transaction_id, x.transaction_id))
             when coalesce(fe.pays_carryforward_id, x.carryforward_id) is not null
               then 'carry:' || coalesce(fe.pays_carryforward_id, x.carryforward_id)
             else 'entry:' || coalesce(fe.pays_entry_id, x.family_entry_id) end as key,
           x.amount_cents, coalesce(fe.kind = 'payback', false) as is_payback
      from public.family_obligations x
      left join public.family_entries fe on fe.id = x.family_entry_id
     where x.settled_in is null and x.approval = 'approved' and x.direction = 'parents_owe_levi'),
  s as (
    select o.key, sum(o.amount_cents)::bigint as owed, coalesce(-sum(o.amount_cents) filter (where o.is_payback), 0)::bigint as paid
      from o group by o.key having sum(o.amount_cents) > 0)
  select s.key, coalesce(t.txn_date, fe.entry_date, p.cutoff_date), coalesce(t.merchant, fe.reason, 'Unpaid from ' || p.label), s.owed, s.paid
    from s
    left join public.transactions t on s.key = 'txn:' || t.id
    left join public.family_entries fe on s.key = 'entry:' || fe.id
    left join public.settlement_carryforwards c on s.key = 'carry:' || c.id
    left join public.settlement_periods p on p.id = c.period_id
   where app.is_member()
   order by 2, 1
$$;

-- p: {idempotency_key, paid_on, amount_cents, keys: [key from payback_options, ...], note?}
-- Parents only. The amount fills the chosen purchases oldest first. Returns the amount recorded.
create or replace function public.record_payback(p jsonb) returns bigint
  language plpgsql security definer set search_path = '' as
$$
declare
  v_key uuid := (p ->> 'idempotency_key')::uuid; v_amt bigint := (p ->> 'amount_cents')::bigint;
  v_paid date := nullif(p ->> 'paid_on', '')::date; v_note text := nullif(trim(p ->> 'note'), '');
  v_keys text[]; v_owed bigint; v_n int; v_total bigint; v_left bigint; v_take bigint; r record; s record;
begin
  perform app.require_parent();
  if v_key is null then perform app.fail('idempotency_key is required'); end if;
  -- One payback at a time, and never while the open settlement is being confirmed.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('levis-ledger-payback'));
  perform 1 from public.settlement_periods where status = 'open' for update;
  if exists (select 1 from public.family_entries where payback_key = v_key) then
    return (select -sum(amount_cents) from public.family_entries where payback_key = v_key);
  end if;
  if v_amt is null or v_amt <= 0 then perform app.fail('the amount must be more than zero'); end if;
  if v_paid is null or v_paid > app.today() then perform app.fail('the date you paid him is required and cannot be in the future'); end if;
  if length(v_note) > 200 then perform app.fail('the note is too long'); end if;
  select array_agg(distinct k) into v_keys
    from jsonb_array_elements_text(case when jsonb_typeof(p -> 'keys') = 'array' then p -> 'keys' else '[]' end) k;
  if v_keys is null then perform app.fail('choose what you paid him back for'); end if;

  select count(*), coalesce(sum(o.owed_cents), 0) into v_n, v_owed from public.payback_options() o where o.key = any (v_keys);
  if v_n <> cardinality(v_keys) then
    perform app.fail('something you chose is no longer owed (already paid back, settled, or not approved); look again');
  end if;
  if v_amt > v_owed then
    perform app.fail(format('that is more than you owe him for what you chose ($%s)', to_char(v_owed / 100.0, 'FM999999990.00')));
  end if;
  -- Refunds and corrections can make the total smaller than the sum of single purchases.
  select parents_owe_levi_approved into v_total from public.family_balances();
  if v_amt > v_total then
    perform app.fail(format('after refunds and corrections you owe him $%s in all', to_char(greatest(v_total, 0) / 100.0, 'FM999999990.00')));
  end if;

  perform app.set_reason('paid back in cash');
  v_left := v_amt;
  for r in select * from public.payback_options() o where o.key = any (v_keys) order by o.item_date, o.key loop
    exit when v_left = 0;
    v_take := least(v_left, r.owed_cents);
    -- entry_date is the purchase's own date, so a settlement always covers both or neither; paid_on is when cash moved.
    insert into public.family_entries (entry_date, direction, kind, amount_cents, reason, approval, approved_by, approved_at, created_by,
                                       paid_on, payback_key, pays_transaction_id, pays_entry_id, pays_carryforward_id)
    values (r.item_date, 'parents_owe_levi', 'payback', -v_take,
            left('Paid back in cash ' || to_char(v_paid, 'Mon FMDD, YYYY') || ': ' || left(r.description, 200) || coalesce(' (' || v_note || ')', ''), 500),
            'approved', auth.uid(), now(), auth.uid(), v_paid, v_key,
            case when r.key like 'txn:%' then substr(r.key, 5)::uuid end,
            case when r.key like 'entry:%' then substr(r.key, 7)::uuid end,
            case when r.key like 'carry:%' then substr(r.key, 7)::bigint end);
    v_left := v_left - v_take;
  end loop;

  -- The same cash must not also sit on the open settlement as a payment.
  select * into s from public.settlement_summary(null);
  if s.period_id is not null and not s.payments_ok then
    perform app.fail('the open settlement already has a payment recorded for this; remove that payment first if this is different cash');
  end if;

  perform ops.notify(ops.levi_id(), 'settlement', 'A parent recorded cash paid to you',
                     format('$%s, paid %s. Check it in Reconciliation.', to_char(v_amt / 100.0, 'FM999999990.00'), to_char(v_paid, 'Mon FMDD')),
                     '/?tab=reconcile', 'payback-' || v_key);
  return v_amt;
end
$$;

revoke all on function public.payback_options(), public.record_payback(jsonb) from public, anon;
grant execute on function public.payback_options(), public.record_payback(jsonb) to authenticated;
