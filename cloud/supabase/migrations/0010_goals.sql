-- Savings goals: "฿30,000 for a trip by June". Progress is the balance of a linked account (a savings account kept
-- for the goal), or, without one, an amount the user adds to by hand.

create table public.goals (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  target numeric(14, 2) not null check (target > 0 and target <= 9999999999.99),
  deadline date,
  account_id bigint,
  saved numeric(14, 2) not null default 0 check (saved >= 0 and saved <= 9999999999.99),
  color text not null default '#2F5BEA' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  unique (id, user_id),
  foreign key (account_id, user_id) references public.accounts (id, user_id) on delete set null (account_id)
);

alter table public.goals enable row level security;
create policy goals_select on public.goals for select to authenticated using (user_id = (select auth.uid()));
create policy goals_insert on public.goals for insert to authenticated with check (user_id = (select auth.uid()));
create policy goals_update on public.goals for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy goals_delete on public.goals for delete to authenticated using (user_id = (select auth.uid()));
revoke all on public.goals from anon, public;
grant select, insert, update, delete on public.goals to authenticated;

create function private.goal_json(g public.goals) returns jsonb language sql stable as $$
  select jsonb_build_object('id', g.id, 'name', g.name, 'target', g.target,
    'deadline', to_char(g.deadline, 'YYYY-MM-DD'), 'account_id', g.account_id, 'account_name', a.name,
    'saved', g.saved, 'color', g.color, 'archived', g.archived,
    'created_at', to_char(g.created_at at time zone 'Asia/Bangkok', 'YYYY-MM-DD'),
    -- how far along: the linked account's balance (never below 0), or the amount added by hand
    'progress', case when g.account_id is null then g.saved else greatest(private.account_balance(g.account_id), 0) end)
  from (select 1) one
  left join public.accounts a on a.id = g.account_id
$$;

create function private.goal_fields(p jsonb, cur public.goals) returns public.goals language plpgsql stable as $$
declare
  g public.goals := cur;
  v_new boolean := cur.id is null;
begin
  if v_new or p ? 'name' then
    g.name := private.v_text(p -> 'name', 80, 'ชื่อเป้าหมาย');
    if g.name = '' then
      perform private.fail(422, 'ข้อมูลไม่ถูกต้อง: ชื่อเป้าหมาย');
    end if;
  end if;
  if v_new or p ? 'target' then g.target := private.v_amount(p -> 'target'); end if;
  if v_new or p ? 'deadline' then
    g.deadline := case when private.str(p -> 'deadline') = '' then null else private.v_date(p -> 'deadline') end;
  end if;
  if v_new or p ? 'account_id' then
    g.account_id := private.opt_account(p);
    if g.account_id is not null then
      perform private.check_account(g.account_id, cur.account_id is distinct from g.account_id);
    end if;
  end if;
  if p ? 'saved' then
    g.saved := case when private.str(p -> 'saved') in ('', '0') then 0 else private.v_amount(p -> 'saved') end;
  end if;
  if p ? 'color' then g.color := private.v_color(p -> 'color'); end if;
  if p ? 'archived' and jsonb_typeof(p -> 'archived') = 'boolean' then g.archived := (p -> 'archived') = 'true'::jsonb; end if;
  g.saved := coalesce(g.saved, 0);
  g.color := coalesce(g.color, '#2F5BEA');
  g.archived := coalesce(g.archived, false);
  return g;
end;
$$;

create function public.api_goals_list(p jsonb default '{}') returns jsonb
language sql stable security invoker set search_path = public, private as $$
  select coalesce(jsonb_agg(private.goal_json(g) order by g.archived, g.deadline nulls last, g.id), '[]'::jsonb) from goals g
$$;

create function public.api_goals_create(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  g goals := private.goal_fields(p, null::goals);
begin
  if (select count(*) from goals) >= 50 then
    perform private.fail(400, 'มีเป้าหมายได้ไม่เกิน 50 รายการ');
  end if;
  insert into goals (name, target, deadline, account_id, saved, color, archived)
  values (g.name, g.target, g.deadline, g.account_id, g.saved, g.color, g.archived) returning * into g;
  return private.goal_json(g);
end;
$$;

create function public.api_goals_update(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  cur goals;
  g goals;
begin
  select * into cur from goals where id = private.v_id(p -> 'id') for update;
  if not found then
    perform private.fail(404, 'ไม่พบเป้าหมาย');
  end if;
  g := private.goal_fields(p, cur);
  update goals set name = g.name, target = g.target, deadline = g.deadline, account_id = g.account_id, saved = g.saved,
    color = g.color, archived = g.archived
  where id = cur.id returning * into g;
  return private.goal_json(g);
end;
$$;

/** Adds to (or, with a negative amount, takes from) a goal's hand-kept amount. */
create function public.api_goals_add(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  g goals;
  v_delta numeric := private.v_signed_amount(p -> 'amount', 'จำนวนเงิน');
begin
  select * into g from goals where id = private.v_id(p -> 'id') for update;
  if not found then
    perform private.fail(404, 'ไม่พบเป้าหมาย');
  end if;
  if g.account_id is not null then
    perform private.fail(400, 'เป้าหมายนี้นับยอดจากบัญชี "' || (select name from accounts where id = g.account_id)
      || '" — โอนเงินเข้าบัญชีนั้นแทน');
  end if;
  if v_delta = 0 then
    perform private.fail(422, 'ข้อมูลไม่ถูกต้อง: จำนวนเงิน');
  end if;
  if g.saved + v_delta < 0 then
    perform private.fail(400, 'ถอนได้ไม่เกินยอดที่เก็บไว้ ' || g.saved || ' บาท');
  end if;
  update goals set saved = least(saved + v_delta, 9999999999.99) where id = g.id returning * into g;
  return private.goal_json(g);
end;
$$;

create function public.api_goals_delete(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
begin
  delete from goals where id = private.v_id(p -> 'id');
  if not found then
    perform private.fail(404, 'ไม่พบเป้าหมาย');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

/* A goal follows its account when the account is deleted into another one. */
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
  update public.goals set account_id = v_to where account_id = v_from;
  update public.accounts set opening_balance = opening_balance + (select opening_balance from public.accounts where id = v_from)
  where id = v_to;
end;
$$;

revoke execute on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated;
revoke execute on all functions in schema public from public, anon;
grant execute on function
  public.api_goals_list(jsonb), public.api_goals_create(jsonb), public.api_goals_update(jsonb),
  public.api_goals_add(jsonb), public.api_goals_delete(jsonb)
to authenticated;
