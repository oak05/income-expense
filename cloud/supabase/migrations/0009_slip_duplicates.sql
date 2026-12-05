-- Duplicate slips. A Thai bank transfer slip carries a transaction reference (in its QR code and printed on it);
-- Vercel reads it on upload and stores it as slip_ref. The same reference can be saved only once per account, and a
-- draft whose reference (or, without one, whose amount and date) matches an entry already in the book is flagged.
-- Saving receipts can also name the account the money came from.

alter table public.receipts add column slip_ref text check (slip_ref ~ '^[A-Z0-9]{6,40}$');
alter table public.transactions add column slip_ref text check (slip_ref ~ '^[A-Z0-9]{6,40}$');
create unique index transactions_user_slip_ref on public.transactions (user_id, slip_ref) where slip_ref is not null;
create index receipts_user_slip_ref on public.receipts (user_id, slip_ref) where slip_ref is not null;

/** Entries show the slip they came from (see 0008). */
create or replace function private.tx_json(t public.transactions) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'id', t.id, 'type', t.type, 'amount', t.amount, 'category_id', t.category_id,
    'category_name', coalesce(c.name, '(ไม่มีหมวด)'), 'category_color', coalesce(c.color, '#7A8290'),
    'account_id', t.account_id, 'account_name', coalesce(a.name, ''), 'recurring_id', t.recurring_id,
    'slip_ref', t.slip_ref,
    'date', to_char(t.date, 'YYYY-MM-DD'), 'note', t.note, 'receipt_id', t.receipt_id,
    'created_at', private.stamp(t.created_at), 'updated_at', private.stamp(t.updated_at))
  from (select 1) one
  left join public.categories c on c.id = t.category_id
  left join public.accounts a on a.id = t.account_id
$$;

/** "0153 20124512-abc" -> "015320124512ABC"; NULL when it is not a plausible reference. */
create function private.norm_slip_ref(s text) returns text language sql immutable as $$
  select case when x ~ '^[A-Z0-9]{6,40}$' then x end
  from (select upper(regexp_replace(coalesce(s, ''), '[^A-Za-z0-9]', '', 'g')) as x) n
$$;

/**
 * What this draft may duplicate: {reason: "slip", ...} the same slip is already in the book,
 * {reason: "slip_pending"} another draft has the same slip, {reason: "amount_date", ...} an expense with the same
 * amount on the same date exists (could be the same purchase typed in by hand). NULL when nothing matches.
 */
create function private.receipt_duplicate(r public.receipts) returns jsonb language sql stable as $$
  select coalesce(
    (select jsonb_build_object('reason', 'slip', 'transaction_id', t.id, 'date', to_char(t.date, 'YYYY-MM-DD'),
        'amount', t.amount, 'note', t.note)
     from public.transactions t
     where r.slip_ref is not null and t.slip_ref = r.slip_ref and t.id is distinct from r.transaction_id
     limit 1),
    (select jsonb_build_object('reason', 'slip_pending', 'receipt_id', o.id)
     from public.receipts o
     where r.slip_ref is not null and r.status = 'pending' and o.slip_ref = r.slip_ref and o.id <> r.id
       and o.status = 'pending' and o.id < r.id
     limit 1),
    (select jsonb_build_object('reason', 'amount_date', 'transaction_id', t.id, 'date', to_char(t.date, 'YYYY-MM-DD'),
        'amount', t.amount, 'note', t.note)
     from public.transactions t
     where r.status = 'pending' and r.amount is not null and t.type = 'expense' and t.amount = r.amount
       and t.date = r.date and t.receipt_id is distinct from r.id
     order by t.id desc
     limit 1))
$$;

create or replace function private.receipt_json(r public.receipts) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'id', r.id, 'status', r.status, 'merchant', r.merchant, 'amount', r.amount,
    'date', to_char(r.date, 'YYYY-MM-DD'), 'category_id', r.category_id, 'included', r.included,
    'transaction_id', r.transaction_id, 'is_pdf', r.mime = 'application/pdf', 'original_name', r.original_name,
    'text_source', r.text_source, 'confidence', r.confidence, 'candidates', r.candidates, 'flags', r.flags,
    'error', r.error, 'ocr_text', r.ocr_text, 'created_at', private.stamp(r.created_at),
    'slip_ref', r.slip_ref, 'duplicate', private.receipt_duplicate(r))
$$;

