-- Thai personal income tax (ภาษีเงินได้บุคคลธรรมดา).
-- Income categories say which kind of assessable income they are (มาตรา 40(1)…40(8), or exempt); expense categories
-- can say which allowance their spending counts towards (life insurance, SSF, donations …). A single entry may
-- override its category ("none" = not tax related), and income may record the tax withheld at source (หัก ณ ที่จ่าย).
-- The database only adds things up per tax year (= calendar year); the rules and the calculation live in the page
-- (public/tax-rules.js, public/tax-calc.js) so a new year's rules are a data change.

create function private.income_tax_codes() returns text[] language sql immutable as $$
  select array['40_1', '40_2', '40_3', '40_4', '40_5', '40_6', '40_7', '40_8', 'exempt']
$$;

create function private.deduction_tax_codes() returns text[] language sql immutable as $$
  select array['life_insurance', 'health_insurance', 'parent_health_insurance', 'pension_insurance', 'ssf', 'rmf',
    'pvd', 'gpf', 'nsf', 'thai_esg', 'social_security', 'home_loan_interest', 'donation', 'donation_double',
    'donation_political', 'easy_ereceipt', 'prenatal']
$$;

/** '' -> NULL; a code that fits the type; 'none' only where allow_none (an entry opting out of its category's code). */
create function private.v_tax_code(v jsonb, v_type text, allow_none boolean) returns text language plpgsql immutable as $$
declare
  s text := private.str(v);
begin
  if s = '' or s = 'null' then
    return null;
  end if;
  if (s = 'none' and allow_none)
     or (v_type = 'income' and s = any (private.income_tax_codes()))
     or (v_type = 'expense' and s = any (private.deduction_tax_codes())) then
    return s;
  end if;
  perform private.fail(422, 'ข้อมูลไม่ถูกต้อง: ประเภทภาษี');
end;
$$;

alter table public.categories add column tax_code text;
alter table public.transactions add column tax_code text;
alter table public.transactions add column wht numeric(14, 2) check (wht >= 0 and wht <= 9999999999.99);

create table public.tax_profiles (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  year integer not null check (year between 2000 and 2100),
  data jsonb not null default '{}' check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 16000),
  updated_at timestamptz not null default now(),
  primary key (user_id, year)
);
alter table public.tax_profiles enable row level security;
create policy tax_profiles_select on public.tax_profiles for select to authenticated using (user_id = (select auth.uid()));
create policy tax_profiles_insert on public.tax_profiles for insert to authenticated with check (user_id = (select auth.uid()));
create policy tax_profiles_update on public.tax_profiles for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy tax_profiles_delete on public.tax_profiles for delete to authenticated using (user_id = (select auth.uid()));
revoke all on public.tax_profiles from anon, public;
grant select, insert, update, delete on public.tax_profiles to authenticated;

-- the default income categories already say what they are
update public.categories set tax_code = case name
    when 'เงินเดือน' then '40_1' when 'โบนัส' then '40_1' when 'งานฟรีแลนซ์' then '40_2'
    when 'ขายของ' then '40_8' when 'ดอกเบี้ย / เงินปันผล' then '40_4' end
where type = 'income' and name in ('เงินเดือน', 'โบนัส', 'งานฟรีแลนซ์', 'ขายของ', 'ดอกเบี้ย / เงินปันผล');

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.categories (user_id, name, type, color, sort_order, tax_code)
  select new.id, d.name, d.type, d.color, d.ord, d.tax_code
  from (values
    (0, 'อาหารและเครื่องดื่ม', 'expense', '#E07A3F', null), (1, 'เดินทาง', 'expense', '#3A86C8', null),
    (2, 'ที่พัก / ค่าเช่า', 'expense', '#7B61C9', null), (3, 'ค่าน้ำ ค่าไฟ ค่าเน็ต', 'expense', '#D4A72C', null),
    (4, 'ช้อปปิ้ง', 'expense', '#D2588E', null), (5, 'สุขภาพ', 'expense', '#2E9E83', null), (6, 'บันเทิง', 'expense', '#C8463D', null),
    (7, 'การศึกษา', 'expense', '#4F5BD5', null), (8, 'อื่นๆ', 'expense', '#7A8290', null),
    (9, 'เงินเดือน', 'income', '#2F8F5B', '40_1'), (10, 'งานฟรีแลนซ์', 'income', '#1F8A8A', '40_2'),
    (11, 'โบนัส', 'income', '#7FA33A', '40_1'), (12, 'ขายของ', 'income', '#3E9E3E', '40_8'),
    (13, 'ดอกเบี้ย / เงินปันผล', 'income', '#4C7A5A', '40_4'), (14, 'อื่นๆ', 'income', '#7A8290', null)
  ) as d (ord, name, type, color, tax_code)
  order by d.ord;
  insert into public.accounts (user_id, name, kind, color, sort_order) values (new.id, 'เงินสด', 'cash', '#2F8F5B', 0);
  return new;
