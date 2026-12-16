-- Levi's Ledger, Phase 2: core financial engine.
-- Rules: docs/FINANCIAL_MODEL.md (read it first). Spec: docs/PRODUCT_REQUIREMENTS.md §6-§11, §16-§17.
-- Money is integer cents (bigint). Dates are America/New_York calendar days.
-- History is never edited: corrections are voids plus replacements; every change is audited.
-- Signed-in users can only READ tables (row-level security); every write goes through a checked function below.

-- ===================================================================== enums
create type public.payment_kind    as enum ('levi_debit', 'levi_cash', 'parent_credit');
create type public.bearer          as enum ('levi', 'parents', 'friend_treated', 'friend_repay');
create type public.approval_status as enum ('not_required', 'pending', 'approved', 'rejected');
create type public.record_status   as enum ('active', 'void');

-- ===================================================================== settings
alter table public.family_settings
  add column approval_scope text not null default 'parental_involvement'
    check (approval_scope in ('parental_involvement', 'all_expenses')),
  add column investments_count_toward_target boolean,          -- null = not decided yet (treated as no); onboarding item
  add column account_balances_enabled boolean not null default false;

-- ===================================================================== generic helpers
create or replace function app.require_member() returns void
  language plpgsql stable security definer set search_path = '' as
$$ begin if not app.is_member() then raise exception 'not a family member' using errcode = '42501'; end if; end $$;

create or replace function app.require_levi() returns void
  language plpgsql stable security definer set search_path = '' as
$$ begin if not app.is_levi() then raise exception 'only Levi can do this' using errcode = '42501'; end if; end $$;

create or replace function app.require_parent() returns void
  language plpgsql stable security definer set search_path = '' as
$$ begin if not app.is_parent() then raise exception 'only a parent can do this' using errcode = '42501'; end if; end $$;

create or replace function app.fail(msg text) returns void
  language plpgsql volatile set search_path = '' as
$$ begin raise exception '%', msg using errcode = 'P0001'; end $$;

create or replace function app.month_start(d date) returns date
  language sql immutable set search_path = '' as $$ select date_trunc('month', d)::date $$;
create or replace function app.month_end(d date) returns date
  language sql immutable set search_path = '' as $$ select (date_trunc('month', d) + interval '1 month - 1 day')::date $$;

-- Integer division rounding half away from zero (half-up for positive amounts). FINANCIAL_MODEL §1.
create or replace function app.div_round(n bigint, d bigint) returns bigint
  language sql immutable strict set search_path = '' as
$$ select sign(n) * ((abs(n) * 2 + d) / (2 * d)) $$;

-- Audit key: works for tables keyed by id, user_id, month or effective_from.
create or replace function app.audit_trigger() returns trigger
  language plpgsql security definer set search_path = '' as
$$
declare
  r jsonb := to_jsonb(coalesce(new, old));
  k text;
begin
  k := coalesce(r ->> 'id', r ->> 'user_id', r ->> 'month', r ->> 'effective_from', 'singleton');
  insert into public.audit_log (actor, table_name, row_key, action, old_values, new_values, reason)
  values (auth.uid(), tg_table_name, k, tg_op,
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end,
          nullif(current_setting('app.change_reason', true), ''));
  return coalesce(new, old);
end
$$;

-- Ledger rows are append-only. Only the listed columns (status / approval bookkeeping) may change; nothing may be deleted.
create or replace function app.guard_history() returns trigger
  language plpgsql set search_path = '' as
$$
begin
  if tg_op = 'DELETE' then
    raise exception '% rows cannot be deleted (history is permanent; void instead)', tg_table_name;
  end if;
  if (to_jsonb(new) - coalesce(tg_argv, '{}'::text[])) is distinct from (to_jsonb(old) - coalesce(tg_argv, '{}'::text[])) then
    raise exception '% rows cannot be edited (record a correction instead)', tg_table_name;
  end if;
  return new;
end
$$;

-- Attach audit + history guard (+ optional updated_at) to a table.
create or replace function app.protect(tbl regclass, mutable text[], touch boolean default false) returns void
  language plpgsql set search_path = '' as
$$
declare n text := (select relname from pg_class where oid = tbl);
begin
  execute format('create trigger %I after insert or update or delete on %s for each row execute function app.audit_trigger()', n || '_audit', tbl);
  if mutable is not null then
    execute format('create trigger %I before update or delete on %s for each row execute function app.guard_history(%s)',
                   n || '_history', tbl, (select string_agg(quote_literal(c), ',') from unnest(mutable) c));
  end if;
  if touch then
    execute format('create trigger %I before update on %s for each row execute function app.touch_updated_at()', n || '_touch', tbl);
  end if;
end
$$;

-- ===================================================================== reference data
create table public.categories (
  id             bigint generated always as identity primary key,
  name           text not null check (length(trim(name)) between 1 and 60),
  default_bearer public.bearer,                    -- suggested coverage only (spec §8); parents control it
  active         boolean not null default true,
  sort_order     int not null default 100,
  updated_at     timestamptz not null default now()
);
create unique index categories_name on public.categories (lower(name));
insert into public.categories (name, default_bearer, sort_order) values
  ('Restaurants / fast food',     'parents',        10),
  ('Gas / fuel',                  'parents',        20),
  ('Clothing / shoes',            'parents',        30),
  ('Gifts',                       'levi',           40),
  ('Meals purchased for friends', 'friend_treated', 50),
  ('Miscellaneous',               null,             60),
  ('Vehicle maintenance',         'parents',        70),
  ('Entertainment / activities',  null,             80),
  ('Dating',                      null,             90);

-- An underlying account. Several nicknames may point at one account without duplicating balances (spec §6).
create table public.payment_accounts (
  id         bigint generated always as identity primary key,
  kind       public.payment_kind not null,
  label      text not null check (length(trim(label)) between 1 and 60),
  last4      text check (last4 ~ '^[0-9]{4}$'),   -- optional; never a full card number
  active     boolean not null default true,
  updated_at timestamptz not null default now()
);
create unique index payment_accounts_label on public.payment_accounts (lower(label));

create table public.payment_methods (
  id         bigint generated always as identity primary key,
  nickname   text not null check (length(trim(nickname)) between 1 and 40),
  account_id bigint not null references public.payment_accounts,
  active     boolean not null default true,
  updated_at timestamptz not null default now()
);
create unique index payment_methods_nickname on public.payment_methods (lower(nickname));

create table public.friends (
  id         bigint generated always as identity primary key,
  name       text not null check (length(trim(name)) between 1 and 60),  -- name or nickname only, no contact details
  notes      text check (length(notes) <= 500),
  active     boolean not null default true,
  updated_at timestamptz not null default now()
);
create unique index friends_name on public.friends (lower(name));

create table public.funds (       -- planned spending funds (spec §11)
  id           bigint generated always as identity primary key,
  name         text not null check (length(trim(name)) between 1 and 60),
  description  text check (length(description) <= 500),
  target_cents bigint check (target_cents > 0),
  target_date  date,
  status       text not null default 'open' check (status in ('open', 'closed')),
  closed_at    timestamptz,
  updated_at   timestamptz not null default now()
);
create unique index funds_name on public.funds (lower(name));

create table public.savings_pots (  -- long-term savings goals and investment accounts (spec §10)
  id           bigint generated always as identity primary key,
  kind         text not null check (kind in ('savings', 'investment')),
  name         text not null check (length(trim(name)) between 1 and 60),
  target_cents bigint check (target_cents > 0),
  target_date  date,
  status       text not null default 'open' check (status in ('open', 'closed')),
  updated_at   timestamptz not null default now()
);
create unique index savings_pots_name on public.savings_pots (lower(name));

create table public.savings_target_rates (  -- effective-dated savings percentage, in basis points (3300 = 33%)
  effective_from date primary key,
  rate_bp        int not null check (rate_bp between 0 and 10000),
  set_by         uuid,
  set_at         timestamptz not null default now()
);
insert into public.savings_target_rates (effective_from, rate_bp) values ('2000-01-01', 3300);  -- 33% for all records until Levi changes it

