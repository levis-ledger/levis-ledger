-- Levi's Ledger, Phase 4: reconciliation.
-- Spec: docs/PRODUCT_REQUIREMENTS.md §7, §17, §18, §19. Rules: docs/FINANCIAL_MODEL.md §14 (read it first).
-- Additive only: new tables, new functions, and replacements of four Phase 2 functions (family_balances,
-- budget_status, void_transaction, void_family_entry, void_income) that keep their signatures.
--
-- Core idea. A family obligation (an approved "Levi owes parents" or "parents owe Levi" amount) is settled exactly once:
-- when a settlement period is completed, every obligation it covered is copied into settlement_items, whose
-- obligation_key is UNIQUE. An obligation can therefore never be settled twice (no double counting), and a completed
-- period is never edited. Anything that changes later (a correction, a void, a refund, an unpaid remainder) becomes a
-- new obligation that the next period settles.

-- ===================================================================== tables
create table public.settlement_periods (
  id              bigint generated always as identity primary key,
  label           text not null check (length(trim(label)) between 1 and 60),
  cutoff_date     date not null,                       -- obligations dated on or before this day are included
  status          text not null default 'open' check (status in ('open', 'completed', 'cancelled')),
  opened_by       uuid,
  opened_at       timestamptz not null default now(),
  -- filled in once, when the period is completed (or cancelled)
  levi_owes_cents    bigint,
  parents_owe_cents  bigint,
  net_cents          bigint,
  net_direction      text check (net_direction in ('levi_owes_parents', 'parents_owe_levi', 'even')),
  paid_cents         bigint,
  carried_cents      bigint,
  completed_at       timestamptz,
  cancel_reason      text,
  check ((status = 'completed') = (completed_at is not null)),
  check ((status = 'cancelled') = (cancel_reason is not null))
);
create unique index settlement_periods_one_open on public.settlement_periods ((true)) where status = 'open';

-- Unpaid remainder of a completed period, owed in the net direction; settled by a later period.
create table public.settlement_carryforwards (
  id           bigint generated always as identity primary key,
  period_id    bigint not null unique references public.settlement_periods,
  direction    text not null check (direction in ('levi_owes_parents', 'parents_owe_levi')),
  amount_cents bigint not null check (amount_cents > 0),
  carry_date   date not null,
  created_at   timestamptz not null default now()
);

-- What each completed period settled. obligation_key is unique: the same obligation can never be settled twice.
create table public.settlement_items (
  id               bigint generated always as identity primary key,
  period_id        bigint not null references public.settlement_periods,
  obligation_key   text not null unique,
  kind             text not null check (kind in ('line', 'entry', 'carryforward', 'reversal')),
  transaction_id   uuid references public.transactions,
  line_id          bigint references public.allocation_lines,
  family_entry_id  uuid references public.family_entries,
  carryforward_id  bigint references public.settlement_carryforwards,
  reversed_item_id bigint references public.settlement_items,
  effect_date      date not null,
  direction        text not null check (direction in ('levi_owes_parents', 'parents_owe_levi')),
  amount_cents     bigint not null check (amount_cents <> 0),
  description      text
);
create index settlement_items_period on public.settlement_items (period_id);

-- Money actually handed over (or withheld from pay) to settle a period. Nothing moves in a bank: this is a record.
create table public.settlement_payments (
  id              bigint generated always as identity primary key,
  idempotency_key uuid not null unique,
  period_id       bigint not null references public.settlement_periods,
  direction       text not null check (direction in ('levi_owes_parents', 'parents_owe_levi')),  -- who paid whom
  method          text not null check (method in ('employment_deduction', 'cash', 'other')),
  amount_cents    bigint not null check (amount_cents > 0),
  paid_on         date not null,
  income_id       uuid references public.income,
  note            text check (length(note) <= 300),
  status          public.record_status not null default 'active',
  void_reason     text,
  voided_by       uuid,
  voided_at       timestamptz,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  check ((method = 'employment_deduction') = (income_id is not null)),
  check (method <> 'employment_deduction' or direction = 'levi_owes_parents'),
  check (method <> 'other' or note is not null),
  check ((status = 'void') = (void_reason is not null))
);
create unique index settlement_payments_income on public.settlement_payments (income_id) where status = 'active';
create index settlement_payments_period on public.settlement_payments (period_id);

-- Each confirmation is tied to a fingerprint of exactly what was confirmed (items + payments). If anything changes,
-- the fingerprint changes and earlier confirmations no longer count (spec §18: changes invalidate confirmations).
create table public.settlement_confirmations (
  id           bigint generated always as identity primary key,
  period_id    bigint not null references public.settlement_periods,
  member_id    uuid not null,
  role         public.member_role not null,
  fingerprint  text not null,
  confirmed_at timestamptz not null default now()
);
create index settlement_confirmations_period on public.settlement_confirmations (period_id);

