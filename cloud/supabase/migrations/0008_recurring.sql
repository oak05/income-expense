-- Recurring entries: rent, salary, subscriptions, a monthly transfer to savings.
-- Occurrence k falls on start_date + k × (every × freq), always counted from start_date, so "the 31st" stays the
-- last day of short months instead of drifting. done_count is how many occurrences were posted or skipped.
-- There is no scheduler: when the app opens it calls recurring.run, which posts the automatic ones that are due
-- (up to today in Thailand) and returns the ones that wait for the user to confirm.

create table public.recurring (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  type text not null check (type in ('income', 'expense', 'transfer')),
  amount numeric(14, 2) not null check (amount > 0 and amount <= 9999999999.99),
  category_id bigint,
  account_id bigint not null,
  to_account_id bigint,
  note text not null default '' check (char_length(note) <= 500),
  freq text not null check (freq in ('weekly', 'monthly', 'yearly')),
  every integer not null default 1 check (every between 1 and 24),
  start_date date not null,
  end_date date,
  done_count integer not null default 0 check (done_count >= 0),
  auto boolean not null default true,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  check ((type = 'transfer') = (to_account_id is not null)),
  check ((type = 'transfer') = (category_id is null)),
  check (to_account_id is null or to_account_id <> account_id),
  check (end_date is null or end_date >= start_date),
  unique (id, user_id),
  foreign key (category_id, user_id) references public.categories (id, user_id),
  foreign key (account_id, user_id) references public.accounts (id, user_id),
  foreign key (to_account_id, user_id) references public.accounts (id, user_id)
);

alter table public.recurring enable row level security;
create policy recurring_select on public.recurring for select to authenticated using (user_id = (select auth.uid()));
create policy recurring_insert on public.recurring for insert to authenticated with check (user_id = (select auth.uid()));
create policy recurring_update on public.recurring for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy recurring_delete on public.recurring for delete to authenticated using (user_id = (select auth.uid()));
revoke all on public.recurring from anon, public;
grant select, insert, update, delete on public.recurring to authenticated;

alter table public.transactions add column recurring_id bigint;
alter table public.transactions
  add foreign key (recurring_id, user_id) references public.recurring (id, user_id) on delete set null (recurring_id);
alter table public.transfers add column recurring_id bigint;
alter table public.transfers
  add foreign key (recurring_id, user_id) references public.recurring (id, user_id) on delete set null (recurring_id);

/* ------------------------------------------------------------------ helpers */

/** Today's date in Thailand. */
create function private.today() returns date language sql stable as $$
  select (now() at time zone 'Asia/Bangkok')::date
$$;

/** The date of occurrence k (0 = start_date). */
create function private.recur_date(r public.recurring, k integer) returns date language sql immutable as $$
  select (r.start_date + case r.freq
    when 'weekly' then make_interval(weeks => r.every * k)
    when 'monthly' then make_interval(months => r.every * k)
    else make_interval(years => r.every * k) end)::date
$$;

create function private.recurring_json(r public.recurring) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'id', r.id, 'type', r.type, 'amount', r.amount, 'note', r.note,
    'category_id', r.category_id, 'category_name', c.name, 'category_color', c.color,
    'account_id', r.account_id, 'account_name', a.name, 'to_account_id', r.to_account_id, 'to_account_name', t.name,
    'freq', r.freq, 'every', r.every, 'start_date', to_char(r.start_date, 'YYYY-MM-DD'),
    'end_date', to_char(r.end_date, 'YYYY-MM-DD'), 'done_count', r.done_count, 'auto', r.auto, 'active', r.active,
    'next_date', to_char(private.recur_date(r, r.done_count), 'YYYY-MM-DD'),
    'finished', r.end_date is not null and private.recur_date(r, r.done_count) > r.end_date)
  from (select 1) one
  left join public.categories c on c.id = r.category_id
  left join public.accounts a on a.id = r.account_id
  left join public.accounts t on t.id = r.to_account_id
$$;

/** Posts one occurrence of r as a transaction or a transfer dated v_date; returns the new row's id. */
create function private.recurring_post_one(r public.recurring, v_date date, v_amount numeric) returns bigint
language plpgsql as $$
declare
  v_id bigint;
begin
  if r.type = 'transfer' then
    insert into public.transfers (from_account_id, to_account_id, amount, date, note, recurring_id)
    values (r.account_id, r.to_account_id, v_amount, v_date, r.note, r.id) returning id into v_id;
  else
    insert into public.transactions (type, amount, category_id, date, note, account_id, recurring_id)
    values (r.type, v_amount, r.category_id, v_date, r.note, r.account_id, r.id) returning id into v_id;
  end if;
  return v_id;
end;
$$;