-- ===================================================================== transactions (purchases and refunds)
create table public.transactions (
  id                uuid primary key default gen_random_uuid(),
  idempotency_key   uuid not null unique,
  txn_date          date not null,
  merchant          text not null check (length(trim(merchant)) between 1 and 120),
  description       text check (length(description) <= 500),
  payment_method_id bigint not null references public.payment_methods,
  account_id        bigint not null references public.payment_accounts,
  payer             text not null check (payer in ('levi', 'parents')),
  total_cents       bigint not null check (total_cents <> 0),   -- negative = refund
  notes             text check (length(notes) <= 1000),
  replaces_id       uuid unique references public.transactions,
  status            public.record_status not null default 'active',
  void_reason       text,
  voided_by         uuid,
  voided_at         timestamptz,
  approval          public.approval_status not null,
  approved_by       uuid,
  approved_at       timestamptz,
  rejection_reason  text,
  created_by        uuid,
  created_at        timestamptz not null default now(),
  check ((status = 'void') = (void_reason is not null))
);
create index transactions_date on public.transactions (txn_date) where status = 'active';

create table public.allocation_lines (
  id             bigint generated always as identity primary key,
  transaction_id uuid not null references public.transactions,
  line_no        int not null,
  description    text check (length(description) <= 200),
  amount_cents   bigint not null check (amount_cents <> 0),
  bearer         public.bearer not null,
  friend_id      bigint references public.friends,
  category_id    bigint not null references public.categories,
  fund_id        bigint references public.funds,
  unique (transaction_id, line_no),
  check (bearer <> 'friend_repay' or friend_id is not null),
  check (bearer not in ('levi', 'parents') or friend_id is null),
  check (fund_id is null or bearer in ('levi', 'friend_treated'))
);
create index allocation_lines_friend on public.allocation_lines (friend_id) where friend_id is not null;
create index allocation_lines_fund on public.allocation_lines (fund_id) where fund_id is not null;

-- ===================================================================== income (spec §7)
create table public.income (
  id                     uuid primary key default gen_random_uuid(),
  idempotency_key        uuid not null unique,
  income_date            date not null,
  source                 text not null check (source in ('employment', 'gift', 'other')),
  pay_period             text check (length(trim(pay_period)) between 1 and 40),  -- required for employment; prevents duplicates
  description            text check (length(description) <= 200),
  gross_cents            bigint not null check (gross_cents > 0),   -- compensation BEFORE family deduction
  family_deduction_cents bigint not null default 0 check (family_deduction_cents >= 0),
  net_received_cents     bigint not null,
  received_on            date,                                      -- actual cash receipt, tracked separately
  account_id             bigint references public.payment_accounts,
  notes                  text check (length(notes) <= 1000),
  status                 public.record_status not null default 'active',
  void_reason            text,
  voided_by              uuid,
  voided_at              timestamptz,
  created_by             uuid,
  created_at             timestamptz not null default now(),
  check (net_received_cents = gross_cents - family_deduction_cents),
  check (family_deduction_cents <= gross_cents),
  check (source = 'employment' or family_deduction_cents = 0),
  check (source <> 'employment' or pay_period is not null),
  check ((status = 'void') = (void_reason is not null))
);
create unique index income_one_per_pay_period on public.income (lower(trim(pay_period)))
  where source = 'employment' and status = 'active';

-- ===================================================================== friends (spec §17)
create table public.friend_events (
  id              uuid primary key default gen_random_uuid(),
  idempotency_key uuid not null unique,
  friend_id       bigint not null references public.friends,
  event_date      date not null,
  kind            text not null check (kind in ('opening', 'repayment', 'forgiveness')),
  amount_cents    bigint not null check (amount_cents > 0),
  category_id     bigint references public.categories,      -- forgiveness becomes a personal expense in this category
  transaction_id  uuid references public.transactions,      -- optional link to the purchase being repaid
  notes           text check (length(notes) <= 500),
  status          public.record_status not null default 'active',
  void_reason     text,
  voided_by       uuid,
  voided_at       timestamptz,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  check ((kind = 'forgiveness') = (category_id is not null)),
  check ((status = 'void') = (void_reason is not null))
);

-- ===================================================================== family opening balances and adjustments
create table public.family_entries (
  id           uuid primary key default gen_random_uuid(),
  entry_date   date not null,
  direction    text not null check (direction in ('levi_owes_parents', 'parents_owe_levi')),
  kind         text not null check (kind in ('opening', 'adjustment')),
  amount_cents bigint not null check (amount_cents <> 0),
  reason       text not null check (length(trim(reason)) between 1 and 500),
  approval     public.approval_status not null,
  approved_by  uuid,
  approved_at  timestamptz,
  rejection_reason text,
  status       public.record_status not null default 'active',
  void_reason  text,
  voided_by    uuid,
  voided_at    timestamptz,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  check (approval <> 'not_required'),
  check ((status = 'void') = (void_reason is not null))
);

-- ===================================================================== budgets (spec §9)
create table public.monthly_budgets (
  month         date primary key check (extract(day from month) = 1),
  amount_cents  bigint not null check (amount_cents >= 0),
  prorate_from  date,      -- partial onboarding month: budget is prorated from this day (inclusive)
  set_by        uuid,
  updated_at    timestamptz not null default now(),
  check (prorate_from is null or date_trunc('month', prorate_from)::date = month)
);

create table public.budget_adjustments (   -- approved additions/removals, e.g. part of a gift moved to spending
  id           uuid primary key default gen_random_uuid(),
  month        date not null check (extract(day from month) = 1),
  amount_cents bigint not null check (amount_cents <> 0),
  reason       text not null check (length(trim(reason)) between 1 and 300),
  income_id    uuid references public.income,
  status       public.record_status not null default 'active',
  void_reason  text,
  voided_by    uuid,
  voided_at    timestamptz,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  check ((status = 'void') = (void_reason is not null))
);

create table public.month_closes (          -- Levi's month-end choice (spec §9)
  month             date primary key check (extract(day from month) = 1),
  carryforward_cents bigint not null,       -- negative = deficit carried into next month
  closed_by         uuid,
  closed_at         timestamptz not null default now()
);

-- ===================================================================== fund and savings movements
create table public.fund_movements (
  id              bigint generated always as identity primary key,
  fund_id         bigint not null references public.funds,
  move_date       date not null,
  kind            text not null check (kind in ('opening', 'contribution', 'release', 'transfer', 'adjustment')),
  amount_cents    bigint not null check (amount_cents <> 0),
  from_budget     boolean not null,          -- true: moves money to/from Levi's unrestricted budget
  transfer_group  uuid,
  income_id       uuid references public.income,
  month_close     date references public.month_closes,
  notes           text check (length(notes) <= 300),
  status          public.record_status not null default 'active',
  void_reason     text,
  voided_by       uuid,
  voided_at       timestamptz,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  check (kind <> 'contribution' or amount_cents > 0),
  check (kind <> 'release' or (amount_cents < 0 and from_budget)),
  check (kind not in ('opening', 'transfer', 'adjustment') or not from_budget),
  check ((status = 'void') = (void_reason is not null))
);
create index fund_movements_fund on public.fund_movements (fund_id);

create table public.savings_movements (
  id              bigint generated always as identity primary key,
  pot_id          bigint not null references public.savings_pots,
  move_date       date not null,
  kind            text not null check (kind in ('opening', 'contribution', 'withdrawal', 'transfer', 'adjustment')),
  amount_cents    bigint not null check (amount_cents <> 0),
  from_budget     boolean not null default false,
  transfer_group  uuid,
  income_id       uuid references public.income,
  month_close     date references public.month_closes,
  notes           text check (length(notes) <= 300),
  status          public.record_status not null default 'active',
  void_reason     text,
  voided_by       uuid,
  voided_at       timestamptz,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  check (kind <> 'contribution' or amount_cents > 0),
  check (kind <> 'withdrawal' or amount_cents < 0),
  check (kind not in ('opening', 'transfer', 'adjustment') or not from_budget),
  check ((status = 'void') = (void_reason is not null))
);
create index savings_movements_pot on public.savings_movements (pot_id);

-- Optional actual balances of Levi's own debit/cash accounts (spec §10). Not required for budgeting.
create table public.account_entries (
  id           bigint generated always as identity primary key,
  account_id   bigint not null references public.payment_accounts,
  entry_date   date not null,
  kind         text not null check (kind in ('opening', 'adjustment', 'deposit', 'withdrawal')),
  amount_cents bigint not null check (amount_cents <> 0),
  notes        text check (length(notes) <= 300),
  status       public.record_status not null default 'active',
  void_reason  text,
  voided_by    uuid,
  voided_at    timestamptz,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  check ((status = 'void') = (void_reason is not null))
);