-- Manual credit card statement check (spec §19). Only a parent records these; the newest row for an expense wins.
create table public.statement_checks (
  id                     bigint generated always as identity primary key,
  transaction_id         uuid not null references public.transactions,
  result                 text not null check (result in ('matched', 'different', 'not_on_statement', 'cleared')),
  statement_date         date,
  statement_amount_cents bigint,
  note                   text check (length(note) <= 300),
  checked_by             uuid,
  checked_at             timestamptz not null default now(),
  check (result <> 'different' or (statement_amount_cents is not null and note is not null)),
  check (result <> 'matched' or statement_amount_cents is not null)
);
create index statement_checks_txn on public.statement_checks (transaction_id, id desc);

select app.protect('public.settlement_periods', array['status','levi_owes_cents','parents_owe_cents','net_cents','net_direction',
                                                       'paid_cents','carried_cents','completed_at','cancel_reason']);
-- Only an open period changes, and only once: a completed or cancelled period is permanent, even for the administrator.
create or replace function app.settlement_period_final() returns trigger
  language plpgsql set search_path = '' as
$$
begin
  if old.status <> 'open' then
    raise exception 'a % settlement cannot be changed (record an adjustment in the next settlement)', old.status;
  end if;
  return new;
end
$$;
create trigger settlement_periods_final before update on public.settlement_periods
  for each row execute function app.settlement_period_final();
select app.protect('public.settlement_carryforwards', array[]::text[]);
select app.protect('public.settlement_items', array[]::text[]);
select app.protect('public.settlement_payments', array['status','void_reason','voided_by','voided_at']);
select app.protect('public.settlement_confirmations', array[]::text[]);
select app.protect('public.statement_checks', array[]::text[]);