/** Checks and normalises the fields of a recurring item; `cur` is the item being edited (NULL for a new one). */
create function private.recurring_fields(p jsonb, cur public.recurring) returns public.recurring
language plpgsql stable as $$
declare
  r public.recurring := cur;
  v_new boolean := cur.id is null;
begin
  if v_new or p ? 'type' then
    r.type := private.str(p -> 'type');
    if r.type not in ('income', 'expense', 'transfer') then
      perform private.fail(422, 'ข้อมูลไม่ถูกต้อง: ประเภท');
    end if;
  end if;
  if v_new or p ? 'amount' then r.amount := private.v_amount(p -> 'amount'); end if;
  if v_new or p ? 'note' then r.note := private.v_text(p -> 'note', 500, 'หมายเหตุ'); end if;
  if v_new or p ? 'account_id' then
    r.account_id := private.v_id(p -> 'account_id', 'บัญชี');
    perform private.check_account(r.account_id, cur.account_id is distinct from r.account_id);
  end if;
  if r.type = 'transfer' then
    r.category_id := null;
    if v_new or p ? 'to_account_id' or cur.to_account_id is null then
      r.to_account_id := private.v_id(p -> 'to_account_id', 'บัญชีปลายทาง');
      perform private.check_account(r.to_account_id, cur.to_account_id is distinct from r.to_account_id);
    end if;
    if r.to_account_id = r.account_id then
      perform private.fail(400, 'บัญชีต้นทางและปลายทางต้องเป็นคนละบัญชี');
    end if;
  else
    r.to_account_id := null;
    if v_new or p ? 'category_id' or cur.category_id is null then
      r.category_id := private.v_id(p -> 'category_id', 'หมวดหมู่');
    end if;
    perform private.check_category(r.category_id, r.type);
  end if;
  if v_new or p ? 'freq' then
    r.freq := private.str(p -> 'freq');
    if r.freq not in ('weekly', 'monthly', 'yearly') then
      perform private.fail(422, 'ข้อมูลไม่ถูกต้อง: ความถี่');
    end if;
  end if;
  if v_new or p ? 'every' then
    r.every := case when private.str(p -> 'every') = '' then 1 else private.v_id(p -> 'every', 'ทุกกี่ครั้ง') end;
    if r.every > 24 then
      perform private.fail(422, 'ข้อมูลไม่ถูกต้อง: ทุกกี่ครั้ง');
    end if;
  end if;
  if v_new then
    r.start_date := private.v_date(p -> 'start_date');
    r.done_count := 0;
  elsif p ? 'next_date' or p ? 'freq' or p ? 'every' then
    -- a new schedule starts again from the next date (the one given, or the current one)
    r.start_date := case when private.str(p -> 'next_date') <> '' then private.v_date(p -> 'next_date')
                         else private.recur_date(cur, cur.done_count) end;
    r.done_count := 0;
  end if;
  if v_new or p ? 'end_date' then
    r.end_date := case when private.str(p -> 'end_date') = '' then null else private.v_date(p -> 'end_date') end;
    if r.end_date < r.start_date then
      perform private.fail(400, 'วันสิ้นสุดต้องไม่อยู่ก่อนวันเริ่ม');
    end if;
  end if;
  if p ? 'auto' and jsonb_typeof(p -> 'auto') = 'boolean' then r.auto := (p -> 'auto') = 'true'::jsonb; end if;
  if p ? 'active' and jsonb_typeof(p -> 'active') = 'boolean' then r.active := (p -> 'active') = 'true'::jsonb; end if;
  r.auto := coalesce(r.auto, true);
  r.active := coalesce(r.active, true);
  return r;
end;
$$;

/* ------------------------------------------------------------------ api */

create function public.api_recurring_list(p jsonb default '{}') returns jsonb
language sql stable security invoker set search_path = public, private as $$
  select coalesce(jsonb_agg(private.recurring_json(r)
    order by not r.active, private.recur_date(r, r.done_count), r.id), '[]'::jsonb)
  from recurring r
$$;

/**
 * New recurring item. With link_transaction_id / link_transfer_id (an entry just saved from the entry sheet), that
 * entry counts as the first occurrence and is marked as part of the series.
 */