end;
$$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

/* ------------------------------------------------------------------ categories carry a tax code */

create or replace function public.api_categories_list(p jsonb default '{}') returns jsonb
language sql stable security invoker set search_path = public, private as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'type', c.type, 'color', c.color, 'sort_order', c.sort_order,
      'budget', c.budget, 'tax_code', c.tax_code,
      'tx_count', (select count(*) from transactions t where t.category_id = c.id)
    ) order by c.sort_order, c.id), '[]'::jsonb)
  from categories c
$$;

create or replace function public.api_categories_create(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  v_name text := private.v_name(p -> 'name');
  v_type text := private.v_type(p -> 'type');
  v_color text := private.v_color(case when coalesce(p ->> 'color', '') = '' then '"#7A8290"'::jsonb else p -> 'color' end);
  v_tax text := private.v_tax_code(p -> 'tax_code', v_type, false);
  v_order integer;
  v_id bigint;
begin
  if exists (select 1 from categories where name = v_name and type = v_type) then
    perform private.fail(409, 'มีหมวดหมู่ "' || v_name || '" อยู่แล้ว');
  end if;
  select coalesce(max(greatest(sort_order, 0)), 0) + 1 into v_order from categories;
  insert into categories (name, type, color, sort_order, tax_code) values (v_name, v_type, v_color, v_order, v_tax)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'name', v_name, 'type', v_type, 'color', v_color, 'sort_order', v_order,
    'budget', null, 'tax_code', v_tax, 'tx_count', 0);
end;
$$;

create or replace function public.api_categories_update(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  v_id bigint := private.v_id(p -> 'id');
  v_name text := private.v_name(p -> 'name');
  v_color text := private.v_color(p -> 'color');
  v_budget numeric;
  row categories;
begin
  select * into row from categories where id = v_id for update;
  if not found then
    perform private.fail(404, 'ไม่พบหมวดหมู่');
  end if;
  if exists (select 1 from categories where id <> v_id and name = v_name and type = row.type) then
    perform private.fail(409, 'มีหมวดหมู่ "' || v_name || '" อยู่แล้ว');
  end if;
  row.name := v_name;
  row.color := v_color;
  if p ? 'budget' then -- left out = unchanged, so a rename never clears a budget
    v_budget := private.v_budget(p -> 'budget');
    if v_budget is not null and row.type <> 'expense' then
      perform private.fail(400, 'ตั้งงบประมาณได้เฉพาะหมวดรายจ่าย ไม่ใช่หมวดรายรับ');
    end if;
    row.budget := v_budget;
  end if;
  if p ? 'tax_code' then
    row.tax_code := private.v_tax_code(p -> 'tax_code', row.type, false);
  end if;
  update categories set name = row.name, color = row.color, budget = row.budget, tax_code = row.tax_code where id = v_id;
  return jsonb_build_object('id', v_id, 'name', row.name, 'type', row.type, 'color', row.color,
    'sort_order', row.sort_order, 'budget', row.budget, 'tax_code', row.tax_code);
end;
$$;

/* ------------------------------------------------------------------ entries: withholding tax and tax code */

create or replace function private.tx_set_extras(v_id bigint, p jsonb, is_new boolean) returns void language plpgsql as $$
declare
  t public.transactions;
  v_account bigint := private.opt_account(p);
begin
  select * into t from public.transactions where id = v_id;
  if v_account is not null then
    perform private.check_account(v_account, t.account_id <> v_account);
    t.account_id := v_account;
  end if;
  if p ? 'wht' then
    t.wht := case when private.str(p -> 'wht') in ('', '0') then null else private.v_amount(p -> 'wht') end;
    if t.wht is not null and t.type <> 'income' then
      perform private.fail(400, 'ภาษีหัก ณ ที่จ่ายใส่ได้เฉพาะรายรับ');
    end if;
  end if;
  if p ? 'tax_code' then
    t.tax_code := private.v_tax_code(p -> 'tax_code', t.type, true);
  end if;
  if t.type <> 'income' then
    t.wht := null; -- an entry changed from income to expense keeps no withholding
  end if;
  if t.tax_code is not null and t.tax_code <> 'none' and not (
       (t.type = 'income' and t.tax_code = any (private.income_tax_codes()))
    or (t.type = 'expense' and t.tax_code = any (private.deduction_tax_codes()))) then
    t.tax_code := null; -- the type changed under it
  end if;
  update public.transactions set account_id = t.account_id, wht = t.wht, tax_code = t.tax_code where id = v_id;
end;
$$;

create or replace function private.tx_json(t public.transactions) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'id', t.id, 'type', t.type, 'amount', t.amount, 'category_id', t.category_id,
    'category_name', coalesce(c.name, '(ไม่มีหมวด)'), 'category_color', coalesce(c.color, '#7A8290'),
    'account_id', t.account_id, 'account_name', coalesce(a.name, ''), 'recurring_id', t.recurring_id,
    'wht', t.wht, 'tax_code', t.tax_code, 'slip_ref', t.slip_ref,
    'date', to_char(t.date, 'YYYY-MM-DD'), 'note', t.note, 'receipt_id', t.receipt_id,
    'created_at', private.stamp(t.created_at), 'updated_at', private.stamp(t.updated_at))
  from (select 1) one
  left join public.categories c on c.id = t.category_id
  left join public.accounts a on a.id = t.account_id
