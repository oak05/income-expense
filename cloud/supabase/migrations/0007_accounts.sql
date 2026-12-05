-- Accounts (cash, bank, credit card, e-wallet …) and transfers between them.
-- Every transaction belongs to one account. A transfer moves money between two of the user's accounts and is
-- neither income nor expense, so month and year totals are unchanged by it.

create table public.accounts (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 50),
  kind text not null default 'other' check (kind in ('cash', 'bank', 'savings', 'credit', 'ewallet', 'investment', 'other')),
  color text not null default '#5B8DB8' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  opening_balance numeric(14, 2) not null default 0 check (abs(opening_balance) <= 9999999999.99),
  archived boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (user_id, name),
  unique (id, user_id)
);

create table public.transfers (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  from_account_id bigint not null,
  to_account_id bigint not null,
  amount numeric(14, 2) not null check (amount > 0 and amount <= 9999999999.99),
  date date not null,
  note text not null default '' check (char_length(note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (from_account_id <> to_account_id),
  unique (id, user_id),
  foreign key (from_account_id, user_id) references public.accounts (id, user_id),
  foreign key (to_account_id, user_id) references public.accounts (id, user_id)
);
create index transfers_user_date on public.transfers (user_id, date);

alter table public.accounts enable row level security;
alter table public.transfers enable row level security;
create policy accounts_select on public.accounts for select to authenticated using (user_id = (select auth.uid()));
create policy accounts_insert on public.accounts for insert to authenticated with check (user_id = (select auth.uid()));
create policy accounts_update on public.accounts for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy accounts_delete on public.accounts for delete to authenticated using (user_id = (select auth.uid()));
create policy transfers_select on public.transfers for select to authenticated using (user_id = (select auth.uid()));
create policy transfers_insert on public.transfers for insert to authenticated with check (user_id = (select auth.uid()));
create policy transfers_update on public.transfers for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy transfers_delete on public.transfers for delete to authenticated using (user_id = (select auth.uid()));
revoke all on public.accounts, public.transfers from anon, public;
grant select, insert, update, delete on public.accounts, public.transfers to authenticated;

/* ------------------------------------------------------------------ existing books get a "เงินสด" account */

insert into public.accounts (user_id, name, kind, color, sort_order)
select u.id, 'เงินสด', 'cash', '#2F8F5B', 0 from auth.users u;

alter table public.transactions add column account_id bigint;
update public.transactions t set account_id = a.id from public.accounts a where a.user_id = t.user_id;

/** A transaction saved without an account goes to the user's first open account (older code paths, CSV import). */
create function private.default_account() returns trigger language plpgsql as $$
begin
  if new.account_id is null then
    select id into new.account_id from public.accounts
    where user_id = new.user_id and not archived order by sort_order, id limit 1;
    if new.account_id is null then
      select id into new.account_id from public.accounts where user_id = new.user_id order by sort_order, id limit 1;
    end if;
  end if;
  return new;
end;
$$;
create trigger transactions_default_account before insert on public.transactions
  for each row execute function private.default_account();

alter table public.transactions alter column account_id set not null;
alter table public.transactions add foreign key (account_id, user_id) references public.accounts (id, user_id);
create index transactions_user_account on public.transactions (user_id, account_id);

/* ------------------------------------------------------------------ new users */

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.categories (user_id, name, type, color, sort_order)
  select new.id, d.name, d.type, d.color, d.ord
  from (values
    (0, 'อาหารและเครื่องดื่ม', 'expense', '#E07A3F'), (1, 'เดินทาง', 'expense', '#3A86C8'),
    (2, 'ที่พัก / ค่าเช่า', 'expense', '#7B61C9'), (3, 'ค่าน้ำ ค่าไฟ ค่าเน็ต', 'expense', '#D4A72C'),
    (4, 'ช้อปปิ้ง', 'expense', '#D2588E'), (5, 'สุขภาพ', 'expense', '#2E9E83'), (6, 'บันเทิง', 'expense', '#C8463D'),
    (7, 'การศึกษา', 'expense', '#4F5BD5'), (8, 'อื่นๆ', 'expense', '#7A8290'),
    (9, 'เงินเดือน', 'income', '#2F8F5B'), (10, 'งานฟรีแลนซ์', 'income', '#1F8A8A'), (11, 'โบนัส', 'income', '#7FA33A'),
    (12, 'ขายของ', 'income', '#3E9E3E'), (13, 'ดอกเบี้ย / เงินปันผล', 'income', '#4C7A5A'), (14, 'อื่นๆ', 'income', '#7A8290')
  ) as d (ord, name, type, color)
  order by d.ord;
  insert into public.accounts (user_id, name, kind, color, sort_order) values (new.id, 'เงินสด', 'cash', '#2F8F5B', 0);
  return new;
end;
$$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

/* ------------------------------------------------------------------ helpers */

create function private.v_account_kind(v jsonb) returns text language plpgsql immutable as $$
declare
  s text := coalesce(nullif(private.str(v), ''), 'other');
begin
  if s not in ('cash', 'bank', 'savings', 'credit', 'ewallet', 'investment', 'other') then
    perform private.fail(422, 'ข้อมูลไม่ถูกต้อง: ประเภทบัญชี');
  end if;
  return s;
end;
$$;

create function private.v_account_name(v jsonb) returns text language plpgsql immutable as $$
declare
  s text := private.v_text(v, 50, 'ชื่อบัญชี');
begin
  if s = '' then
    perform private.fail(422, 'ข้อมูลไม่ถูกต้อง: ชื่อบัญชี');
  end if;
  return s;
end;
$$;

/** Opening balance: '' = 0; may be negative (a credit card that already owes money). */
create function private.v_signed_amount(v jsonb, label text) returns numeric language plpgsql immutable as $$
declare
  s text := private.str(v);
  neg boolean := left(s, 1) = '-';
  a numeric;
begin
  if s = '' then
    return 0;
  end if;
  a := private.parse_amount(case when neg then substr(s, 2) else s end);
  if a is null or a > 9999999999.99 then
    perform private.fail(422, 'ข้อมูลไม่ถูกต้อง: ' || label);
  end if;
  return case when neg then -a else a end;
end;
$$;

/** The account exists for this user; with must_be_open, it is not archived. */
create function private.check_account(v_id bigint, must_be_open boolean default true) returns void
language plpgsql stable as $$
declare
  a public.accounts;
begin
  select * into a from public.accounts where id = v_id;
  if not found then
    perform private.fail(400, 'ไม่พบบัญชีนี้');
  end if;
  if must_be_open and a.archived then
    perform private.fail(400, 'บัญชี "' || a.name || '" ถูกปิดไว้แล้ว');
  end if;
end;
$$;

/** p.<key> as an account id, or NULL when left out / empty. */
create function private.opt_account(p jsonb, key text default 'account_id') returns bigint language plpgsql immutable as $$
begin
  if private.str(p -> key) in ('', '0', 'null') then
    return null;
  end if;
  return private.v_id(p -> key, 'บัญชี');
end;
$$;

/** Money in an account up to and including `upto` (NULL = everything), opening balance included. */
create function private.account_balance(v_id bigint, upto date default null) returns numeric language sql stable as $$
  select a.opening_balance
    + coalesce((select sum(case when t.type = 'income' then t.amount else -t.amount end) from public.transactions t
                where t.account_id = a.id and (upto is null or t.date <= upto)), 0)
    + coalesce((select sum(x.amount) from public.transfers x where x.to_account_id = a.id and (upto is null or x.date <= upto)), 0)
    - coalesce((select sum(x.amount) from public.transfers x where x.from_account_id = a.id and (upto is null or x.date <= upto)), 0)
  from public.accounts a where a.id = v_id
$$;

create or replace function private.tx_json(t public.transactions) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'id', t.id, 'type', t.type, 'amount', t.amount, 'category_id', t.category_id,
    'category_name', coalesce(c.name, '(ไม่มีหมวด)'), 'category_color', coalesce(c.color, '#7A8290'),
    'account_id', t.account_id, 'account_name', coalesce(a.name, ''),
    'date', to_char(t.date, 'YYYY-MM-DD'), 'note', t.note, 'receipt_id', t.receipt_id,
    'created_at', private.stamp(t.created_at), 'updated_at', private.stamp(t.updated_at))
  from (select 1) one
  left join public.categories c on c.id = t.category_id
  left join public.accounts a on a.id = t.account_id
$$;

create function private.transfer_json(x public.transfers) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'id', x.id, 'from_account_id', x.from_account_id, 'from_name', coalesce(f.name, ''),
    'to_account_id', x.to_account_id, 'to_name', coalesce(t.name, ''), 'amount', x.amount,
    'date', to_char(x.date, 'YYYY-MM-DD'), 'note', x.note,
    'created_at', private.stamp(x.created_at), 'updated_at', private.stamp(x.updated_at))
  from (select 1) one
  left join public.accounts f on f.id = x.from_account_id
  left join public.accounts t on t.id = x.to_account_id