do $$
declare t text;
begin
  foreach t in array array['settlement_periods', 'settlement_carryforwards', 'settlement_items', 'settlement_payments',
                           'settlement_confirmations', 'statement_checks'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy %I on public.%I for select to authenticated using (app.is_member())', t || '_read', t);
  end loop;
end $$;

-- ===================================================================== every family obligation, settled or not
-- kind line:         one allocation line of an active purchase or refund (spec §6 table)
-- kind entry:        an opening balance or manual adjustment (family_entries)
-- kind carryforward: unpaid remainder of a completed period
-- kind reversal:     an obligation that was settled and has since been voided or corrected; the reversal undoes it
--                    in the next period (a corrected expense's replacement appears as a new line, so the next
--                    period settles exactly the difference)
create view public.family_obligations with (security_invoker = true) as
with src as (
  select 'line:' || le.line_id as obligation_key, 'line'::text as kind, le.source_id as transaction_id, le.line_id,
         null::uuid as family_entry_id, null::bigint as carryforward_id, null::bigint as reversed_item_id,
         le.effect_date, le.effect as direction, le.amount_cents, le.approval, t.merchant as description
    from public.ledger_effects le join public.transactions t on t.id = le.source_id
   where le.source = 'transaction' and le.effect in ('levi_owes_parents', 'parents_owe_levi')
  union all
  select 'entry:' || le.source_id, 'entry', null, null, le.source_id, null, null,
         le.effect_date, le.effect, le.amount_cents, le.approval, fe.reason
    from public.ledger_effects le join public.family_entries fe on fe.id = le.source_id
   where le.source = 'family_entry'
  union all
  select 'carry:' || c.id, 'carryforward', null, null, null, c.id, null,
         c.carry_date, c.direction, c.amount_cents, 'approved'::public.approval_status, 'Unpaid from ' || p.label
    from public.settlement_carryforwards c join public.settlement_periods p on p.id = c.period_id
  union all
  select 'rev:' || i.id, 'reversal', i.transaction_id, i.line_id, i.family_entry_id, null, i.id,
         coalesce((coalesce(t.voided_at, fe.voided_at) at time zone 'America/New_York')::date, i.effect_date),
         i.direction, -i.amount_cents, 'approved'::public.approval_status,
         'Change to settled: ' || coalesce(i.description, '')
    from public.settlement_items i
    left join public.transactions t on t.id = i.transaction_id
    left join public.family_entries fe on fe.id = i.family_entry_id
   where (i.kind = 'line' and t.status = 'void') or (i.kind = 'entry' and fe.status = 'void'))
select src.*, si.period_id as settled_in
  from src left join public.settlement_items si on si.obligation_key = src.obligation_key;
grant select on public.family_obligations to authenticated;

-- ===================================================================== helpers
-- What an open period covers right now: approved, unsettled obligations dated on or before its cutoff, plus every
-- unsettled carryforward and reversal (those are corrections to earlier periods). A completed period: its snapshot.
create or replace function app.period_items(p_period bigint)
  returns table (obligation_key text, kind text, transaction_id uuid, line_id bigint, family_entry_id uuid,
                 carryforward_id bigint, reversed_item_id bigint, effect_date date, direction text, amount_cents bigint,
                 description text)
  language plpgsql stable security definer set search_path = '' as
$$
declare p record;
begin
  select * into p from public.settlement_periods where id = p_period;
  if p.status = 'completed' then
    return query select i.obligation_key, i.kind, i.transaction_id, i.line_id, i.family_entry_id, i.carryforward_id,
                        i.reversed_item_id, i.effect_date, i.direction, i.amount_cents, i.description
                   from public.settlement_items i where i.period_id = p_period order by i.effect_date, i.obligation_key;
  elsif p.status = 'open' then
    return query select o.obligation_key, o.kind, o.transaction_id, o.line_id, o.family_entry_id, o.carryforward_id,
                        o.reversed_item_id, o.effect_date, o.direction, o.amount_cents, o.description
                   from public.family_obligations o
                  where o.settled_in is null and o.approval = 'approved'
                    and (o.kind in ('carryforward', 'reversal') or o.effect_date <= p.cutoff_date)
                  order by o.effect_date, o.obligation_key;
  end if;
end
$$;

-- Fingerprint of what would be settled: items and active payments. Any change produces a different value.
create or replace function app.period_fingerprint(p_period bigint) returns text
  language sql stable security definer set search_path = '' as
$$
  select md5(coalesce((select string_agg(obligation_key || '=' || direction || ':' || amount_cents, ',' order by obligation_key)
                         from app.period_items(p_period)), '')
             || '|' ||
             coalesce((select string_agg(id || '=' || direction || ':' || amount_cents, ',' order by id)
                         from public.settlement_payments where period_id = p_period and status = 'active'), ''))
$$;

-- Employment deductions (money withheld from Levi's pay for the family) not yet applied to any settlement.
create or replace function app.unapplied_deductions(p_through date)
  returns table (income_id uuid, income_date date, pay_period text, deduction_cents bigint)
  language sql stable security definer set search_path = '' as
$$
  select i.id, i.income_date, i.pay_period, i.family_deduction_cents
    from public.income i
   where i.source = 'employment' and i.status = 'active' and i.family_deduction_cents > 0
     and i.income_date <= p_through
     and not exists (select 1 from public.settlement_payments sp where sp.income_id = i.id and sp.status = 'active')
$$;

-- ===================================================================== read side
create or replace function public.settlement_summary(p_period bigint default null)
  returns table (period_id bigint, label text, cutoff_date date, status text, state text,
                 levi_owes_cents bigint, parents_owe_cents bigint, net_cents bigint, net_direction text,
                 paid_cents bigint, remaining_cents bigint, payments_ok boolean,
                 pending_count int, pending_levi_owes_cents bigint, pending_parents_owe_cents bigint,
                 rejected_count int, unprocessed_receipts int, unapplied_deduction_cents bigint,
                 levi_confirmed boolean, parent_confirmed_by text, fingerprint text, carried_cents bigint,
                 adjusted_later boolean, opened_at timestamptz, completed_at timestamptz)
  language plpgsql stable security definer set search_path = '' as
$$
declare
  p record; v_lo bigint; v_po bigint; v_net bigint; v_dir text; v_paid bigint; v_bad boolean; v_fp text;
  v_pend int := 0; v_plo bigint := 0; v_ppo bigint := 0; v_rej int := 0; v_rec int := 0; v_ded bigint := 0;
  v_levi boolean := false; v_par text; v_state text; v_adj boolean := false;
begin
  if not app.is_member() then return; end if;
  select * into p from public.settlement_periods sp
   where sp.id = coalesce(p_period, (select max(x.id) from public.settlement_periods x where x.status = 'open'));
  if p.id is null then return; end if;

  select coalesce(sum(i.amount_cents) filter (where i.direction = 'levi_owes_parents'), 0),
         coalesce(sum(i.amount_cents) filter (where i.direction = 'parents_owe_levi'), 0)
    into v_lo, v_po from app.period_items(p.id) i;
  v_net := abs(v_lo - v_po);
  v_dir := case when v_lo > v_po then 'levi_owes_parents' when v_po > v_lo then 'parents_owe_levi' else 'even' end;
  select coalesce(sum(sp.amount_cents), 0), coalesce(bool_or(sp.direction <> v_dir), false)
    into v_paid, v_bad
    from public.settlement_payments sp where sp.period_id = p.id and sp.status = 'active';
  v_bad := v_bad or v_paid > v_net;
  v_fp := app.period_fingerprint(p.id);

  if p.status = 'open' then
    select count(*), coalesce(sum(o.amount_cents) filter (where o.direction = 'levi_owes_parents'), 0),
           coalesce(sum(o.amount_cents) filter (where o.direction = 'parents_owe_levi'), 0)
      into v_pend, v_plo, v_ppo
      from public.family_obligations o
     where o.settled_in is null and o.approval = 'pending' and o.effect_date <= p.cutoff_date;
    select count(distinct o.obligation_key) into v_rej from public.family_obligations o
     where o.settled_in is null and o.approval = 'rejected' and o.effect_date <= p.cutoff_date;
    select count(*) into v_rec from public.receipts r where r.status not in ('posted', 'dismissed');
    select coalesce(sum(d.deduction_cents), 0) into v_ded from app.unapplied_deductions(p.cutoff_date) d;
    select bool_or(c.role = 'levi') , string_agg(distinct m.display_name, ', ') filter (where c.role = 'parent')
      into v_levi, v_par
      from public.settlement_confirmations c left join public.members m on m.user_id = c.member_id
     where c.period_id = p.id and c.fingerprint = v_fp;
    v_levi := coalesce(v_levi, false);
    v_state := case when v_pend > 0 then 'pending_approvals'
                    when v_bad or v_ded > 0 then 'needs_attention'
                    when v_levi and v_par is null then 'pending_parent'
                    when v_par is not null and not v_levi then 'pending_levi'
                    else 'ready' end;
  else
    v_lo := coalesce(p.levi_owes_cents, v_lo); v_po := coalesce(p.parents_owe_cents, v_po);
    v_net := coalesce(p.net_cents, v_net); v_dir := coalesce(p.net_direction, v_dir); v_paid := coalesce(p.paid_cents, v_paid);
    v_bad := false; v_levi := p.status = 'completed';
    select string_agg(distinct m.display_name, ', ') into v_par
      from public.settlement_confirmations c left join public.members m on m.user_id = c.member_id
     where c.period_id = p.id and c.role = 'parent' and c.fingerprint = v_fp;
    v_state := case when p.status = 'cancelled' then 'cancelled' when coalesce(p.carried_cents, 0) > 0 then 'partial' else 'complete' end;
    v_adj := exists (select 1 from public.family_obligations o where o.kind = 'reversal'
                       and o.reversed_item_id in (select i.id from public.settlement_items i where i.period_id = p.id));
  end if;

  return query select p.id, p.label, p.cutoff_date, p.status, v_state, v_lo, v_po, v_net, v_dir, v_paid,
                      greatest(0, v_net - v_paid), not v_bad, v_pend, v_plo, v_ppo, v_rej, v_rec, v_ded,
                      v_levi, v_par, v_fp, p.carried_cents, v_adj, p.opened_at, p.completed_at;
end
$$;

create or replace function public.settlement_lines(p_period bigint)
  returns table (obligation_key text, kind text, transaction_id uuid, family_entry_id uuid, effect_date date,
                 direction text, amount_cents bigint, description text, has_receipt boolean)
  language sql stable security definer set search_path = '' as
$$
  select i.obligation_key, i.kind, i.transaction_id, i.family_entry_id, i.effect_date, i.direction, i.amount_cents,
         i.description,
         case when i.transaction_id is null then null
              else exists (select 1 from public.receipts r where r.transaction_id is not null
                             and app.current_transaction(r.transaction_id) = app.current_transaction(i.transaction_id)) end
    from app.period_items(p_period) i
   where app.is_member()
$$;

-- Family balances, now net of settlements (replaces the Phase 2 version; same columns).
-- Approved = unsettled approved obligations, including carried remainders and corrections to settled items.
create or replace function public.family_balances()
  returns table (levi_owes_parents_approved bigint, parents_owe_levi_approved bigint,
                 levi_owes_parents_pending bigint, parents_owe_levi_pending bigint,
                 levi_owes_parents_rejected bigint, parents_owe_levi_rejected bigint,
                 net_cents bigint, net_direction text)
  language sql stable security invoker set search_path = '' as
$$
  with s as (
    select coalesce(sum(amount_cents) filter (where direction = 'levi_owes_parents' and approval = 'approved'), 0) lo_a,
           coalesce(sum(amount_cents) filter (where direction = 'parents_owe_levi' and approval = 'approved'), 0) po_a,
           coalesce(sum(amount_cents) filter (where direction = 'levi_owes_parents' and approval = 'pending'), 0) lo_p,
           coalesce(sum(amount_cents) filter (where direction = 'parents_owe_levi' and approval = 'pending'), 0) po_p,
           coalesce(sum(amount_cents) filter (where direction = 'levi_owes_parents' and approval = 'rejected'), 0) lo_r,
           coalesce(sum(amount_cents) filter (where direction = 'parents_owe_levi' and approval = 'rejected'), 0) po_r
      from public.family_obligations
     where settled_in is null)
  select lo_a, po_a, lo_p, po_p, lo_r, po_r, abs(lo_a - po_a),
         case when lo_a > po_a then 'levi_owes_parents' when po_a > lo_a then 'parents_owe_levi' else 'even' end
    from s
   where app.is_member()
$$;

-- ===================================================================== write side
create or replace function public.open_settlement(p_cutoff date, p_label text default null) returns bigint
  language plpgsql security definer set search_path = '' as
$$
declare i bigint;
begin
  perform app.require_parent();
  if p_cutoff is null or p_cutoff > app.today() then perform app.fail('the cut-off date must be today or earlier'); end if;
  if exists (select 1 from public.settlement_periods where status = 'open') then
    perform app.fail('a settlement is already open; finish or cancel it first');
  end if;
  if exists (select 1 from public.settlement_periods where status = 'completed' and cutoff_date > p_cutoff) then
    perform app.fail('a later settlement is already completed; choose a later cut-off date');
  end if;
  insert into public.settlement_periods (label, cutoff_date, opened_by)
  values (coalesce(nullif(trim(p_label), ''), 'Settlement through ' || to_char(p_cutoff, 'Mon FMDD, YYYY')), p_cutoff, auth.uid())
  returning id into i;
  return i;
end
$$;

create or replace function public.cancel_settlement(p_period bigint, p_reason text) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_parent();
  if nullif(trim(p_reason), '') is null then perform app.fail('a reason is required'); end if;
  if exists (select 1 from public.settlement_payments where period_id = p_period and status = 'active') then
    perform app.fail('void the payments recorded on this settlement first');
  end if;
  perform app.set_reason(p_reason);
  update public.settlement_periods set status = 'cancelled', cancel_reason = p_reason where id = p_period and status = 'open';
  if not found then perform app.fail('settlement not found or not open'); end if;
end
$$;

-- p: {idempotency_key, period_id, method: employment_deduction|cash|other, amount_cents, paid_on, income_id?, note?}
-- Direction always follows the current net (who owes whom). A payment can't exceed what is still owed.
create or replace function public.record_settlement_payment(p jsonb) returns bigint
  language plpgsql security definer set search_path = '' as
$$
declare
  v_id bigint; v_key uuid := (p ->> 'idempotency_key')::uuid; v_period bigint := (p ->> 'period_id')::bigint;
  v_method text := p ->> 'method'; v_amt bigint := (p ->> 'amount_cents')::bigint; v_inc uuid := (p ->> 'income_id')::uuid;
  s record; inc record;
begin
  perform app.require_member();
  if v_key is null then perform app.fail('idempotency_key is required'); end if;
  select id into v_id from public.settlement_payments where idempotency_key = v_key;
  if v_id is not null then return v_id; end if;
  perform 1 from public.settlement_periods where id = v_period and status = 'open' for update;
  if not found then perform app.fail('settlement not found or not open'); end if;
  if v_amt is null or v_amt <= 0 then perform app.fail('the amount must be more than zero'); end if;
  if nullif(p ->> 'paid_on', '') is null or (p ->> 'paid_on')::date > app.today() then
    perform app.fail('the payment date is required and cannot be in the future');
  end if;
  select * into s from public.settlement_summary(v_period);
  if s.net_direction = 'even' then perform app.fail('nothing is owed either way in this settlement'); end if;
  if v_amt > s.remaining_cents then
    perform app.fail(format('that is more than is still owed (%s cents)', s.remaining_cents));
  end if;
  if v_method = 'employment_deduction' then
    if s.net_direction <> 'levi_owes_parents' then
      perform app.fail('parents owe Levi this time; pay him in cash or another way, not by deduction');
    end if;
    select * into inc from public.income where id = v_inc and status = 'active';
    if inc.id is null or inc.source <> 'employment' then perform app.fail('choose an employment income record'); end if;
    if inc.family_deduction_cents <> v_amt then
      perform app.fail(format('the deduction recorded on that pay is %s cents; the payment must match it', inc.family_deduction_cents));
    end if;
    if exists (select 1 from public.settlement_payments where income_id = v_inc and status = 'active') then
      perform app.fail('that deduction is already applied to a settlement');
    end if;
  elsif v_inc is not null then
    perform app.fail('only an employment deduction links to a pay record');
  end if;
  insert into public.settlement_payments (idempotency_key, period_id, direction, method, amount_cents, paid_on, income_id, note, created_by)
  values (v_key, v_period, s.net_direction, v_method, v_amt, (p ->> 'paid_on')::date, v_inc, nullif(trim(p ->> 'note'), ''), auth.uid())
  returning id into v_id;
  return v_id;
end
$$;

create or replace function public.void_settlement_payment(p_id bigint, p_reason text) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_member();
  if nullif(trim(p_reason), '') is null then perform app.fail('a reason is required'); end if;
  if not exists (select 1 from public.settlement_payments sp join public.settlement_periods p on p.id = sp.period_id
                  where sp.id = p_id and sp.status = 'active' and p.status = 'open') then
    perform app.fail('payment not found, already void, or its settlement is finished');
  end if;
  perform app.set_reason(p_reason);
  update public.settlement_payments set status = 'void', void_reason = p_reason, voided_by = auth.uid(), voided_at = now()
   where id = p_id;
end
$$;

-- Levi and one parent each confirm what they see (p_fingerprint comes from settlement_summary). When both have
-- confirmed the same fingerprint, the period completes in the same step: items are locked, any unpaid remainder is
-- carried to the next settlement. Returns the new state.
create or replace function public.confirm_settlement(p_period bigint, p_fingerprint text) returns text
  language plpgsql security definer set search_path = '' as
$$
declare
  v_role public.member_role; s record; v_carry bigint; v_cf bigint;
begin
  perform app.require_member();
  v_role := case when app.is_levi() then 'levi' else 'parent' end;
  perform 1 from public.settlement_periods where id = p_period and status = 'open' for update;
  if not found then perform app.fail('settlement not found or not open'); end if;
  select * into s from public.settlement_summary(p_period);
  if s.fingerprint is distinct from p_fingerprint then
    perform app.fail('something changed since you looked; review the settlement again');
  end if;
  if s.pending_count > 0 then perform app.fail(format('%s item(s) in this period still need a parent''s approval', s.pending_count)); end if;
  if s.unapplied_deduction_cents > 0 then
    perform app.fail('a pay deduction is not applied to a settlement yet; add it as a payment or correct the pay record');
  end if;
  if not s.payments_ok then perform app.fail('the payments no longer match what is owed; void and re-record them'); end if;

  perform app.set_reason('settlement confirmed');
  insert into public.settlement_confirmations (period_id, member_id, role, fingerprint)
  values (p_period, auth.uid(), v_role, p_fingerprint);

  if not exists (select 1 from public.settlement_confirmations where period_id = p_period and fingerprint = p_fingerprint and role = 'levi')
     or not exists (select 1 from public.settlement_confirmations where period_id = p_period and fingerprint = p_fingerprint and role = 'parent') then
    return case when v_role = 'levi' then 'pending_parent' else 'pending_levi' end;
  end if;

  -- Both confirmed the same thing: complete the period.
  v_carry := s.net_cents - s.paid_cents;
  insert into public.settlement_items (period_id, obligation_key, kind, transaction_id, line_id, family_entry_id,
                                       carryforward_id, reversed_item_id, effect_date, direction, amount_cents, description)
  select p_period, i.obligation_key, i.kind, i.transaction_id, i.line_id, i.family_entry_id, i.carryforward_id,
         i.reversed_item_id, i.effect_date, i.direction, i.amount_cents, i.description
    from app.period_items(p_period) i;
  update public.settlement_periods
     set status = 'completed', completed_at = now(), levi_owes_cents = s.levi_owes_cents, parents_owe_cents = s.parents_owe_cents,
         net_cents = s.net_cents, net_direction = s.net_direction, paid_cents = s.paid_cents, carried_cents = v_carry
   where id = p_period;
  if v_carry > 0 then
    insert into public.settlement_carryforwards (period_id, direction, amount_cents, carry_date)
    values (p_period, s.net_direction, v_carry, app.today()) returning id into v_cf;
  end if;
  return case when v_carry > 0 then 'partial' else 'complete' end;
end
$$;

-- ===================================================================== credit card statement check (spec §19)
-- Parent-card purchases and refunds in a date range, with receipt, approval and statement-check status.
create or replace function public.statement_charges(p_from date, p_to date, p_account bigint default null)
  returns table (transaction_id uuid, txn_date date, merchant text, total_cents bigint, account_id bigint, account_label text,
                 method_nickname text, approval public.approval_status, receipt_id uuid, check_result text,
                 statement_date date, statement_amount_cents bigint, difference_cents bigint, check_note text,
                 checked_at timestamptz, needs_recheck boolean)
  language sql stable security definer set search_path = '' as
$$
  with recursive tx as (
    select t.* from public.transactions t join public.payment_accounts a on a.id = t.account_id
     where t.status = 'active' and a.kind = 'parent_credit' and t.txn_date between p_from and p_to
       and (p_account is null or t.account_id = p_account)),
  chain(root, id) as (                                    -- each expense and the versions it replaced
    select tx.id, tx.id from tx
    union all
    select c.root, t.replaces_id from chain c join public.transactions t on t.id = c.id where t.replaces_id is not null)
  select tx.id, tx.txn_date, tx.merchant, tx.total_cents, tx.account_id, a.label, m.nickname, tx.approval,
         (select r.id from public.receipts r where r.transaction_id is not null
             and app.current_transaction(r.transaction_id) = tx.id limit 1),
         ck.result, ck.statement_date, ck.statement_amount_cents,
         case when ck.statement_amount_cents is not null then ck.statement_amount_cents - tx.total_cents end,
         ck.note, ck.checked_at,
         ck.id is null and exists (select 1 from chain c join public.statement_checks s on s.transaction_id = c.id
                                    where c.root = tx.id and c.id <> tx.id and s.result <> 'cleared')
    from tx
    join public.payment_accounts a on a.id = tx.account_id
    join public.payment_methods m on m.id = tx.payment_method_id
    left join lateral (select s.* from public.statement_checks s where s.transaction_id = tx.id
                        order by s.id desc limit 1) ck on true
   where app.is_member()
   order by tx.txn_date, tx.merchant
$$;

-- A parent records what the statement shows. "matched" needs the statement amount; "different" needs the amount and a note.
create or replace function public.check_statement_charge(p_transaction uuid, p_result text, p_statement_date date default null,
                                                         p_statement_amount bigint default null, p_note text default null)
  returns bigint
  language plpgsql security definer set search_path = '' as
$$
declare i bigint;
begin
  perform app.require_parent();
  if not exists (select 1 from public.transactions t join public.payment_accounts a on a.id = t.account_id
                  where t.id = p_transaction and t.status = 'active' and a.kind = 'parent_credit') then
    perform app.fail('only active purchases on a parent card are checked against the statement');
  end if;
  if p_result = 'different' and nullif(trim(p_note), '') is null then
    perform app.fail('say what is different (for example "tip added on the slip")');
  end if;
  insert into public.statement_checks (transaction_id, result, statement_date, statement_amount_cents, note, checked_by)
  values (p_transaction, p_result, p_statement_date,
          case when p_result = 'matched' then coalesce(p_statement_amount, (select total_cents from public.transactions where id = p_transaction))
               else p_statement_amount end,
          nullif(trim(p_note), ''), auth.uid())
  returning id into i;
  return i;
end
$$;

-- A charge on the statement with no expense yet: a parent enters it as an expense (approved by entering it) and marks
-- it matched in one step. When Levi's receipt turns up later it is attached to this expense (link_receipt), so no
-- second expense is created. p is exactly what post_expense takes.
create or replace function public.add_statement_charge(p jsonb) returns uuid
  language plpgsql security definer set search_path = '' as
$$
declare v_txn uuid; v_check bigint;
begin
  perform app.require_parent();
  if p ? 'replaces_id' then perform app.fail('corrections are made on the expense itself'); end if;
  if not exists (select 1 from public.payment_methods m join public.payment_accounts a on a.id = m.account_id
                  where m.id = (p ->> 'payment_method_id')::bigint and a.kind = 'parent_credit') then
    perform app.fail('a statement charge must be on a parent card');
  end if;
  v_txn := public.post_expense(p || jsonb_build_object('notes',
             trim(coalesce(p ->> 'notes', '') || ' (added from the card statement; receipt missing)')));
  if not exists (select 1 from public.statement_checks where transaction_id = v_txn) then
    v_check := public.check_statement_charge(v_txn, 'matched', (p ->> 'txn_date')::date, (p ->> 'total_cents')::bigint, null);
  end if;
  return v_txn;
end
$$;

-- ===================================================================== tightened Phase 2 rules (FINANCIAL_MODEL §14.7-14.9)
-- Levi can no longer void, on his own, an expense a parent approved that carries a family obligation: he corrects it
-- (the correction goes back to a parent for approval) or asks a parent. Same signature and messages otherwise.
create or replace function public.void_transaction(p_id uuid, p_reason text) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_member();
  if nullif(trim(p_reason), '') is null then perform app.fail('a reason is required'); end if;
  if not app.is_parent() and exists (
       select 1 from public.ledger_effects le
        where le.source = 'transaction' and le.source_id = p_id and le.approval = 'approved'
          and le.effect in ('levi_owes_parents', 'parents_owe_levi')) then
    perform app.fail('a parent approved this; correct it instead (a parent re-approves) or ask a parent to void it');
  end if;
  perform app.set_reason(p_reason);
  update public.transactions set status = 'void', void_reason = p_reason, voided_by = auth.uid(), voided_at = now()
   where id = p_id and status = 'active';
  if not found then perform app.fail('record not found or already void'); end if;
  if exists (select 1 from public.allocation_lines l where l.transaction_id = p_id and l.fund_id is not null
              and app.fund_balance(l.fund_id) < 0) then
    perform app.fail('voiding this would make a fund negative');
  end if;
end
$$;

create or replace function public.void_family_entry(p_id uuid, p_reason text) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_member();
  if nullif(trim(p_reason), '') is null then perform app.fail('a reason is required'); end if;
  if not app.is_parent() and exists (select 1 from public.family_entries where id = p_id and approval = 'approved') then
    perform app.fail('a parent approved this; ask a parent to void it');
  end if;
  perform app.set_reason(p_reason);
  update public.family_entries set status = 'void', void_reason = p_reason, voided_by = auth.uid(), voided_at = now()
   where id = p_id and status = 'active';
  if not found then perform app.fail('entry not found or already void'); end if;
end
$$;

-- A pay record whose deduction is applied to a settlement can't be voided (void the payment first, while the
-- settlement is open). After the settlement is completed, the deduction is permanent history.
create or replace function public.void_income(p_id uuid, p_reason text) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_member();
  if nullif(trim(p_reason), '') is null then perform app.fail('a reason is required'); end if;
  if exists (select 1 from public.budget_adjustments where income_id = p_id and status = 'active'
             union all select 1 from public.fund_movements where income_id = p_id and status = 'active'
             union all select 1 from public.savings_movements where income_id = p_id and status = 'active') then
    perform app.fail('void the allocations of this income first');
  end if;
  if exists (select 1 from public.settlement_payments where income_id = p_id and status = 'active') then
    perform app.fail('this pay''s deduction is applied to a settlement; remove that payment first');
  end if;
  perform app.set_reason(p_reason);
  update public.income set status = 'void', void_reason = p_reason, voided_by = auth.uid(), voided_at = now()
   where id = p_id and status = 'active';
  if not found then perform app.fail('income not found or already void'); end if;
end
$$;

-- ===================================================================== late entries into a closed month (FINANCIAL_MODEL §12.16, §14.10)
-- The budget month an event counts in: its own month, unless that month was already closed when the event happened;
-- then the first month that was still open. Closed months therefore never change after closing, and a receipt
-- entered (or voided) late counts in the current month instead of disappearing.
create or replace function app.budget_month(p_date date, p_at timestamptz) returns date
  language sql stable security definer set search_path = '' as
$$
  select greatest(app.month_start(p_date),
                  coalesce((select (max(c.month) + interval '1 month')::date from public.month_closes c where c.closed_at < p_at),
                           app.month_start(p_date)))
$$;

-- Same as Phase 2 except purchases and friend repayments are counted by app.budget_month (entry and void events).
create or replace function public.budget_status(p_month date, p_as_of date default null)
  returns table (month date, budget_set boolean, is_partial boolean, discretionary bigint, carryforward_in bigint,
                 adjustments bigint, reserved_to_funds bigint, saved_from_budget bigint, carryforward_out bigint,
                 spendable bigint, spent bigint, spent_pending bigint, fronted_for_friends bigint,
                 friend_repayments bigint, used bigint, available bigint, deficit bigint, used_percent int,
                 warning_level int, days_left int, weekly_allowance bigint, closed boolean)
  language plpgsql stable security invoker set search_path = '' as
$$
declare
  m0 date := app.month_start(p_month);
  m1 date := app.month_end(p_month);
  today date := coalesce(p_as_of, app.today());
  b record; v_found boolean := false;
  v_disc bigint := 0; v_cfin bigint; v_adj bigint; v_res bigint; v_sav bigint; v_cfout bigint;
  v_spent bigint; v_pend bigint; v_front bigint; v_rep bigint; v_spendable bigint; v_used bigint; v_avail bigint;
  v_days int; v_week bigint; v_lvl int := 0; v_pct int;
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

  v_spendable := v_disc + v_cfin + v_adj - v_res - v_sav - v_cfout;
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
                      v_pct, v_lvl, v_days, v_week, exists (select 1 from public.month_closes c where c.month = m0);
end
$$;

-- ===================================================================== grants
revoke all on function app.period_items(bigint), app.period_fingerprint(bigint), app.unapplied_deductions(date),
                       app.budget_month(date, timestamptz) from public;
grant execute on function app.period_items(bigint), app.period_fingerprint(bigint), app.unapplied_deductions(date),
                          app.budget_month(date, timestamptz) to authenticated;
do $$
declare f text;
begin
  foreach f in array array[
    'public.settlement_summary(bigint)', 'public.settlement_lines(bigint)', 'public.family_balances()',
    'public.open_settlement(date, text)', 'public.cancel_settlement(bigint, text)', 'public.record_settlement_payment(jsonb)',
    'public.void_settlement_payment(bigint, text)', 'public.confirm_settlement(bigint, text)',
    'public.statement_charges(date, date, bigint)', 'public.check_statement_charge(uuid, text, date, bigint, text)',
    'public.add_statement_charge(jsonb)', 'public.void_transaction(uuid, text)', 'public.void_family_entry(uuid, text)',
    'public.void_income(uuid, text)', 'public.budget_status(date, date)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