/** Called by Vercel after the file is in Storage and OCR has run (see 0004); now also takes slip_ref. */
create or replace function public.api_receipts_create(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  v_path text := private.str(p -> 'storage_path');
  v_mime text := private.str(p -> 'mime');
  v_size bigint;
  v_amount numeric;
  v_names text[];
  v_ref text := private.norm_slip_ref(private.str(p -> 'slip_ref'));
  v_flags jsonb := case when jsonb_typeof(p -> 'flags') = 'array' then p -> 'flags' else '[]' end;
  v_seen boolean;
  row receipts;
begin
  if v_mime not in ('image/jpeg', 'image/png', 'application/pdf') then
    perform private.fail(400, 'รองรับเฉพาะรูป JPG, PNG และไฟล์ PDF');
  end if;
  if auth.uid() is null or v_path !~ ('^' || auth.uid()::text || '/[A-Za-z0-9_-]+\.(jpg|png|pdf)$') then
    perform private.fail(400, 'ข้อมูลไม่ถูกต้อง: ไฟล์');
  end if;
  v_size := case when private.str(p -> 'size') ~ '^[0-9]{1,9}$' then private.str(p -> 'size')::bigint end;
  if v_size is null then
    perform private.fail(400, 'ข้อมูลไม่ถูกต้อง: ไฟล์');
  end if;
  if (select coalesce(sum(size), 0) from receipts) + v_size > 104857600 then
    perform private.fail(413, 'พื้นที่เก็บใบเสร็จของบัญชีนี้เต็มแล้ว (100 MB) — ลบใบเสร็จเก่าก่อน');
  end if;
  if private.str(p -> 'amount') <> '' then
    v_amount := private.v_amount(p -> 'amount');
  end if;
  if jsonb_typeof(p -> 'hint_names') = 'array' then
    select array_agg(value) into v_names from jsonb_array_elements_text(p -> 'hint_names');
  end if;
  v_seen := v_ref is not null and (exists (select 1 from transactions where slip_ref = v_ref)
                                   or exists (select 1 from receipts where slip_ref = v_ref and status = 'pending'));
  if v_seen then
    v_flags := v_flags || '["duplicate"]'::jsonb;
  end if;

  insert into receipts (status, merchant, amount, date, category_id, included, storage_path, size, mime, original_name,
    text_source, confidence, candidates, flags, error, ocr_text, slip_ref)
  values ('pending', left(private.str(p -> 'merchant'), 200), v_amount, private.v_date(p -> 'date'),
    private.category_for_hint(v_names), not v_seen, v_path, v_size, v_mime,
    coalesce(nullif(left(private.str(p -> 'original_name'), 200), ''), 'receipt'),
    left(private.str(p -> 'text_source'), 50), nullif(left(private.str(p -> 'confidence'), 20), ''),
    case when jsonb_typeof(p -> 'candidates') = 'array' then p -> 'candidates' else '[]' end,
    v_flags, left(private.str(p -> 'error'), 500), left(coalesce(p ->> 'ocr_text', ''), 4000), v_ref)
  returning * into row;
  return private.receipt_json(row);
end;
$$;

/**
 * Saves reviewed receipts as expenses (see 0004). One transaction: any invalid item means nothing is written.
 * p.account_id (optional) is the account the money came from; a slip already in the book is refused.
 */
create or replace function public.api_receipts_commit(p jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path = public, private as $$
declare
  v_items jsonb := p -> 'items';
  v_account bigint := private.opt_account(p);
  item jsonb;
  v_id bigint;
  r receipts;
  v_amount numeric;
  v_date date;
  v_category bigint;
  v_merchant text;
  v_tx bigint;
  v_dup transactions;
  v_total numeric := 0;
  v_saved integer := 0;
begin
  if jsonb_typeof(v_items) is distinct from 'array' or jsonb_array_length(v_items) = 0 or jsonb_array_length(v_items) > 500 then
    perform private.fail(422, 'ข้อมูลไม่ถูกต้อง: รายการใบเสร็จ');
  end if;
  if v_account is not null then
    perform private.check_account(v_account);
  end if;
  for item in select value from jsonb_array_elements(v_items) loop
    v_id := private.v_id(case when jsonb_typeof(item) = 'object' then item -> 'id' end);
    select * into r from receipts where id = v_id for update;
    if not found then
      perform private.fail(404, 'ไม่พบใบเสร็จ #' || v_id);
    end if;
    if r.status <> 'pending' then -- also catches the same receipt twice in one request
      perform private.fail(409, 'ใบเสร็จ #' || v_id || ' บันทึกไปแล้ว');
    end if;
    v_amount := private.v_amount(item -> 'amount');
    v_date := private.v_date(item -> 'date');
    v_category := private.v_id(item -> 'category_id', 'หมวดหมู่');
    perform private.check_category(v_category, 'expense');
    v_merchant := private.v_text(item -> 'merchant', 200, 'ชื่อร้าน');
    if r.slip_ref is not null then
      select * into v_dup from transactions where slip_ref = r.slip_ref;
      if found then
        perform private.fail(409, 'สลิป "' || coalesce(nullif(v_merchant, ''), r.original_name) || '" บันทึกไปแล้วเมื่อวันที่ '
          || to_char(v_dup.date, 'DD/MM/YYYY') || ' (' || v_dup.amount || ' บาท) — เอาเครื่องหมาย “รวมยอด” ออกหรือลบใบนี้');
      end if;
    end if;

    insert into transactions (type, amount, category_id, date, note, receipt_id, account_id, slip_ref)
    values ('expense', v_amount, v_category, v_date, coalesce(nullif(v_merchant, ''), 'ใบเสร็จ'), v_id, v_account, r.slip_ref)
    returning id into v_tx;
    update receipts set status = 'saved', transaction_id = v_tx, amount = v_amount, date = v_date,
      category_id = v_category, merchant = v_merchant
    where id = v_id;
    v_total := v_total + v_amount;
    v_saved := v_saved + 1;
  end loop;
  return jsonb_build_object('saved', v_saved, 'total', v_total);
end;
$$;