-- ===================================================================== protection: audit + permanent history
select app.protect('public.categories', null, true);
select app.protect('public.payment_accounts', null, true);
select app.protect('public.payment_methods', null, true);
select app.protect('public.friends', null, true);
select app.protect('public.funds', null, true);
select app.protect('public.savings_pots', null, true);
select app.protect('public.savings_target_rates', array[]::text[]);
select app.protect('public.transactions', array['status','void_reason','voided_by','voided_at','approval','approved_by','approved_at','rejection_reason']);
select app.protect('public.allocation_lines', array[]::text[]);
select app.protect('public.income', array['status','void_reason','voided_by','voided_at','received_on','account_id']);
select app.protect('public.friend_events', array['status','void_reason','voided_by','voided_at']);
select app.protect('public.family_entries', array['status','void_reason','voided_by','voided_at','approval','approved_by','approved_at','rejection_reason']);
select app.protect('public.monthly_budgets', null, true);
select app.protect('public.budget_adjustments', array['status','void_reason','voided_by','voided_at']);
select app.protect('public.month_closes', array[]::text[]);
select app.protect('public.fund_movements', array['status','void_reason','voided_by','voided_at']);
select app.protect('public.savings_movements', array['status','void_reason','voided_by','voided_at']);
select app.protect('public.account_entries', array['status','void_reason','voided_by','voided_at']);