$$;

/**
 * Fields a transaction can carry beyond the original five. Called after the row is written by create and update;
 * later migrations replace it to add more fields. p.<field> left out = unchanged.
 */
create function private.tx_set_extras(v_id bigint, p jsonb, is_new boolean) returns void language plpgsql as $$
declare
  v_account bigint := private.opt_account(p);
begin
  if v_account is not null then
    perform private.check_account(v_account, (select account_id from public.transactions where id = v_id) <> v_account);
    update public.transactions set account_id = v_account where id = v_id;
  end if;
end;
$$;

/* ------------------------------------------------------------------ transactions: account aware */

create or replace function public.api_transactions_create(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  v_type text := private.v_type(p -> 'type');
  v_amount numeric := private.v_amount(p -> 'amount');
  v_category bigint := private.v_id(p -> 'category_id', 'หมวดหมู่');
  v_date date := private.v_date(p -> 'date');
  v_note text := private.v_text(p -> 'note', 500, 'หมายเหตุ');
  v_account bigint := private.opt_account(p);
  row transactions;
begin
  perform private.check_category(v_category, v_type);
  if v_account is not null then
    perform private.check_account(v_account);
  end if;
  insert into transactions (type, amount, category_id, date, note, account_id)
  values (v_type, v_amount, v_category, v_date, v_note, v_account) returning * into row;
  perform private.tx_set_extras(row.id, p - 'account_id', true);
  select * into row from transactions where id = row.id;
  return private.tx_json(row);
end;
$$;

create or replace function public.api_transactions_update(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  v_id bigint := private.v_id(p -> 'id');
  v_type text;
  v_amount numeric;
  v_category bigint;
  v_date date;
  v_note text;
  row transactions;
begin
  perform 1 from transactions where id = v_id for update;
  if not found then
    perform private.fail(404, 'ไม่พบรายการ');
  end if;
  v_type := private.v_type(p -> 'type');
  v_amount := private.v_amount(p -> 'amount');
  v_category := private.v_id(p -> 'category_id', 'หมวดหมู่');
  v_date := private.v_date(p -> 'date');
  v_note := private.v_text(p -> 'note', 500, 'หมายเหตุ');
  perform private.check_category(v_category, v_type);
  update transactions
  set type = v_type, amount = v_amount, category_id = v_category, date = v_date, note = v_note, updated_at = now()
  where id = v_id;
  perform private.tx_set_extras(v_id, p, false);
  select * into row from transactions where id = v_id;
  return private.tx_json(row);
end;
$$;

/* ------------------------------------------------------------------ accounts */

create function private.account_json(a public.accounts) returns jsonb language sql stable as $$
  select jsonb_build_object('id', a.id, 'name', a.name, 'kind', a.kind, 'color', a.color,
    'opening_balance', a.opening_balance, 'archived', a.archived, 'sort_order', a.sort_order,
    'balance', private.account_balance(a.id),
    'tx_count', (select count(*) from public.transactions t where t.account_id = a.id)
      + (select count(*) from public.transfers x where x.from_account_id = a.id or x.to_account_id = a.id))
$$;

create function public.api_accounts_list(p jsonb default '{}') returns jsonb
language sql stable security invoker set search_path = public, private as $$
  select coalesce(jsonb_agg(private.account_json(a) order by a.archived, a.sort_order, a.id), '[]'::jsonb) from accounts a
$$;

create function public.api_accounts_create(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  v_name text := private.v_account_name(p -> 'name');
  v_kind text := private.v_account_kind(p -> 'kind');
  v_color text := private.v_color(case when private.str(p -> 'color') = '' then '"#5B8DB8"'::jsonb else p -> 'color' end);
  v_opening numeric := private.v_signed_amount(p -> 'opening_balance', 'ยอดตั้งต้น');
  row accounts;
begin
  if exists (select 1 from accounts where name = v_name) then
    perform private.fail(409, 'มีบัญชี "' || v_name || '" อยู่แล้ว');
  end if;
  if (select count(*) from accounts) >= 50 then
    perform private.fail(400, 'มีบัญชีได้ไม่เกิน 50 บัญชี');
  end if;
  insert into accounts (name, kind, color, opening_balance, sort_order)
  values (v_name, v_kind, v_color, v_opening, (select coalesce(max(sort_order), 0) + 1 from accounts))
  returning * into row;
  return private.account_json(row);
end;
$$;

create function public.api_accounts_update(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  v_id bigint := private.v_id(p -> 'id');
  row accounts;
begin
  select * into row from accounts where id = v_id for update;
  if not found then
    perform private.fail(404, 'ไม่พบบัญชี');
  end if;
  if p ? 'name' then
    row.name := private.v_account_name(p -> 'name');
    if exists (select 1 from accounts where id <> v_id and name = row.name) then
      perform private.fail(409, 'มีบัญชี "' || row.name || '" อยู่แล้ว');
    end if;
  end if;
  if p ? 'kind' then row.kind := private.v_account_kind(p -> 'kind'); end if;
  if p ? 'color' then row.color := private.v_color(p -> 'color'); end if;
  if p ? 'opening_balance' then row.opening_balance := private.v_signed_amount(p -> 'opening_balance', 'ยอดตั้งต้น'); end if;
  if p ? 'archived' and jsonb_typeof(p -> 'archived') = 'boolean' then
    row.archived := (p -> 'archived') = 'true'::jsonb;
    if row.archived and not exists (select 1 from accounts where id <> v_id and not archived) then
      perform private.fail(400, 'ต้องมีบัญชีที่ใช้งานอยู่อย่างน้อย 1 บัญชี');
    end if;
  end if;
  update accounts set name = row.name, kind = row.kind, color = row.color, opening_balance = row.opening_balance,
    archived = row.archived where id = v_id;
  return private.account_json(row);
end;
$$;

/** How many rows point at an account (later migrations add their own tables). */
create function private.account_usage(v_id bigint) returns integer language sql stable as $$
  select ((select count(*) from public.transactions where account_id = v_id)
        + (select count(*) from public.transfers where from_account_id = v_id or to_account_id = v_id))::integer
$$;

/** Moves everything from one account to another before the first is deleted (later migrations extend it). */
create function private.account_move(v_from bigint, v_to bigint) returns void language plpgsql as $$
begin
  update public.transactions set account_id = v_to, updated_at = now() where account_id = v_from;
  -- a transfer between the two accounts would become a transfer to itself: it no longer moves money, drop it
  delete from public.transfers where (from_account_id = v_from and to_account_id = v_to)
                                  or (to_account_id = v_from and from_account_id = v_to);
  update public.transfers set from_account_id = v_to, updated_at = now() where from_account_id = v_from;
  update public.transfers set to_account_id = v_to, updated_at = now() where to_account_id = v_from;
  update public.accounts set opening_balance = opening_balance + (select opening_balance from public.accounts where id = v_from)
  where id = v_to;
end;
$$;

/** Deletes an account. One that is in use needs move_to: its entries (and opening balance) go to that account. */
create function public.api_accounts_delete(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  v_id bigint := private.v_id(p -> 'id');
  v_used integer;
  v_target accounts;
  v_move text := private.str(p -> 'move_to');
begin
  perform 1 from accounts where id = v_id for update;
  if not found then
    perform private.fail(404, 'ไม่พบบัญชี');
  end if;
  if not exists (select 1 from accounts where id <> v_id and not archived) then
    perform private.fail(400, 'ต้องมีบัญชีที่ใช้งานอยู่อย่างน้อย 1 บัญชี');
  end if;
  v_used := private.account_usage(v_id);
  if v_used > 0 then
    if v_move = '' then
      perform private.fail(409, 'บัญชีนี้มี ' || v_used || ' รายการ — เลือกบัญชีที่จะย้ายรายการไปก่อนลบ');
    end if;
    if v_move ~ '^[0-9]{1,18}$' then
      select * into v_target from accounts where id = v_move::bigint;
    end if;
    if v_target.id is null or v_target.id = v_id then
      perform private.fail(400, 'บัญชีปลายทางไม่ถูกต้อง');
    end if;
    perform private.account_move(v_id, v_target.id);
  end if;
  delete from accounts where id = v_id;
  return jsonb_build_object('ok', true, 'moved', v_used);
end;
$$;

/* ------------------------------------------------------------------ transfers */

create function private.transfer_fields(p jsonb, out v_from bigint, out v_to bigint, out v_amount numeric,
  out v_date date, out v_note text) language plpgsql stable as $$
begin
  v_from := private.v_id(p -> 'from_account_id', 'บัญชีต้นทาง');
  v_to := private.v_id(p -> 'to_account_id', 'บัญชีปลายทาง');
  v_amount := private.v_amount(p -> 'amount');
  v_date := private.v_date(p -> 'date');
  v_note := private.v_text(p -> 'note', 500, 'หมายเหตุ');
  if v_from = v_to then
    perform private.fail(400, 'บัญชีต้นทางและปลายทางต้องเป็นคนละบัญชี');
  end if;
end;
$$;

create function public.api_transfers_create(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  f record;
  row transfers;
begin
  select * into f from private.transfer_fields(p);
  perform private.check_account(f.v_from);
  perform private.check_account(f.v_to);
  insert into transfers (from_account_id, to_account_id, amount, date, note)
  values (f.v_from, f.v_to, f.v_amount, f.v_date, f.v_note) returning * into row;
  return private.transfer_json(row);
end;
$$;

create function public.api_transfers_update(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  v_id bigint := private.v_id(p -> 'id');
  old transfers;
  f record;
  row transfers;
begin
  select * into old from transfers where id = v_id for update;
  if not found then
    perform private.fail(404, 'ไม่พบรายการโอน');
  end if;
  select * into f from private.transfer_fields(p);
  perform private.check_account(f.v_from, f.v_from <> old.from_account_id);
  perform private.check_account(f.v_to, f.v_to <> old.to_account_id);
  update transfers set from_account_id = f.v_from, to_account_id = f.v_to, amount = f.v_amount, date = f.v_date,
    note = f.v_note, updated_at = now()
  where id = v_id returning * into row;
  return private.transfer_json(row);
end;
$$;

create function public.api_transfers_delete(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
begin
  delete from transfers where id = private.v_id(p -> 'id');
  if not found then
    perform private.fail(404, 'ไม่พบรายการโอน');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

/* ------------------------------------------------------------------ month summary: accounts and transfers */

create or replace function public.api_month_get(p jsonb default '{}') returns jsonb
language plpgsql stable security invoker set search_path = public, private as $$
declare
  v_month text := private.v_month(p -> 'month');
  v_start date := (v_month || '-01')::date;
  v_end date := (v_start + interval '1 month')::date;
  v_prev date := (v_start - interval '1 month')::date;
  in_month transactions[];
  in_prev transactions[];
begin
  select coalesce(array_agg(t), '{}') into in_month from transactions t where t.date >= v_start and t.date < v_end;
  select coalesce(array_agg(t), '{}') into in_prev from transactions t where t.date >= v_prev and t.date < v_start;
  return jsonb_build_object(
    'month', v_month,
    'totals', private.totals(in_month),
    'previous', private.totals(in_prev),
    -- all money at the end of the month: opening balances plus every income and expense up to then
    'cumulative_balance', (select coalesce(sum(case when type = 'income' then amount else -amount end), 0)
                           from transactions where date < v_end)
                        + (select coalesce(sum(opening_balance), 0) from accounts),
    'by_category', (
      select jsonb_build_object(
        'income', coalesce(jsonb_agg(item order by total desc, id) filter (where type = 'income'), '[]'::jsonb),
        'expense', coalesce(jsonb_agg(item order by total desc, id) filter (where type = 'expense'), '[]'::jsonb))
      from (
        select t.category_id as id, t.type, sum(t.amount) as total,
          jsonb_build_object('id', t.category_id, 'name', coalesce(c.name, '(ไม่มีหมวด)'),
            'color', coalesce(c.color, '#7A8290'), 'total', sum(t.amount), 'count', count(*)) as item
        from unnest(in_month) t
        left join categories c on c.id = t.category_id
        group by t.category_id, t.type, c.name, c.color
      ) per_cat),
    'daily', (
      select jsonb_agg(jsonb_build_object('day', d,
          'income', coalesce((select sum(amount) from unnest(in_month) t where extract(day from t.date) = d and t.type = 'income'), 0),
          'expense', coalesce((select sum(amount) from unnest(in_month) t where extract(day from t.date) = d and t.type = 'expense'), 0))
        order by d)
      from generate_series(1, extract(day from v_end - interval '1 day')::int) d),
    'transactions', coalesce((
      select jsonb_agg(private.tx_json(t) order by t.date desc, t.id desc) from unnest(in_month) t), '[]'::jsonb),
    'transfers', coalesce((
      select jsonb_agg(private.transfer_json(x) order by x.date desc, x.id desc)
      from transfers x where x.date >= v_start and x.date < v_end), '[]'::jsonb),
    'accounts', coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'opening', private.account_balance(a.id, v_start - 1),
          'closing', private.account_balance(a.id, v_end - 1)) order by a.sort_order, a.id)
      from accounts a), '[]'::jsonb));
end;
$$;

/* ------------------------------------------------------------------ CSV import: optional account column */

alter type private.import_row add attribute account text;

create or replace function private.import_rows(v_rows jsonb) returns private.import_row[]
language plpgsql immutable as $$
declare
  out private.import_row[] := '{}';
  r jsonb;
  i integer := 0;
  v_amount numeric;
  v_ok boolean;
begin
  for r in select value from jsonb_array_elements(v_rows) loop
    i := i + 1;
    v_amount := case when jsonb_typeof(r) = 'object' then private.parse_amount(private.str(r -> 'amount')) end;
    v_ok := jsonb_typeof(r) = 'object' and private.is_iso_date(r ->> 'date')
      and coalesce(r ->> 'type', '') in ('income', 'expense')
      and v_amount is not null and v_amount > 0 and v_amount <= 9999999999.99;
    out := out || row(
      i,
      case when jsonb_typeof(r) = 'object' and coalesce(r ->> 'line', '') not in ('', '0', 'false')
           then r ->> 'line' else (i + 1)::text end,
      v_ok,
      case when v_ok then r ->> 'type' end,
      case when v_ok then v_amount end,
      case when v_ok then coalesce(nullif(left(private.str(r -> 'category'), 50), ''), 'อื่นๆ') end,
      case when v_ok then left(private.str(r -> 'note'), 500) end,
      case when v_ok then (r ->> 'date')::date end,
      case when v_ok then nullif(left(private.str(r -> 'account'), 50), '') end
    )::private.import_row;
  end loop;
  return out;
end;
$$;

/**
 * CSV import (see 0002). Rows that name an account go to it; unknown account names are created; rows without one
 * go to the first open account. The account is not part of the duplicate check, so files exported before accounts
 * existed still match.
 */
create or replace function public.api_transactions_import(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  v_rows jsonb := p -> 'rows';
  v_colors text[] := array['#5B8DB8', '#B86F5B', '#6FA06B', '#9A6FB0', '#C29A3D', '#4E9A9A', '#B05B7A'];
  v_cat_count integer;
  v_next_order integer;
  v_errors text[];
  v_valid integer;
  v_imported integer;
  v_parsed private.import_row[];
begin
  if jsonb_typeof(v_rows) is distinct from 'array' or jsonb_array_length(v_rows) = 0 then
    perform private.fail(400, 'ไม่มีรายการให้นำเข้า');
  end if;
  if jsonb_array_length(v_rows) > 5000 then
    perform private.fail(413, 'นำเข้าได้ครั้งละไม่เกิน 5000 รายการ');
  end if;

  v_parsed := private.import_rows(v_rows);
  select coalesce(array_agg('บรรทัด ' || r.line || ': ข้อมูลไม่ถูกต้อง' order by r.i) filter (where not r.ok), '{}'),
         count(*) filter (where r.ok)
  into v_errors, v_valid
  from unnest(v_parsed) r;

  select count(*), coalesce(max(greatest(sort_order, 0)), 0) + 1 into v_cat_count, v_next_order from categories;
  insert into categories (name, type, color, sort_order)
  select n.name, n.type, v_colors[(v_cat_count + n.rk - 1) % 7 + 1], v_next_order + n.rk - 1
  from (
    select r.type, r.name, row_number() over (order by min(r.i)) as rk
    from unnest(v_parsed) r
    where r.ok and not exists (select 1 from categories c where c.type = r.type and c.name = r.name)
    group by r.type, r.name
  ) n
  order by n.rk;

  insert into accounts (name, kind, sort_order)
  select n.account, 'other', (select coalesce(max(sort_order), 0) from accounts) + n.rk
  from (
    select r.account, row_number() over (order by min(r.i)) as rk
    from unnest(v_parsed) r
    where r.ok and r.account is not null and not exists (select 1 from accounts a where a.name = r.account)
    group by r.account
  ) n
  order by n.rk;

  with incoming as (
    select r.i, r.type, r.amount, r.note, r.date, c.id as category_id, a.id as account_id,
      row_number() over (partition by r.date, r.type, c.id, r.amount, r.note order by r.i) as copy_no
    from unnest(v_parsed) r
    join categories c on c.type = r.type and c.name = r.name
    left join accounts a on a.name = r.account
    where r.ok
  ), existing as (
    select t.date, t.type, t.category_id, t.amount, t.note, count(*) as n
    from transactions t
    group by t.date, t.type, t.category_id, t.amount, t.note
  ), inserted as (
    insert into transactions (type, amount, category_id, date, note, account_id)
    select x.type, x.amount, x.category_id, x.date, x.note, x.account_id
    from incoming x
    left join existing e on e.date = x.date and e.type = x.type and e.category_id = x.category_id
      and e.amount = x.amount and e.note = x.note
    where x.copy_no > coalesce(e.n, 0)
    order by x.i
    returning 1
  )
  select count(*) into v_imported from inserted;

  return jsonb_build_object('imported', v_imported, 'skipped_duplicates', v_valid - v_imported,
    'errors', to_jsonb(v_errors[1:20]), 'error_count', coalesce(array_length(v_errors, 1), 0));
end;
$$;

/* ------------------------------------------------------------------ grants */

revoke execute on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated;
revoke execute on all functions in schema public from public, anon;
grant execute on function
  public.api_accounts_list(jsonb), public.api_accounts_create(jsonb), public.api_accounts_update(jsonb),
  public.api_accounts_delete(jsonb), public.api_transfers_create(jsonb), public.api_transfers_update(jsonb),
  public.api_transfers_delete(jsonb)
to authenticated;