$$;

/** The tax code that applies to an entry: its own, else its category's; 'none' and no code are NULL. */
create function private.effective_tax_code(t public.transactions, c public.categories) returns text
language sql immutable as $$
  select case when t.tax_code = 'none' then null else coalesce(t.tax_code, c.tax_code) end
$$;

/* ------------------------------------------------------------------ the tax year */

/**
 * Everything the tax page needs for one year:
 *   income_by_month   [{code, month, gross, wht, count}]   gross = received + withheld; code NULL = not classified
 *   deduction_items   [{id, date, amount, note, code}]     expenses that count towards an allowance
 *   profile           the user's answers for that year (family, figures from 50 ทวิ, extra allowances)
 *   last_date         the latest entry of the year (to project a year still in progress)
 */
create function public.api_tax_get(p jsonb default '{}') returns jsonb
language plpgsql stable security invoker set search_path = public, private as $$
declare
  v_text text := private.str(p -> 'year');
  v_year integer;
begin
  if v_text !~ '^[0-9]{4}(\.0*)?$' or trunc(v_text::numeric) not between 2000 and 2100 then
    perform private.fail(422, 'ข้อมูลไม่ถูกต้อง: ปี');
  end if;
  v_year := trunc(v_text::numeric)::int;
  return jsonb_build_object(
    'year', v_year,
    'income_by_month', coalesce((
      select jsonb_agg(jsonb_build_object('code', code, 'month', m, 'gross', gross, 'wht', wht, 'count', n)
        order by code nulls last, m)
      from (
        select private.effective_tax_code(t, c) as code, extract(month from t.date)::int as m,
          sum(t.amount + coalesce(t.wht, 0)) as gross, sum(coalesce(t.wht, 0)) as wht, count(*) as n
        from transactions t join categories c on c.id = t.category_id
        where t.type = 'income' and extract(year from t.date) = v_year
        group by 1, 2
      ) x), '[]'::jsonb),
    'deduction_items', coalesce((
      select jsonb_agg(jsonb_build_object('id', id, 'date', to_char(date, 'YYYY-MM-DD'), 'amount', amount,
          'note', note, 'category_name', category_name, 'code', code) order by date, id)
      from (
        select t.id, t.date, t.amount, t.note, c.name as category_name, private.effective_tax_code(t, c) as code
        from transactions t join categories c on c.id = t.category_id
        where t.type = 'expense' and extract(year from t.date) = v_year
          and private.effective_tax_code(t, c) is not null
        order by t.date, t.id
        limit 3000
      ) x), '[]'::jsonb),
    'profile', coalesce((select data from tax_profiles where year = v_year), '{}'::jsonb),
    'last_date', (select to_char(max(date), 'YYYY-MM-DD') from transactions where extract(year from date) = v_year));
end;
$$;

create function public.api_tax_profile_save(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  v_text text := private.str(p -> 'year');
  v_year integer;
  v_data jsonb := p -> 'data';
begin
  if v_text !~ '^[0-9]{4}(\.0*)?$' or trunc(v_text::numeric) not between 2000 and 2100 then
    perform private.fail(422, 'ข้อมูลไม่ถูกต้อง: ปี');
  end if;
  v_year := trunc(v_text::numeric)::int;
  if jsonb_typeof(v_data) is distinct from 'object' or octet_length(v_data::text) > 16000 then
    perform private.fail(422, 'ข้อมูลไม่ถูกต้อง: ข้อมูลภาษี');
  end if;
  insert into tax_profiles (year, data) values (v_year, v_data)
  on conflict (user_id, year) do update set data = excluded.data, updated_at = now();
  return jsonb_build_object('year', v_year, 'data', v_data);
end;
$$;

revoke execute on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated;
revoke execute on all functions in schema public from public, anon;
grant execute on function public.api_tax_get(jsonb), public.api_tax_profile_save(jsonb) to authenticated;