-- ===================================================================== row-level security: members read, nobody writes directly
do $$
declare t text;
begin
  foreach t in array array['categories','payment_accounts','payment_methods','friends','funds','savings_pots',
                           'savings_target_rates','transactions','allocation_lines','income','friend_events',
                           'family_entries','monthly_budgets','budget_adjustments','month_closes',
                           'fund_movements','savings_movements','account_entries'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy %I on public.%I for select to authenticated using (app.is_member())', t || '_read', t);
  end loop;
end $$;

-- ===================================================================== the ledger: every financial effect, derived (FINANCIAL_MODEL §3, §5)
-- effect: personal_expense | parent_covered | levi_owes_parents | parents_owe_levi | friend_owes_levi | friend_repaid | friend_forgiven
create view public.ledger_effects with (security_invoker = true) as
select 'transaction'::text as source, t.id as source_id, l.id as line_id, t.txn_date as effect_date, e.effect,
       l.amount_cents, l.friend_id, l.category_id, l.fund_id, t.approval, t.payer, l.bearer
  from public.transactions t
  join public.allocation_lines l on l.transaction_id = t.id
  cross join lateral (values
    (case when l.bearer in ('levi', 'friend_treated') then 'personal_expense'
          when l.bearer = 'parents' then 'parent_covered' end),
    (case when t.payer = 'parents' and l.bearer <> 'parents' then 'levi_owes_parents'
          when t.payer = 'levi' and l.bearer = 'parents' then 'parents_owe_levi' end),
    (case when l.bearer = 'friend_repay' then 'friend_owes_levi' end)) e(effect)
 where t.status = 'active' and e.effect is not null
union all
select 'friend_event', f.id, null, f.event_date, e.effect, f.amount_cents, f.friend_id, f.category_id, null,
       'not_required'::public.approval_status, null, null
  from public.friend_events f
  cross join lateral (values
    (case f.kind when 'opening' then 'friend_owes_levi' when 'repayment' then 'friend_repaid' else 'friend_forgiven' end),
    (case when f.kind = 'forgiveness' then 'personal_expense' end)) e(effect)
 where f.status = 'active' and e.effect is not null
union all
select 'family_entry', fe.id, null, fe.entry_date, fe.direction, fe.amount_cents, null, null, null, fe.approval, null, null
  from public.family_entries fe
 where fe.status = 'active';
grant select on public.ledger_effects to authenticated;

-- ===================================================================== split arithmetic (FINANCIAL_MODEL §1, spec §16)
-- Largest-remainder split: parts are proportional to weights and always sum exactly to total. Ties go to the earlier part.
create or replace function public.split_by_weights(total_cents bigint, weights bigint[]) returns bigint[]
  language plpgsql immutable set search_path = '' as
$$
declare
  tot bigint;
  a bigint := abs(total_cents);
  result bigint[];
begin
  if total_cents is null or weights is null or cardinality(weights) = 0 then
    raise exception 'split needs a total and at least one part';
  end if;
  if exists (select 1 from unnest(weights) w where w is null or w < 0) then
    raise exception 'split weights must be zero or positive';
  end if;
  tot := (select sum(w) from unnest(weights) w);
  if tot = 0 then
    if total_cents = 0 then return array_fill(0::bigint, array[cardinality(weights)]); end if;
    raise exception 'cannot split a non-zero amount over zero weights';
  end if;
  with w as (select i, wt from unnest(weights) with ordinality u(wt, i)),
       b as (select i, (a * wt) / tot as base, (a * wt) % tot as rem from w),
       left_over as (select a - sum(base) as n from b),
       r as (select i, base, row_number() over (order by rem desc, i) as rk from b)
  select array_agg((r.base + case when r.rk <= (select n from left_over) then 1 else 0 end) * sign(total_cents) order by r.i)
    into result from r;
  return result;
end
$$;

create or replace function public.split_equal(total_cents bigint, parts int) returns bigint[]
  language sql immutable set search_path = '' as
$$ select public.split_by_weights(total_cents, array_fill(1::bigint, array[parts])) $$;

-- Percentages in basis points (10000 = 100%). Must add up to 100%.
create or replace function public.split_percent(total_cents bigint, percent_bp int[]) returns bigint[]
  language plpgsql immutable set search_path = '' as
$$
begin
  if (select sum(p) from unnest(percent_bp) p) <> 10000 then
    raise exception 'percentages must add up to 100%%';
  end if;
  return public.split_by_weights(total_cents, percent_bp::bigint[]);
end
$$;

-- Spread a receipt's tax, tip, fees and discount over its items (spec §16).
-- items: [{"amount_cents": 1250, "taxable": true}, ...]. Tax is spread over taxable items; tip, fees and discount over all
-- items, each in proportion to item cost. The finals always sum to items + tax + tip + fees - discount.
create or replace function public.split_receipt(items jsonb, tax_cents bigint default 0, tip_cents bigint default 0,
                                                fees_cents bigint default 0, discount_cents bigint default 0)
  returns table (item_no int, base_cents bigint, tax bigint, tip bigint, fees bigint, discount bigint, final_cents bigint)
  language plpgsql immutable set search_path = '' as
$$
declare
  amts bigint[]; taxw bigint[]; t bigint[]; p bigint[]; f bigint[]; d bigint[];
begin
  if jsonb_typeof(items) <> 'array' or jsonb_array_length(items) = 0 then
    raise exception 'receipt needs at least one item';
  end if;
  select array_agg((x ->> 'amount_cents')::bigint order by n),
         array_agg(case when coalesce((x ->> 'taxable')::boolean, true) then (x ->> 'amount_cents')::bigint else 0 end order by n)
    into amts, taxw
    from jsonb_array_elements(items) with ordinality e(x, n);
  if exists (select 1 from unnest(amts) a where a is null or a < 0) then
    raise exception 'item amounts must be zero or positive cents';
  end if;
  if least(tax_cents, tip_cents, fees_cents, discount_cents) < 0 then
    raise exception 'tax, tip, fees and discount must be zero or positive';
  end if;
  t := public.split_by_weights(tax_cents, taxw);
  p := public.split_by_weights(tip_cents, amts);
  f := public.split_by_weights(fees_cents, amts);
  d := public.split_by_weights(discount_cents, amts);
  return query
    select i::int, amts[i], t[i], p[i], f[i], d[i], amts[i] + t[i] + p[i] + f[i] - d[i]
      from generate_subscripts(amts, 1) i order by i;
end
$$;

-- ===================================================================== internal balance helpers
create or replace function app.fund_balance(p_fund bigint) returns bigint
  language sql stable security definer set search_path = '' as
$$
  select coalesce((select sum(amount_cents) from public.fund_movements where fund_id = p_fund and status = 'active'), 0)
       - coalesce((select sum(l.amount_cents) from public.allocation_lines l join public.transactions t on t.id = l.transaction_id
                    where l.fund_id = p_fund and t.status = 'active'), 0)
$$;

create or replace function app.pot_balance(p_pot bigint) returns bigint
  language sql stable security definer set search_path = '' as
$$ select coalesce(sum(amount_cents), 0) from public.savings_movements where pot_id = p_pot and status = 'active' $$;

-- What a friend still owes Levi, counting everything not void and not rejected.
create or replace function app.friend_outstanding(p_friend bigint) returns bigint
  language sql stable security definer set search_path = '' as
$$
  select coalesce(sum(case when effect = 'friend_owes_levi' then amount_cents else -amount_cents end), 0)
    from public.ledger_effects
   where friend_id = p_friend and approval <> 'rejected'
     and effect in ('friend_owes_levi', 'friend_repaid', 'friend_forgiven')
$$;

-- Gift / other income can be allocated once: allocations may not exceed the amount received.
create or replace function app.check_income_allocation(p_income uuid) returns void
  language plpgsql stable security definer set search_path = '' as
$$
declare g bigint; used bigint; src text;
begin
  if p_income is null then return; end if;
  select gross_cents, source into g, src from public.income where id = p_income and status = 'active';
  if g is null then perform app.fail('income record not found'); end if;
  if src = 'employment' then perform app.fail('employment income is not allocated this way; only gifts and other income'); end if;
  used := coalesce((select sum(amount_cents) from public.budget_adjustments where income_id = p_income and status = 'active'), 0)
        + coalesce((select sum(amount_cents) from public.fund_movements where income_id = p_income and status = 'active'), 0)
        + coalesce((select sum(amount_cents) from public.savings_movements where income_id = p_income and status = 'active'), 0);
  if used > g then perform app.fail('allocations exceed the income received'); end if;
end
$$;

create or replace function app.month_closed(p_date date) returns boolean
  language sql stable security definer set search_path = '' as
$$ select exists (select 1 from public.month_closes where month = app.month_start(p_date)) $$;

create or replace function app.set_reason(r text) returns void
  language sql set search_path = '' as $$ select set_config('app.change_reason', coalesce(r, ''), true) $$;

-- ===================================================================== reference-data functions
create or replace function public.add_category(p_name text) returns bigint
  language plpgsql security definer set search_path = '' as
$$
declare i bigint;
begin
  perform app.require_member();
  insert into public.categories (name) values (trim(p_name)) returning id into i;
  return i;
end
$$;

-- Renaming keeps the same id, so history keeps its meaning (spec §8). Old names stay in the audit log.
create or replace function public.rename_category(p_id bigint, p_name text) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_member();
  update public.categories set name = trim(p_name) where id = p_id;
  if not found then perform app.fail('category not found'); end if;
end
$$;

create or replace function public.set_category_active(p_id bigint, p_active boolean) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_member();
  update public.categories set active = p_active where id = p_id;
  if not found then perform app.fail('category not found'); end if;
end
$$;

-- Default coverage is a parental rule (spec §5: Levi cannot change parental coverage rules).
create or replace function public.set_category_coverage(p_id bigint, p_bearer public.bearer) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_parent();
  update public.categories set default_bearer = p_bearer where id = p_id;
  if not found then perform app.fail('category not found'); end if;
end
$$;

create or replace function public.set_approval_scope(p_scope text) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_parent();
  update public.family_settings set approval_scope = p_scope;
end
$$;

create or replace function public.set_finance_options(p_investments_count boolean, p_account_balances boolean) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_member();
  update public.family_settings
     set investments_count_toward_target = coalesce(p_investments_count, investments_count_toward_target),
         account_balances_enabled = coalesce(p_account_balances, account_balances_enabled);
end
$$;

create or replace function public.add_payment_account(p_kind public.payment_kind, p_label text, p_last4 text default null) returns bigint
  language plpgsql security definer set search_path = '' as
$$
declare i bigint;
begin
  perform app.require_member();
  insert into public.payment_accounts (kind, label, last4) values (p_kind, trim(p_label), p_last4) returning id into i;
  return i;
end
$$;

create or replace function public.add_payment_method(p_nickname text, p_account bigint) returns bigint
  language plpgsql security definer set search_path = '' as
$$
declare i bigint;
begin
  perform app.require_member();
  insert into public.payment_methods (nickname, account_id) values (trim(p_nickname), p_account) returning id into i;
  return i;
end
$$;

-- Re-point a nickname (e.g. "Physical") at a different account. Past purchases keep the account they were made on.
create or replace function public.map_payment_method(p_method bigint, p_account bigint) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_member();
  update public.payment_methods set account_id = p_account where id = p_method;
  if not found then perform app.fail('payment method not found'); end if;
end
$$;

create or replace function public.add_friend(p_name text, p_notes text default null) returns bigint
  language plpgsql security definer set search_path = '' as
$$
declare i bigint;
begin
  perform app.require_member();
  insert into public.friends (name, notes) values (trim(p_name), p_notes) returning id into i;
  return i;
end
$$;

-- ===================================================================== expenses: post, correct, void, approve, reject
-- p: {idempotency_key, txn_date, merchant, description?, notes?, payment_method_id, total_cents,
--     lines: [{amount_cents, bearer, category_id, friend_id?, fund_id?, description?}],
--     replaces_id?, reason? (required when replacing)}
create or replace function public.post_expense(p jsonb) returns uuid
  language plpgsql security definer set search_path = '' as
$$
declare
  v_id uuid; v_key uuid := (p ->> 'idempotency_key')::uuid;
  v_total bigint := (p ->> 'total_cents')::bigint;
  v_acct bigint; v_kind public.payment_kind; v_payer text;
  v_sum bigint; v_n int; v_needs boolean; v_scope text; v_approval public.approval_status;
  v_old uuid := (p ->> 'replaces_id')::uuid;
  r record;
begin
  perform app.require_member();
  if v_key is null then perform app.fail('idempotency_key is required'); end if;
  select id into v_id from public.transactions where idempotency_key = v_key;
  if v_id is not null then return v_id; end if;          -- same submission again: no duplicate

  if v_total is null or v_total = 0 then perform app.fail('total must be a non-zero number of cents'); end if;
  if nullif(p ->> 'txn_date', '') is null then perform app.fail('date is required'); end if;

  select m.account_id, a.kind into v_acct, v_kind
    from public.payment_methods m join public.payment_accounts a on a.id = m.account_id
   where m.id = (p ->> 'payment_method_id')::bigint and m.active and a.active;
  if v_acct is null then perform app.fail('payment method not found or inactive'); end if;
  v_payer := case when v_kind = 'parent_credit' then 'parents' else 'levi' end;

  if jsonb_typeof(p -> 'lines') <> 'array' or jsonb_array_length(p -> 'lines') = 0 then
    perform app.fail('at least one allocation line is required');
  end if;
  select sum((x ->> 'amount_cents')::bigint), count(*) into v_sum, v_n from jsonb_array_elements(p -> 'lines') x;
  if v_sum is distinct from v_total then
    perform app.fail(format('allocation lines add up to %s cents but the total is %s cents', v_sum, v_total));
  end if;
  if exists (select 1 from jsonb_array_elements(p -> 'lines') x
              where (x ->> 'amount_cents')::bigint is null or (x ->> 'amount_cents')::bigint = 0
                 or sign((x ->> 'amount_cents')::bigint) <> sign(v_total)) then
    perform app.fail('every line must be non-zero and have the same sign as the total (refund lines are negative)');
  end if;

  -- Replacement (correction): void the old record in the same atomic step.
  if v_old is not null then
    if nullif(trim(p ->> 'reason'), '') is null then perform app.fail('a reason is required for a correction'); end if;
    perform app.set_reason(p ->> 'reason');
    update public.transactions
       set status = 'void', void_reason = 'replaced: ' || (p ->> 'reason'), voided_by = auth.uid(), voided_at = now()
     where id = v_old and status = 'active';
    if not found then perform app.fail('the record being corrected is not active'); end if;
  end if;

  select approval_scope into v_scope from public.family_settings;
  v_needs := v_scope = 'all_expenses' or v_payer = 'parents'
             or exists (select 1 from jsonb_array_elements(p -> 'lines') x where x ->> 'bearer' = 'parents');
  v_approval := case when not v_needs then 'not_required'
                     when app.is_parent() then 'approved'      -- a parent entering it is that parent's approval
                     else 'pending' end;

  insert into public.transactions (idempotency_key, txn_date, merchant, description, payment_method_id, account_id, payer,
                                   total_cents, notes, replaces_id, approval, approved_by, approved_at, created_by)
  values (v_key, (p ->> 'txn_date')::date, trim(p ->> 'merchant'), p ->> 'description', (p ->> 'payment_method_id')::bigint,
          v_acct, v_payer, v_total, p ->> 'notes', v_old, v_approval,
          case when v_approval = 'approved' then auth.uid() end,
          case when v_approval = 'approved' then now() end, auth.uid())
  returning id into v_id;

  for r in select x, n from jsonb_array_elements(p -> 'lines') with ordinality e(x, n) loop
    if (r.x ->> 'category_id') is null
       or not exists (select 1 from public.categories c where c.id = (r.x ->> 'category_id')::bigint and c.active) then
      perform app.fail('each line needs an active category');
    end if;
    if (r.x ->> 'fund_id') is not null
       and not exists (select 1 from public.funds f where f.id = (r.x ->> 'fund_id')::bigint and f.status = 'open') then
      perform app.fail('fund not found or closed');
    end if;
    insert into public.allocation_lines (transaction_id, line_no, description, amount_cents, bearer, friend_id, category_id, fund_id)
    values (v_id, r.n, r.x ->> 'description', (r.x ->> 'amount_cents')::bigint, (r.x ->> 'bearer')::public.bearer,
            (r.x ->> 'friend_id')::bigint, (r.x ->> 'category_id')::bigint, (r.x ->> 'fund_id')::bigint);
  end loop;

  -- A fund can never go below zero: spend beyond the reserve must be put on another line (spec §11).
  if exists (select 1 from public.allocation_lines l where l.transaction_id = v_id and l.fund_id is not null
              and app.fund_balance(l.fund_id) < 0) then
    perform app.fail('this purchase is more than the fund holds; put the excess on a separate line');
  end if;
  return v_id;
end
$$;

create or replace function public.void_transaction(p_id uuid, p_reason text) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_member();
  if nullif(trim(p_reason), '') is null then perform app.fail('a reason is required'); end if;
  perform app.set_reason(p_reason);
  update public.transactions set status = 'void', void_reason = p_reason, voided_by = auth.uid(), voided_at = now()
   where id = p_id and status = 'active';
  if not found then perform app.fail('record not found or already void'); end if;
  -- Voiding a refund could push a fund negative; refuse that.
  if exists (select 1 from public.allocation_lines l where l.transaction_id = p_id and l.fund_id is not null
              and app.fund_balance(l.fund_id) < 0) then
    perform app.fail('voiding this would make a fund negative');
  end if;
end
$$;

create or replace function public.approve_transactions(p_ids uuid[]) returns int
  language plpgsql security definer set search_path = '' as
$$
declare n int;
begin
  perform app.require_parent();
  perform app.set_reason('approved');
  update public.transactions
     set approval = 'approved', approved_by = auth.uid(), approved_at = now(), rejection_reason = null
   where id = any (p_ids) and status = 'active' and approval in ('pending', 'rejected');
  get diagnostics n = row_count;
  return n;
end
$$;

create or replace function public.reject_transaction(p_id uuid, p_reason text) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_parent();
  if nullif(trim(p_reason), '') is null then perform app.fail('a reason is required'); end if;
  perform app.set_reason(p_reason);
  update public.transactions
     set approval = 'rejected', rejection_reason = p_reason, approved_by = auth.uid(), approved_at = now()
   where id = p_id and status = 'active' and approval = 'pending';
  if not found then perform app.fail('only a pending expense can be rejected; correct an approved one instead'); end if;
end
$$;

-- ===================================================================== family opening balances / adjustments
create or replace function public.record_family_entry(p_date date, p_direction text, p_kind text, p_amount bigint, p_reason text)
  returns uuid
  language plpgsql security definer set search_path = '' as
$$
declare v_id uuid; v_par boolean := app.is_parent();
begin
  perform app.require_member();
  perform app.set_reason(p_reason);
  insert into public.family_entries (entry_date, direction, kind, amount_cents, reason, approval, approved_by, approved_at, created_by)
  values (p_date, p_direction, p_kind, p_amount, p_reason,
          case when v_par then 'approved' else 'pending' end::public.approval_status,
          case when v_par then auth.uid() end, case when v_par then now() end, auth.uid())
  returning id into v_id;
  return v_id;
end
$$;

create or replace function public.approve_family_entry(p_id uuid) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_parent();
  update public.family_entries set approval = 'approved', approved_by = auth.uid(), approved_at = now()
   where id = p_id and status = 'active' and approval in ('pending', 'rejected');
  if not found then perform app.fail('entry not found or not awaiting approval'); end if;
end
$$;

create or replace function public.void_family_entry(p_id uuid, p_reason text) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_member();
  if nullif(trim(p_reason), '') is null then perform app.fail('a reason is required'); end if;
  perform app.set_reason(p_reason);
  update public.family_entries set status = 'void', void_reason = p_reason, voided_by = auth.uid(), voided_at = now()
   where id = p_id and status = 'active';
  if not found then perform app.fail('entry not found or already void'); end if;
end
$$;

-- ===================================================================== income
-- p: {idempotency_key, income_date, source, pay_period?, description?, gross_cents, family_deduction_cents?,
--     received_on?, account_id?, notes?}
create or replace function public.record_income(p jsonb) returns uuid
  language plpgsql security definer set search_path = '' as
$$
declare v_id uuid; v_key uuid := (p ->> 'idempotency_key')::uuid; v_ded bigint := coalesce((p ->> 'family_deduction_cents')::bigint, 0);
begin
  perform app.require_member();
  if v_key is null then perform app.fail('idempotency_key is required'); end if;
  select id into v_id from public.income where idempotency_key = v_key;
  if v_id is not null then return v_id; end if;
  if (p ->> 'source') = 'employment' and exists (
       select 1 from public.income where source = 'employment' and status = 'active'
          and lower(trim(pay_period)) = lower(trim(p ->> 'pay_period'))) then
    perform app.fail('employment income for this pay period is already recorded');
  end if;
  insert into public.income (idempotency_key, income_date, source, pay_period, description, gross_cents,
                             family_deduction_cents, net_received_cents, received_on, account_id, notes, created_by)
  values (v_key, (p ->> 'income_date')::date, p ->> 'source', nullif(trim(p ->> 'pay_period'), ''), p ->> 'description',
          (p ->> 'gross_cents')::bigint, v_ded, (p ->> 'gross_cents')::bigint - v_ded,
          (p ->> 'received_on')::date, (p ->> 'account_id')::bigint, p ->> 'notes', auth.uid())
  returning id into v_id;
  return v_id;
end
$$;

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
  perform app.set_reason(p_reason);
  update public.income set status = 'void', void_reason = p_reason, voided_by = auth.uid(), voided_at = now()
   where id = p_id and status = 'active';
  if not found then perform app.fail('income not found or already void'); end if;
end
$$;

-- ===================================================================== friend repayments, forgiveness, opening balances
create or replace function public.record_friend_event(p jsonb) returns uuid
  language plpgsql security definer set search_path = '' as
$$
declare v_id uuid; v_key uuid := (p ->> 'idempotency_key')::uuid; v_friend bigint := (p ->> 'friend_id')::bigint;
        v_kind text := p ->> 'kind'; v_amt bigint := (p ->> 'amount_cents')::bigint;
begin
  perform app.require_member();
  if v_key is null then perform app.fail('idempotency_key is required'); end if;
  select id into v_id from public.friend_events where idempotency_key = v_key;
  if v_id is not null then return v_id; end if;
  if v_kind = 'forgiveness' and (p ->> 'category_id') is null then perform app.fail('forgiveness needs a category'); end if;
  if v_kind in ('repayment', 'forgiveness') and v_amt > app.friend_outstanding(v_friend) then
    perform app.fail(format('more than this friend owes (%s cents outstanding)', app.friend_outstanding(v_friend)));
  end if;
  insert into public.friend_events (idempotency_key, friend_id, event_date, kind, amount_cents, category_id, transaction_id, notes, created_by)
  values (v_key, v_friend, (p ->> 'event_date')::date, v_kind, v_amt, (p ->> 'category_id')::bigint,
          (p ->> 'transaction_id')::uuid, p ->> 'notes', auth.uid())
  returning id into v_id;
  return v_id;
end
$$;

create or replace function public.void_friend_event(p_id uuid, p_reason text) returns void
  language plpgsql security definer set search_path = '' as
$$
declare v_friend bigint;
begin
  perform app.require_member();
  if nullif(trim(p_reason), '') is null then perform app.fail('a reason is required'); end if;
  perform app.set_reason(p_reason);
  update public.friend_events set status = 'void', void_reason = p_reason, voided_by = auth.uid(), voided_at = now()
   where id = p_id and status = 'active' returning friend_id into v_friend;
  if not found then perform app.fail('record not found or already void'); end if;
  if app.friend_outstanding(v_friend) < 0 then perform app.fail('voiding this would leave the friend overpaid'); end if;
end
$$;

-- ===================================================================== budgets (Levi only: parents cannot alter Levi's budget, spec §5)
create or replace function public.set_monthly_budget(p_month date, p_amount bigint, p_prorate_from date default null) returns void
  language plpgsql security definer set search_path = '' as
$$
declare m date := app.month_start(p_month);
begin
  perform app.require_levi();
  if app.month_closed(m) then perform app.fail('this month is closed'); end if;
  insert into public.monthly_budgets (month, amount_cents, prorate_from, set_by)
  values (m, p_amount, p_prorate_from, auth.uid())
  on conflict (month) do update set amount_cents = excluded.amount_cents, prorate_from = excluded.prorate_from, set_by = excluded.set_by;
end
$$;

create or replace function public.add_budget_adjustment(p_month date, p_amount bigint, p_reason text, p_income uuid default null)
  returns uuid
  language plpgsql security definer set search_path = '' as
$$
declare v_id uuid;
begin
  perform app.require_levi();
  if app.month_closed(p_month) then perform app.fail('this month is closed'); end if;
  insert into public.budget_adjustments (month, amount_cents, reason, income_id, created_by)
  values (app.month_start(p_month), p_amount, p_reason, p_income, auth.uid()) returning id into v_id;
  perform app.check_income_allocation(p_income);
  return v_id;
end
$$;

-- Savings percentage changes are effective-dated and cannot be backdated, so past targets never change (spec §10).
create or replace function public.set_savings_rate(p_effective_from date, p_rate_bp int) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_levi();
  if p_effective_from < app.today() then perform app.fail('a new savings rate cannot start in the past'); end if;
  insert into public.savings_target_rates (effective_from, rate_bp, set_by) values (p_effective_from, p_rate_bp, auth.uid());
end
$$;

-- ===================================================================== planned spending funds (Levi)
create or replace function public.create_fund(p_name text, p_description text default null, p_target bigint default null,
                                              p_target_date date default null, p_starting bigint default 0,
                                              p_start_date date default null) returns bigint
  language plpgsql security definer set search_path = '' as
$$
declare i bigint;
begin
  perform app.require_levi();
  insert into public.funds (name, description, target_cents, target_date) values (trim(p_name), p_description, p_target, p_target_date)
  returning id into i;
  if coalesce(p_starting, 0) <> 0 then
    if p_starting < 0 then perform app.fail('starting balance cannot be negative'); end if;
    insert into public.fund_movements (fund_id, move_date, kind, amount_cents, from_budget, notes, created_by)
    values (i, coalesce(p_start_date, app.today()), 'opening', p_starting, false, 'starting balance', auth.uid());
  end if;
  return i;
end
$$;

-- Contribution: moves money from unrestricted budget (or from a gift) into the fund. Not an expense (spec §11).
create or replace function public.fund_contribute(p_fund bigint, p_amount bigint, p_date date, p_income uuid default null) returns bigint
  language plpgsql security definer set search_path = '' as
$$
declare i bigint;
begin
  perform app.require_levi();
  if not exists (select 1 from public.funds where id = p_fund and status = 'open') then perform app.fail('fund not found or closed'); end if;
  if p_income is null and app.month_closed(p_date) then perform app.fail('that month is closed'); end if;
  insert into public.fund_movements (fund_id, move_date, kind, amount_cents, from_budget, income_id, created_by)
  values (p_fund, p_date, 'contribution', p_amount, p_income is null, p_income, auth.uid()) returning id into i;
  perform app.check_income_allocation(p_income);
  return i;
end
$$;

-- Release: unused reserve goes back to unrestricted budget.
create or replace function public.fund_release(p_fund bigint, p_amount bigint, p_date date) returns bigint
  language plpgsql security definer set search_path = '' as
$$
declare i bigint;
begin
  perform app.require_levi();
  if p_amount <= 0 then perform app.fail('amount must be positive'); end if;
  if app.month_closed(p_date) then perform app.fail('that month is closed'); end if;
  if p_amount > app.fund_balance(p_fund) then perform app.fail('more than the fund holds'); end if;
  insert into public.fund_movements (fund_id, move_date, kind, amount_cents, from_budget, created_by)
  values (p_fund, p_date, 'release', -p_amount, true, auth.uid()) returning id into i;
  return i;
end
$$;

-- Transfer: fund -> another fund, or fund -> a savings/investment pot.
create or replace function public.fund_transfer(p_fund bigint, p_amount bigint, p_date date,
                                                p_to_fund bigint default null, p_to_pot bigint default null) returns uuid
  language plpgsql security definer set search_path = '' as
$$
declare g uuid := gen_random_uuid();
begin
  perform app.require_levi();
  if (p_to_fund is null) = (p_to_pot is null) then perform app.fail('choose exactly one destination'); end if;
  if p_amount <= 0 then perform app.fail('amount must be positive'); end if;
  if p_amount > app.fund_balance(p_fund) then perform app.fail('more than the fund holds'); end if;
  insert into public.fund_movements (fund_id, move_date, kind, amount_cents, from_budget, transfer_group, created_by)
  values (p_fund, p_date, 'transfer', -p_amount, false, g, auth.uid());
  if p_to_fund is not null then
    if not exists (select 1 from public.funds where id = p_to_fund and status = 'open') then perform app.fail('destination fund not open'); end if;
    insert into public.fund_movements (fund_id, move_date, kind, amount_cents, from_budget, transfer_group, created_by)
    values (p_to_fund, p_date, 'transfer', p_amount, false, g, auth.uid());
  else
    if not exists (select 1 from public.savings_pots where id = p_to_pot and status = 'open') then perform app.fail('destination not open'); end if;
    insert into public.savings_movements (pot_id, move_date, kind, amount_cents, transfer_group, created_by)
    values (p_to_pot, p_date, 'transfer', p_amount, g, auth.uid());
  end if;
  return g;
end
$$;

create or replace function public.close_fund(p_fund bigint) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_levi();
  if app.fund_balance(p_fund) <> 0 then perform app.fail('release or transfer the remaining balance before closing'); end if;
  update public.funds set status = 'closed', closed_at = now() where id = p_fund and status = 'open';
  if not found then perform app.fail('fund not found or already closed'); end if;
end
$$;

create or replace function public.void_fund_movement(p_id bigint, p_reason text) returns void
  language plpgsql security definer set search_path = '' as
$$
declare f bigint; g uuid;
begin
  perform app.require_levi();
  if nullif(trim(p_reason), '') is null then perform app.fail('a reason is required'); end if;
  perform app.set_reason(p_reason);
  select fund_id, transfer_group into f, g from public.fund_movements where id = p_id and status = 'active';
  if f is null then perform app.fail('movement not found or already void'); end if;
  if g is not null then perform app.fail('void a transfer as a whole is not supported yet; record a reverse transfer'); end if;
  update public.fund_movements set status = 'void', void_reason = p_reason, voided_by = auth.uid(), voided_at = now() where id = p_id;
  if app.fund_balance(f) < 0 then perform app.fail('voiding this would make the fund negative'); end if;
end
$$;

-- ===================================================================== savings and investments (Levi)
create or replace function public.create_savings_pot(p_kind text, p_name text, p_target bigint default null,
                                                     p_target_date date default null, p_opening bigint default 0,
                                                     p_opening_date date default null) returns bigint
  language plpgsql security definer set search_path = '' as
$$
declare i bigint;
begin
  perform app.require_levi();
  insert into public.savings_pots (kind, name, target_cents, target_date) values (p_kind, trim(p_name), p_target, p_target_date)
  returning id into i;
  if coalesce(p_opening, 0) <> 0 then
    if p_opening < 0 then perform app.fail('opening balance cannot be negative'); end if;
    insert into public.savings_movements (pot_id, move_date, kind, amount_cents, notes, created_by)
    values (i, coalesce(p_opening_date, app.today()), 'opening', p_opening, 'opening balance', auth.uid());
  end if;
  return i;
end
$$;

-- kind: contribution | withdrawal | adjustment. Amount is always entered positive except adjustments (signed).
-- from_budget: the money came out of (or a withdrawal goes back into) Levi's unrestricted monthly budget.
create or replace function public.savings_move(p_pot bigint, p_kind text, p_amount bigint, p_date date,
                                               p_from_budget boolean default false, p_income uuid default null,
                                               p_notes text default null) returns bigint
  language plpgsql security definer set search_path = '' as
$$
declare i bigint; v bigint;
begin
  perform app.require_levi();
  if not exists (select 1 from public.savings_pots where id = p_pot and status = 'open') then perform app.fail('not found or closed'); end if;
  if p_kind not in ('contribution', 'withdrawal', 'adjustment') then perform app.fail('unknown kind'); end if;
  if p_kind <> 'adjustment' and p_amount <= 0 then perform app.fail('amount must be positive'); end if;
  if p_from_budget and app.month_closed(p_date) then perform app.fail('that month is closed'); end if;
  v := case p_kind when 'withdrawal' then -p_amount else p_amount end;
  if v < 0 and -v > app.pot_balance(p_pot) then perform app.fail('more than the balance'); end if;
  insert into public.savings_movements (pot_id, move_date, kind, amount_cents, from_budget, income_id, notes, created_by)
  values (p_pot, p_date, p_kind, v, coalesce(p_from_budget, false) and p_kind <> 'adjustment', p_income, p_notes, auth.uid())
  returning id into i;
  perform app.check_income_allocation(p_income);
  return i;
end
$$;

create or replace function public.savings_transfer(p_from bigint, p_to bigint, p_amount bigint, p_date date) returns uuid
  language plpgsql security definer set search_path = '' as
$$
declare g uuid := gen_random_uuid();
begin
  perform app.require_levi();
  if p_amount <= 0 or p_from = p_to then perform app.fail('invalid transfer'); end if;
  if p_amount > app.pot_balance(p_from) then perform app.fail('more than the balance'); end if;
  if not exists (select 1 from public.savings_pots where id = p_to and status = 'open') then perform app.fail('destination not open'); end if;
  insert into public.savings_movements (pot_id, move_date, kind, amount_cents, transfer_group, created_by)
  values (p_from, p_date, 'transfer', -p_amount, g, auth.uid()), (p_to, p_date, 'transfer', p_amount, g, auth.uid());
  return g;
end
$$;

create or replace function public.void_savings_movement(p_id bigint, p_reason text) returns void
  language plpgsql security definer set search_path = '' as
$$
declare pot bigint; g uuid;
begin
  perform app.require_levi();
  if nullif(trim(p_reason), '') is null then perform app.fail('a reason is required'); end if;
  perform app.set_reason(p_reason);
  select pot_id, transfer_group into pot, g from public.savings_movements where id = p_id and status = 'active';
  if pot is null then perform app.fail('movement not found or already void'); end if;
  if g is not null then perform app.fail('void a transfer as a whole is not supported yet; record a reverse transfer'); end if;
  update public.savings_movements set status = 'void', void_reason = p_reason, voided_by = auth.uid(), voided_at = now() where id = p_id;
  if app.pot_balance(pot) < 0 then perform app.fail('voiding this would make the balance negative'); end if;
end
$$;

-- ===================================================================== optional actual account balances (spec §10)
create or replace function public.record_account_entry(p_account bigint, p_kind text, p_amount bigint, p_date date, p_notes text default null)
  returns bigint
  language plpgsql security definer set search_path = '' as
$$
declare i bigint;
begin
  perform app.require_member();
  if not exists (select 1 from public.payment_accounts where id = p_account and kind in ('levi_debit', 'levi_cash')) then
    perform app.fail('balances are tracked only for Levi''s own debit and cash accounts');
  end if;
  insert into public.account_entries (account_id, entry_date, kind, amount_cents, notes, created_by)
  values (p_account, p_date, p_kind,
          case when p_kind = 'withdrawal' then -abs(p_amount) when p_kind in ('opening', 'deposit') then abs(p_amount) else p_amount end,
          p_notes, auth.uid())
  returning id into i;
  return i;
end
$$;

-- ===================================================================== read-side calculations (run with the caller's rights)
-- Family obligations (FINANCIAL_MODEL §5). Settlement arrives in Phase 4; until then "unsettled" = all.
create or replace function public.family_balances()
  returns table (levi_owes_parents_approved bigint, parents_owe_levi_approved bigint,
                 levi_owes_parents_pending bigint, parents_owe_levi_pending bigint,
                 levi_owes_parents_rejected bigint, parents_owe_levi_rejected bigint,
                 net_cents bigint, net_direction text)
  language sql stable security invoker set search_path = '' as
$$
  with s as (
    select coalesce(sum(amount_cents) filter (where effect = 'levi_owes_parents' and approval = 'approved'), 0) lo_a,
           coalesce(sum(amount_cents) filter (where effect = 'parents_owe_levi' and approval = 'approved'), 0) po_a,
           coalesce(sum(amount_cents) filter (where effect = 'levi_owes_parents' and approval = 'pending'), 0) lo_p,
           coalesce(sum(amount_cents) filter (where effect = 'parents_owe_levi' and approval = 'pending'), 0) po_p,
           coalesce(sum(amount_cents) filter (where effect = 'levi_owes_parents' and approval = 'rejected'), 0) lo_r,
           coalesce(sum(amount_cents) filter (where effect = 'parents_owe_levi' and approval = 'rejected'), 0) po_r
      from public.ledger_effects
     where effect in ('levi_owes_parents', 'parents_owe_levi'))
  select lo_a, po_a, lo_p, po_p, lo_r, po_r, abs(lo_a - po_a),
         case when lo_a > po_a then 'levi_owes_parents' when po_a > lo_a then 'parents_owe_levi' else 'even' end
    from s
$$;

-- Friend receivables: never netted against family balances (spec §6).
create or replace function public.friend_balances()
  returns table (friend_id bigint, name text, owed_approved bigint, owed_pending bigint, repaid bigint, forgiven bigint,
                 outstanding bigint)
  language sql stable security invoker set search_path = '' as
$$
  select f.id, f.name,
         coalesce(sum(e.amount_cents) filter (where e.effect = 'friend_owes_levi' and e.approval in ('approved', 'not_required')), 0),
         coalesce(sum(e.amount_cents) filter (where e.effect = 'friend_owes_levi' and e.approval = 'pending'), 0),
         coalesce(sum(e.amount_cents) filter (where e.effect = 'friend_repaid'), 0),
         coalesce(sum(e.amount_cents) filter (where e.effect = 'friend_forgiven'), 0),
         coalesce(sum(case e.effect when 'friend_owes_levi' then e.amount_cents else -e.amount_cents end)
                  filter (where e.approval <> 'rejected'), 0)
    from public.friends f
    left join public.ledger_effects e on e.friend_id = f.id
          and e.effect in ('friend_owes_levi', 'friend_repaid', 'friend_forgiven')
   group by f.id, f.name
$$;

create or replace function public.fund_balances()
  returns table (fund_id bigint, name text, status text, target_cents bigint, contributed bigint, spent bigint,
                 balance bigint, remaining_to_target bigint)
  language sql stable security invoker set search_path = '' as
$$
  select f.id, f.name, f.status, f.target_cents,
         coalesce((select sum(m.amount_cents) from public.fund_movements m where m.fund_id = f.id and m.status = 'active'
                    and m.kind in ('opening', 'contribution')), 0),
         coalesce((select sum(l.amount_cents) from public.allocation_lines l join public.transactions t on t.id = l.transaction_id
                    where l.fund_id = f.id and t.status = 'active'), 0),
         app.fund_balance(f.id),
         case when f.target_cents is null then null else greatest(0, f.target_cents - app.fund_balance(f.id)) end
    from public.funds f
   where app.is_member()
$$;

create or replace function public.savings_balances()
  returns table (pot_id bigint, kind text, name text, target_cents bigint, balance bigint, remaining_to_target bigint)
  language sql stable security invoker set search_path = '' as
$$
  select p.id, p.kind, p.name, p.target_cents, app.pot_balance(p.id),
         case when p.target_cents is null then null else greatest(0, p.target_cents - app.pot_balance(p.id)) end
    from public.savings_pots p
   where app.is_member()
$$;

-- Savings target versus actual (FINANCIAL_MODEL §6, §9). Target = rate in effect on each employment income date,
-- applied to compensation before family deduction, rounded half-up. Gifts are excluded.
create or replace function public.savings_progress(p_from date, p_to date)
  returns table (employment_gross bigint, target_cents bigint, actual_cents bigint, remaining_cents bigint)
  language sql stable security invoker set search_path = '' as
$$
  with inc as (
    select i.gross_cents,
           app.div_round(i.gross_cents * (select r.rate_bp from public.savings_target_rates r
                                           where r.effective_from <= i.income_date order by r.effective_from desc limit 1), 10000) tgt
      from public.income i
     where i.source = 'employment' and i.status = 'active' and i.income_date between p_from and p_to),
  act as (
    select coalesce(sum(m.amount_cents), 0) a
      from public.savings_movements m join public.savings_pots p on p.id = m.pot_id
     where m.status = 'active' and m.move_date between p_from and p_to
       and m.kind in ('contribution', 'withdrawal', 'transfer')
       and (p.kind = 'savings' or coalesce((select s.investments_count_toward_target from public.family_settings s), false)))
  select coalesce(sum(gross_cents), 0)::bigint, coalesce(sum(tgt), 0)::bigint, (select a from act)::bigint,
         greatest(0, coalesce(sum(tgt), 0) - (select a from act))::bigint
    from inc
   where app.is_member()
$$;

-- Monthly budget and weekly allowance (FINANCIAL_MODEL §7).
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
  select coalesce(sum(l.amount_cents) filter (where l.bearer in ('levi', 'friend_treated') and l.fund_id is null), 0),
         coalesce(sum(l.amount_cents) filter (where l.bearer in ('levi', 'friend_treated') and l.fund_id is null
                                                and t.approval in ('pending', 'rejected')), 0),
         coalesce(sum(l.amount_cents) filter (where l.bearer = 'friend_repay'), 0)
    into v_spent, v_pend, v_front
    from public.transactions t join public.allocation_lines l on l.transaction_id = t.id
   where t.status = 'active' and t.txn_date between m0 and m1;
  v_rep := coalesce((select sum(e.amount_cents) from public.friend_events e
                      where e.kind = 'repayment' and e.status = 'active' and e.event_date between m0 and m1), 0);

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

-- Would this purchase cross a warning line? Informational only (spec §9).
create or replace function public.budget_check_purchase(p_date date, p_levi_cost bigint)
  returns table (warning_level_now int, warning_level_after int, exceeds_budget boolean, available_after bigint)
  language plpgsql stable security invoker set search_path = '' as
$$
declare s record; u bigint; lvl int;
begin
  select * into s from public.budget_status(p_date, p_date);
  if not found then return; end if;
  u := s.used + p_levi_cost;
  lvl := case when u <= 0 then 0 when s.spendable <= 0 or u >= s.spendable then 100
              when u * 100 >= s.spendable * 90 then 90 when u * 100 >= s.spendable * 75 then 75 else 0 end;
  return query select s.warning_level, lvl, (s.spendable - u) < 0, s.spendable - u;
end
$$;

-- Optional actual balances of Levi's own accounts: entries + income received - purchases paid from them.
create or replace function public.account_balances()
  returns table (account_id bigint, label text, kind public.payment_kind, balance bigint)
  language sql stable security invoker set search_path = '' as
$$
  select a.id, a.label, a.kind,
         coalesce((select sum(e.amount_cents) from public.account_entries e where e.account_id = a.id and e.status = 'active'), 0)
       + coalesce((select sum(i.net_received_cents) from public.income i where i.account_id = a.id and i.status = 'active'), 0)
       - coalesce((select sum(t.total_cents) from public.transactions t where t.account_id = a.id and t.status = 'active'), 0)
    from public.payment_accounts a
   where a.kind in ('levi_debit', 'levi_cash') and app.is_member()
$$;

-- ===================================================================== month end (Levi chooses; nothing automatic)
-- p_choices: [{"type": "savings"|"fund", "id": 3, "amount_cents": 5000}, ...]. Carryforward is what is left for next month.
-- A deficit (negative available) is always carried forward so overspending is never forgotten.
create or replace function public.close_month(p_month date, p_carryforward bigint, p_choices jsonb default '[]'::jsonb) returns void
  language plpgsql security definer set search_path = '' as
$$
declare
  m0 date := app.month_start(p_month); m1 date := app.month_end(p_month);
  s record; c record; v_total bigint := 0;
begin
  perform app.require_levi();
  if app.today() < m1 then perform app.fail('a month can be closed from its last day onward'); end if;
  if app.month_closed(m0) then perform app.fail('this month is already closed'); end if;
  if exists (select 1 from public.month_closes where month > m0) then perform app.fail('a later month is already closed'); end if;
  select * into s from public.budget_status(m0, m1);
  if s.available < 0 then
    if p_carryforward <> s.available or jsonb_array_length(coalesce(p_choices, '[]')) > 0 then
      perform app.fail(format('the month ended %s cents over budget; that deficit carries forward', -s.available));
    end if;
  else
    if p_carryforward < 0 then perform app.fail('carryforward cannot be negative'); end if;
    v_total := p_carryforward + coalesce((select sum((x ->> 'amount_cents')::bigint) from jsonb_array_elements(p_choices) x), 0);
    if v_total > s.available then
      perform app.fail(format('choices add up to %s cents but only %s cents are left', v_total, s.available));
    end if;
  end if;
  insert into public.month_closes (month, carryforward_cents, closed_by) values (m0, p_carryforward, auth.uid());
  for c in select (x ->> 'type') t, (x ->> 'id')::bigint i, (x ->> 'amount_cents')::bigint a from jsonb_array_elements(p_choices) x loop
    if c.a is null or c.a <= 0 then perform app.fail('each choice needs a positive amount'); end if;
    if c.t = 'fund' then
      if not exists (select 1 from public.funds where id = c.i and status = 'open') then perform app.fail('fund not open'); end if;
      insert into public.fund_movements (fund_id, move_date, kind, amount_cents, from_budget, month_close, created_by)
      values (c.i, m1, 'contribution', c.a, true, m0, auth.uid());
    elsif c.t = 'savings' then
      if not exists (select 1 from public.savings_pots where id = c.i and status = 'open') then perform app.fail('savings not open'); end if;
      insert into public.savings_movements (pot_id, move_date, kind, amount_cents, from_budget, month_close, created_by)
      values (c.i, m1, 'contribution', c.a, true, m0, auth.uid());
    else
      perform app.fail('choice type must be savings or fund');
    end if;
  end loop;
end
$$;

-- ===================================================================== grants
revoke all on all functions in schema app from public;
grant execute on all functions in schema app to authenticated;
do $$
declare f text;
begin
  for f in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in (
              'split_by_weights','split_equal','split_percent','split_receipt',
              'add_category','rename_category','set_category_active','set_category_coverage','set_approval_scope','set_finance_options',
              'add_payment_account','add_payment_method','map_payment_method','add_friend',
              'post_expense','void_transaction','approve_transactions','reject_transaction',
              'record_family_entry','approve_family_entry','void_family_entry',
              'record_income','void_income','record_friend_event','void_friend_event',
              'set_monthly_budget','add_budget_adjustment','set_savings_rate',
              'create_fund','fund_contribute','fund_release','fund_transfer','close_fund','void_fund_movement',
              'create_savings_pot','savings_move','savings_transfer','void_savings_movement','record_account_entry',
              'family_balances','friend_balances','fund_balances','savings_balances','savings_progress',
              'budget_status','budget_check_purchase','account_balances','close_month') loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- app.protect is a one-time setup helper; nobody needs it at run time.
revoke all on function app.protect(regclass, text[], boolean) from authenticated, public;