create function public.api_recurring_create(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  r recurring := private.recurring_fields(p, null::recurring);
  v_link text := case when r.type = 'transfer' then 'link_transfer_id' else 'link_transaction_id' end;
  v_link_id bigint;
begin
  if (select count(*) from recurring) >= 200 then
    perform private.fail(400, 'มีรายการประจำได้ไม่เกิน 200 รายการ');
  end if;
  if private.str(p -> v_link) <> '' then
    v_link_id := private.v_id(p -> v_link, 'รายการ');
  end if;
  insert into recurring (type, amount, category_id, account_id, to_account_id, note, freq, every, start_date, end_date,
    done_count, auto, active)
  values (r.type, r.amount, r.category_id, r.account_id, r.to_account_id, r.note, r.freq, r.every, r.start_date,
    r.end_date, case when v_link_id is null then 0 else 1 end, r.auto, r.active)
  returning * into r;
  if v_link_id is not null then
    if r.type = 'transfer' then
      update transfers set recurring_id = r.id where id = v_link_id;
    else
      update transactions set recurring_id = r.id where id = v_link_id;
    end if;
    if not found then
      perform private.fail(404, 'ไม่พบรายการ');
    end if;
  end if;
  return private.recurring_json(r);
end;
$$;

create function public.api_recurring_update(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  cur recurring;
  r recurring;
begin
  select * into cur from recurring where id = private.v_id(p -> 'id') for update;
  if not found then
    perform private.fail(404, 'ไม่พบรายการประจำ');
  end if;
  r := private.recurring_fields(p, cur);
  update recurring set type = r.type, amount = r.amount, category_id = r.category_id, account_id = r.account_id,
    to_account_id = r.to_account_id, note = r.note, freq = r.freq, every = r.every, start_date = r.start_date,
    end_date = r.end_date, done_count = r.done_count, auto = r.auto, active = r.active
  where id = cur.id returning * into r;
  return private.recurring_json(r);
end;
$$;

/** Deletes the series; entries it already posted stay in the book. */
create function public.api_recurring_delete(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
begin
  delete from recurring where id = private.v_id(p -> 'id');
  if not found then
    perform private.fail(404, 'ไม่พบรายการประจำ');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

/**
 * Posts every automatic occurrence due up to today (at most a year of them per item per call) and returns how many,
 * plus the manual items that are due and wait for recurring.post or recurring.skip.
 */
create function public.api_recurring_run(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  v_today date := private.today();
  r recurring;
  d date;
  n integer;
  v_posted integer := 0;
begin
  for r in select * from recurring where active and auto order by id for update loop
    n := 0;
    loop
      d := private.recur_date(r, r.done_count);
      exit when d > v_today or (r.end_date is not null and d > r.end_date) or n >= 400;
      perform private.recurring_post_one(r, d, r.amount);
      r.done_count := r.done_count + 1;
      n := n + 1;
    end loop;
    if n > 0 then
      update recurring set done_count = r.done_count where id = r.id;
      v_posted := v_posted + n;
    end if;
  end loop;
  return jsonb_build_object('posted', v_posted, 'today', to_char(v_today, 'YYYY-MM-DD'), 'due', coalesce((
    select jsonb_agg(private.recurring_json(x) order by private.recur_date(x, x.done_count), x.id)
    from recurring x
    where x.active and not x.auto and private.recur_date(x, x.done_count) <= v_today
      and (x.end_date is null or private.recur_date(x, x.done_count) <= x.end_date)), '[]'::jsonb));
end;
$$;

create function private.recurring_for_step(p jsonb) returns public.recurring language plpgsql as $$
declare
  r public.recurring;
begin
  select * into r from public.recurring where id = private.v_id(p -> 'id') for update;
  if not found then
    perform private.fail(404, 'ไม่พบรายการประจำ');
  end if;
  if r.end_date is not null and private.recur_date(r, r.done_count) > r.end_date then
    perform private.fail(409, 'รายการประจำนี้สิ้นสุดแล้ว');
  end if;
  return r;
end;
$$;

/** Posts the next occurrence now (amount and date may be changed, e.g. this month's electricity bill). */
create function public.api_recurring_post(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  r recurring := private.recurring_for_step(p);
  v_amount numeric := case when private.str(p -> 'amount') = '' then r.amount else private.v_amount(p -> 'amount') end;
  v_date date := case when private.str(p -> 'date') = '' then private.recur_date(r, r.done_count) else private.v_date(p -> 'date') end;
  v_id bigint := private.recurring_post_one(r, v_date, v_amount);
begin
  update recurring set done_count = done_count + 1 where id = r.id returning * into r;
  return jsonb_build_object('id', v_id, 'type', r.type, 'date', to_char(v_date, 'YYYY-MM-DD'), 'amount', v_amount,
    'recurring', private.recurring_json(r));
end;
$$;

/** Skips the next occurrence without posting it. */
create function public.api_recurring_skip(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  r recurring := private.recurring_for_step(p);
begin
  update recurring set done_count = done_count + 1 where id = r.id returning * into r;
  return private.recurring_json(r);
end;
$$;

/* ------------------------------------------------------------------ entries carry their series */

create or replace function private.tx_json(t public.transactions) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'id', t.id, 'type', t.type, 'amount', t.amount, 'category_id', t.category_id,
    'category_name', coalesce(c.name, '(ไม่มีหมวด)'), 'category_color', coalesce(c.color, '#7A8290'),
    'account_id', t.account_id, 'account_name', coalesce(a.name, ''), 'recurring_id', t.recurring_id,
    'date', to_char(t.date, 'YYYY-MM-DD'), 'note', t.note, 'receipt_id', t.receipt_id,
    'created_at', private.stamp(t.created_at), 'updated_at', private.stamp(t.updated_at))
  from (select 1) one
  left join public.categories c on c.id = t.category_id
  left join public.accounts a on a.id = t.account_id
$$;

create or replace function private.transfer_json(x public.transfers) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'id', x.id, 'from_account_id', x.from_account_id, 'from_name', coalesce(f.name, ''),
    'to_account_id', x.to_account_id, 'to_name', coalesce(t.name, ''), 'amount', x.amount,
    'date', to_char(x.date, 'YYYY-MM-DD'), 'note', x.note, 'recurring_id', x.recurring_id,
    'created_at', private.stamp(x.created_at), 'updated_at', private.stamp(x.updated_at))
  from (select 1) one
  left join public.accounts f on f.id = x.from_account_id
  left join public.accounts t on t.id = x.to_account_id
$$;

/* ------------------------------------------------------------------ deleting a category or an account moves its series too */

create or replace function private.account_usage(v_id bigint) returns integer language sql stable as $$
  select ((select count(*) from public.transactions where account_id = v_id)
        + (select count(*) from public.transfers where from_account_id = v_id or to_account_id = v_id)
        + (select count(*) from public.recurring where account_id = v_id or to_account_id = v_id))::integer
$$;

create or replace function private.account_move(v_from bigint, v_to bigint) returns void language plpgsql as $$
begin
  update public.transactions set account_id = v_to, updated_at = now() where account_id = v_from;
  delete from public.transfers where (from_account_id = v_from and to_account_id = v_to)
                                  or (to_account_id = v_from and from_account_id = v_to);
  update public.transfers set from_account_id = v_to, updated_at = now() where from_account_id = v_from;
  update public.transfers set to_account_id = v_to, updated_at = now() where to_account_id = v_from;
  delete from public.recurring where type = 'transfer' and ((account_id = v_from and to_account_id = v_to)
                                                         or (to_account_id = v_from and account_id = v_to));
  update public.recurring set account_id = v_to where account_id = v_from;
  update public.recurring set to_account_id = v_to where to_account_id = v_from;
  update public.accounts set opening_balance = opening_balance + (select opening_balance from public.accounts where id = v_from)
  where id = v_to;
end;
$$;

create or replace function public.api_categories_delete(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  v_id bigint := private.v_id(p -> 'id');
  cat categories;
  v_used integer;
  v_series integer;
  v_target categories;
  v_move text := private.str(p -> 'move_to');
begin
  select * into cat from categories where id = v_id for update;
  if not found then
    perform private.fail(404, 'ไม่พบหมวดหมู่');
  end if;
  if (select count(*) from categories where type = cat.type) <= 1 then
    perform private.fail(400, 'ต้องมีหมวดหมู่' || private.type_th(cat.type) || 'อย่างน้อย 1 หมวด');
  end if;
  select count(*) into v_used from transactions where category_id = v_id;
  select count(*) into v_series from recurring where category_id = v_id;
  if v_used + v_series > 0 then
    if v_move = '' then
      perform private.fail(409, 'หมวดหมู่นี้มี ' || (v_used + v_series) || ' รายการ — เลือกหมวดที่จะย้ายรายการไปก่อนลบ');
    end if;
    if v_move ~ '^[0-9]{1,18}$' then
      select * into v_target from categories where id = v_move::bigint;
    end if;
    if v_target.id is null or v_target.id = v_id or v_target.type <> cat.type then
      perform private.fail(400, 'หมวดหมู่ปลายทางไม่ถูกต้อง');
    end if;
    update transactions set category_id = v_target.id, updated_at = now() where category_id = v_id;
    update recurring set category_id = v_target.id where category_id = v_id;
  end if;
  delete from categories where id = v_id; -- receipts pointing at it get category_id = null (foreign key)
  return jsonb_build_object('ok', true, 'moved', v_used);
end;
$$;

/* ------------------------------------------------------------------ grants */

revoke execute on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated;
revoke execute on all functions in schema public from public, anon;
grant execute on function
  public.api_recurring_list(jsonb), public.api_recurring_create(jsonb), public.api_recurring_update(jsonb),
  public.api_recurring_delete(jsonb), public.api_recurring_run(jsonb), public.api_recurring_post(jsonb),
  public.api_recurring_skip(jsonb)
to authenticated;
