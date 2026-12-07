-- =====================================================================
-- Mobile View Properties - UPDATE 2: customer login, payments, currencies
-- ---------------------------------------------------------------------
-- Run this AFTER the first setup file. SAFE TO RUN MORE THAN ONCE.
-- It only ADDS things: no tables are dropped and no data is deleted.
-- Paste the whole file into Supabase > SQL Editor > New query > Run.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- 1. New columns on applications (agreed price + the customer's currency)
-- ---------------------------------------------------------------------
alter table public.applications add column if not exists preferred_currency text;
alter table public.applications add column if not exists agreed_price numeric(14, 2);
alter table public.applications add column if not exists agreed_currency text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'applications_agreed_price_check') then
    alter table public.applications add constraint applications_agreed_price_check
      check (agreed_price is null or (agreed_price >= 0 and agreed_price < 100000000000));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'applications_agreed_currency_check') then
    alter table public.applications add constraint applications_agreed_currency_check
      check (agreed_currency is null or agreed_currency ~ '^[A-Z]{3}$');
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 2. Customer login details. Nobody can read these tables directly,
--    not even admins - only the functions further down use them.
-- ---------------------------------------------------------------------
create table if not exists public.application_portal_access (
  application_id  uuid primary key references public.applications (id) on delete cascade,
  password_hash   text not null,
  failed_attempts int not null default 0,
  locked_until    timestamptz,
  last_login_at   timestamptz,
  updated_at      timestamptz not null default now()
);
alter table public.application_portal_access enable row level security;
revoke all on public.application_portal_access from anon, authenticated;

create table if not exists public.customer_sessions (
  token_hash     text primary key,
  application_id uuid not null references public.applications (id) on delete cascade,
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null,
  last_seen_at   timestamptz not null default now()
);
create index if not exists customer_sessions_app_idx on public.customer_sessions (application_id);
alter table public.customer_sessions enable row level security;
revoke all on public.customer_sessions from anon, authenticated;

create table if not exists public.portal_login_attempts (
  id           bigint generated always as identity primary key,
  ip_hash      text,
  attempted_at timestamptz not null default now(),
  success      boolean not null
);
create index if not exists portal_login_attempts_ip_idx on public.portal_login_attempts (ip_hash, attempted_at desc);
alter table public.portal_login_attempts enable row level security;
revoke all on public.portal_login_attempts from anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. Payments recorded by the admin. They can never be edited or deleted,
--    only "voided" with a reason, so there is always a full record.
-- ---------------------------------------------------------------------
create table if not exists public.payments (
  id               uuid primary key default gen_random_uuid(),
  application_id   uuid not null references public.applications (id) on delete cascade,
  amount           numeric(14, 2) not null check (amount > 0 and amount < 100000000000),
  currency         text not null check (currency ~ '^[A-Z]{3}$'),
  paid_at          timestamptz not null,
  method           text not null check (char_length(method) between 1 and 60),
  transaction_ref  text check (transaction_ref is null or char_length(transaction_ref) <= 120),
  note             text check (note is null or char_length(note) <= 1000),
  recorded_by      uuid references auth.users (id) on delete set null,
  recorded_by_name text,
  recorded_at      timestamptz not null default now(),
  voided_at        timestamptz,
  voided_by        uuid references auth.users (id) on delete set null,
  void_reason      text check (void_reason is null or char_length(void_reason) between 3 and 500)
);
create index if not exists payments_app_idx on public.payments (application_id, paid_at);
alter table public.payments enable row level security;

drop policy if exists "admins read payments" on public.payments;
create policy "admins read payments" on public.payments
  for select to authenticated using (public.is_admin());

drop policy if exists "admins add payments" on public.payments;
create policy "admins add payments" on public.payments
  for insert to authenticated with check (public.is_admin());

drop policy if exists "admins void payments" on public.payments;
create policy "admins void payments" on public.payments
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

revoke all on public.payments from anon;
revoke delete, truncate on public.payments from authenticated;

create or replace function public.payments_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.paid_at > now() + interval '1 day' or new.paid_at < timestamptz '2000-01-01' then
      raise exception 'Please enter a real payment date' using errcode = '22023';
    end if;
    new.recorded_by := auth.uid();
    new.recorded_at := now();
    new.voided_at := null;
    new.voided_by := null;
    new.void_reason := null;
    return new;
  end if;
  -- UPDATE: the only allowed change is voiding a payment once, with a reason.
  if old.voided_at is not null then
    raise exception 'This payment has already been voided' using errcode = '22023';
  end if;
  if new.application_id is distinct from old.application_id or new.amount is distinct from old.amount
     or new.currency is distinct from old.currency or new.paid_at is distinct from old.paid_at
     or new.method is distinct from old.method or new.transaction_ref is distinct from old.transaction_ref
     or new.note is distinct from old.note or new.recorded_by is distinct from old.recorded_by
     or new.recorded_by_name is distinct from old.recorded_by_name or new.recorded_at is distinct from old.recorded_at then
    raise exception 'Recorded payments cannot be edited. Void it and record a new payment instead.' using errcode = '22023';
  end if;
  if new.void_reason is null or char_length(btrim(new.void_reason)) < 3 then
    raise exception 'Please give a reason for voiding this payment' using errcode = '22023';
  end if;
  new.voided_at := now();
  new.voided_by := auth.uid();
  return new;
end;
$$;

drop trigger if exists payments_guard_trg on public.payments;
create trigger payments_guard_trg
  before insert or update on public.payments
  for each row execute function public.payments_guard();

-- ---------------------------------------------------------------------
-- 4. Helpers
-- ---------------------------------------------------------------------
create or replace function public.request_ip_hash()
returns text
language plpgsql
stable
set search_path = public
as $$
declare
  v_ip text;
begin
  begin
    v_ip := split_part(coalesce(
              current_setting('request.headers', true)::json ->> 'cf-connecting-ip',
              current_setting('request.headers', true)::json ->> 'x-forwarded-for',
              current_setting('request.headers', true)::json ->> 'x-real-ip', ''), ',', 1);
  exception when others then
    v_ip := '';
  end;
  return case when btrim(v_ip) = '' then null else md5('mvp-app:' || btrim(v_ip)) end;
end;
$$;
revoke all on function public.request_ip_hash() from public, anon, authenticated;

create or replace function public.hash_portal_password(p text)
returns text
language sql
volatile
set search_path = public
as $$ select extensions.crypt(p, extensions.gen_salt('bf', 10)); $$;
revoke all on function public.hash_portal_password(text) from public, anon, authenticated;

create or replace function public.session_application(p_token text)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select application_id from public.customer_sessions
   where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
     and expires_at > now();
$$;
revoke all on function public.session_application(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 5. submit_application - same as before, plus:
--    * the customer's chosen currency
--    * the password the customer creates to track their application
-- ---------------------------------------------------------------------
create or replace function public.submit_application(payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client_id   uuid;
  v_answers     jsonb := payload -> 'answers';
  v_files       jsonb := coalesce(payload -> 'files', '[]'::jsonb);
  v_sig         text  := payload ->> 'signature_png';
  v_sig_name    text  := nullif(btrim(payload ->> 'signature_name'), '');
  v_pw          text  := payload ->> 'portal_password';
  v_sig_date    date;
  v_email       text;
  v_name        text;
  v_phone       text;
  v_cur         text;
  v_existing    record;
  v_ip_hash     text;
  v_ref         text;
  v_app_id      uuid;
  v_submitted   timestamptz;
  v_file        jsonb;
  v_path        text;
  v_required    text;
begin
  begin
    v_client_id := (payload ->> 'client_submission_id')::uuid;
  exception when others then
    raise exception 'Invalid submission id' using errcode = '22023';
  end;
  if v_client_id is null then
    raise exception 'Invalid submission id' using errcode = '22023';
  end if;

  -- Same submission sent twice (double tap / network retry) -> return the original
  select reference, submitted_at into v_existing
    from public.applications where client_submission_id = v_client_id;
  if found then
    return jsonb_build_object('reference', v_existing.reference, 'submitted_at', v_existing.submitted_at,
                              'duplicate', true, 'portal', true);
  end if;

  if coalesce(payload ->> 'hp', '') <> '' then
    raise exception 'Submission rejected' using errcode = '22023';
  end if;
  if coalesce((payload ->> 'elapsed_ms')::bigint, 0) < 10000 then
    raise exception 'Submission rejected: form completed too quickly' using errcode = '22023';
  end if;

  if v_answers is null or jsonb_typeof(v_answers) <> 'object' then
    raise exception 'Missing answers' using errcode = '22023';
  end if;
  if pg_column_size(v_answers) > 100000 then
    raise exception 'Answers are too large' using errcode = '22023';
  end if;
  -- A password must never be stored inside the answers.
  v_answers := v_answers - 'portal_password' - 'portal_password_confirm';

  v_name  := nullif(btrim(v_answers ->> 'full_name'), '');
  v_email := lower(nullif(btrim(v_answers ->> 'email'), ''));
  v_phone := nullif(btrim(v_answers ->> 'phone'), '');
  v_cur   := upper(coalesce(nullif(btrim(v_answers ->> 'currency'), ''), 'USD'));

  if v_name is null or char_length(v_name) not between 2 and 150 then
    raise exception 'Please enter your full legal name' using errcode = '22023';
  end if;
  if v_email is null or char_length(v_email) > 254 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Please enter a valid email address' using errcode = '22023';
  end if;
  if v_phone is null or char_length(v_phone) not between 6 and 40 or v_phone !~ '^[0-9+()\-.\s]+$' then
    raise exception 'Please enter a valid phone number' using errcode = '22023';
  end if;
  if v_cur !~ '^[A-Z]{3}$' then
    raise exception 'Please choose a valid currency' using errcode = '22023';
  end if;
  if v_pw is not null and (char_length(v_pw) < 8 or char_length(v_pw) > 72) then
    raise exception 'Your tracking password must be 8 to 72 characters long' using errcode = '22023';
  end if;

  foreach v_required in array array['address', 'city', 'state', 'zip', 'country',
      'preferred_contact', 'home_type', 'interest', 'bedrooms', 'bathrooms', 'home_size',
      'land_status', 'foundation', 'exterior', 'interior', 'budget', 'purchase_method',
      'payment_methods', 'needed_by', 'begin_by', 'proceed_ready']
  loop
    if v_answers -> v_required is null or v_answers ->> v_required = '' or v_answers -> v_required = '[]'::jsonb then
      raise exception 'Missing required answer: %', v_required using errcode = '22023';
    end if;
  end loop;

  if (payload ->> 'consent') is distinct from 'true' then
    raise exception 'Consent is required' using errcode = '22023';
  end if;
  if v_sig is null or v_sig not like 'data:image/png;base64,%' or char_length(v_sig) not between 500 and 700000 then
    raise exception 'A drawn signature is required' using errcode = '22023';
  end if;
  if v_sig_name is null or char_length(v_sig_name) > 150 then
    raise exception 'Please type your full name next to your signature' using errcode = '22023';
  end if;
  begin
    v_sig_date := (payload ->> 'signature_date')::date;
  exception when others then
    v_sig_date := null;
  end;
  if v_sig_date is null or v_sig_date not between current_date - 2 and current_date + 2 then
    v_sig_date := current_date;
  end if;

  v_ip_hash := public.request_ip_hash();
  if (select count(*) from public.applications
       where lower(email) = v_email and submitted_at > now() - interval '24 hours') >= 3 then
    raise exception 'We already received several applications from this email today. Please contact us directly.'
      using errcode = '22023';
  end if;
  if v_ip_hash is not null and (select count(*) from public.applications
       where ip_hash = v_ip_hash and submitted_at > now() - interval '1 hour') >= 8 then
    raise exception 'Too many applications from this connection. Please try again later.' using errcode = '22023';
  end if;

  if jsonb_typeof(v_files) <> 'array' or jsonb_array_length(v_files) > 20 then
    raise exception 'Too many files' using errcode = '22023';
  end if;
  for v_file in select * from jsonb_array_elements(v_files) loop
    v_path := v_file ->> 'path';
    if v_path is null or v_path not like 'incoming/' || v_client_id::text || '/%'
       or (v_file ->> 'category') not in ('land_photos', 'land_documents', 'design_images', 'extra_documents')
       or not exists (select 1 from storage.objects o where o.bucket_id = 'application-files' and o.name = v_path) then
      raise exception 'An uploaded file could not be verified. Please re-attach it.' using errcode = '22023';
    end if;
  end loop;

  loop
    v_ref := 'MVP-' || to_char(now() at time zone 'utc', 'YYMMDD') || '-'
             || upper(substr(md5(gen_random_uuid()::text), 1, 6));
    exit when not exists (select 1 from public.applications where reference = v_ref);
  end loop;

  insert into public.applications (
    reference, client_submission_id, full_name, email, phone, alt_phone,
    preferred_contact, telegram, country, state, city, home_type, bedrooms,
    land_status, land_size, budget, purchase_method, purchase_readiness, needed_by, preferred_currency,
    answers, signature_png, signature_name, signature_date, consent, ip_hash, user_agent
  ) values (
    v_ref, v_client_id, v_name, v_email, v_phone,
    left(nullif(btrim(v_answers ->> 'alt_phone'), ''), 40),
    left(v_answers ->> 'preferred_contact', 60),
    left(nullif(btrim(v_answers ->> 'telegram'), ''), 80),
    left(coalesce(nullif(v_answers ->> 'country_other', ''), v_answers ->> 'country'), 80),
    left(v_answers ->> 'state', 80),
    left(v_answers ->> 'city', 80),
    left(v_answers ->> 'home_type', 80),
    left(v_answers ->> 'bedrooms', 20),
    left(v_answers ->> 'land_status', 120),
    left(case when v_answers ->> 'land_size' = 'Custom size'
              then concat_ws(' ', v_answers ->> 'land_size_custom', v_answers ->> 'land_unit')
              else v_answers ->> 'land_size' end, 80),
    left(case when v_answers ->> 'budget' = 'I would like to specify my own budget'
                then v_cur || ' ' || coalesce(v_answers ->> 'budget_custom', '?')
              when v_answers ->> 'budget' like 'I %' or v_answers ->> 'budget' like '$%'
                then v_answers ->> 'budget'
              else v_cur || ' ' || (v_answers ->> 'budget') end, 80),
    left(v_answers ->> 'purchase_method', 120),
    left(v_answers ->> 'proceed_ready', 120),
    left(v_answers ->> 'needed_by', 80),
    v_cur,
    v_answers, v_sig, v_sig_name, v_sig_date, true, v_ip_hash,
    left(payload ->> 'user_agent', 300)
  )
  returning id, submitted_at into v_app_id, v_submitted;

  insert into public.application_documents (application_id, category, storage_path, file_name, mime_type, size_bytes)
  select v_app_id, f ->> 'category', f ->> 'path',
         left(coalesce(nullif(f ->> 'file_name', ''), 'file'), 200),
         left(f ->> 'mime_type', 100),
         nullif(f ->> 'size', '')::bigint
    from jsonb_array_elements(v_files) f;

  if v_pw is not null then
    insert into public.application_portal_access (application_id, password_hash)
    values (v_app_id, public.hash_portal_password(v_pw));
  end if;

  return jsonb_build_object('reference', v_ref, 'submitted_at', v_submitted,
                            'duplicate', false, 'portal', v_pw is not null);
end;
$$;

revoke all on function public.submit_application(jsonb) from public;
grant execute on function public.submit_application(jsonb) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 6. Customer login: application reference + password
--    Wrong passwords are counted; after 5 the login is locked for 15 minutes.
--    Failures return {ok:false} instead of raising so the counters are saved.
-- ---------------------------------------------------------------------
create or replace function public.customer_login(p_reference text, p_password text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ref     text := upper(regexp_replace(coalesce(p_reference, ''), '\s', '', 'g'));
  v_ip_hash text := public.request_ip_hash();
  v_app_id  uuid;
  v_hash    text;
  v_locked  timestamptz;
  v_token   text;
  v_expires timestamptz := now() + interval '14 days';
  v_generic constant text := 'Incorrect application reference or password.';
begin
  delete from public.portal_login_attempts where attempted_at < now() - interval '1 day';

  if v_ip_hash is not null and (select count(*) from public.portal_login_attempts
       where ip_hash = v_ip_hash and not success and attempted_at > now() - interval '15 minutes') >= 20 then
    return jsonb_build_object('ok', false, 'error', 'Too many login attempts. Please wait 15 minutes and try again.');
  end if;

  if v_ref !~ '^MVP-\d{6}-[0-9A-F]{6}$' or coalesce(p_password, '') = '' or char_length(p_password) > 72 then
    insert into public.portal_login_attempts (ip_hash, success) values (v_ip_hash, false);
    return jsonb_build_object('ok', false, 'error', v_generic);
  end if;

  select a.id into v_app_id from public.applications a where a.reference = v_ref;
  if v_app_id is not null then
    select password_hash, locked_until into v_hash, v_locked
      from public.application_portal_access where application_id = v_app_id;
  end if;

  if v_app_id is null or v_hash is null then
    -- Spend the same time as a real check so references cannot be guessed by timing.
    perform extensions.crypt(p_password, extensions.gen_salt('bf', 10));
    insert into public.portal_login_attempts (ip_hash, success) values (v_ip_hash, false);
    if v_app_id is not null then
      return jsonb_build_object('ok', false, 'error',
        'Online tracking has not been set up for this application yet. Please contact us and we will send you a login code.');
    end if;
    return jsonb_build_object('ok', false, 'error', v_generic);
  end if;

  if v_locked is not null and v_locked > now() then
    insert into public.portal_login_attempts (ip_hash, success) values (v_ip_hash, false);
    return jsonb_build_object('ok', false, 'error',
      'This login is locked for 15 minutes after several wrong passwords. Please try again later or contact us.');
  end if;

  if extensions.crypt(p_password, v_hash) <> v_hash then
    update public.application_portal_access
       set failed_attempts = case when failed_attempts + 1 >= 5 then 0 else failed_attempts + 1 end,
           locked_until    = case when failed_attempts + 1 >= 5 then now() + interval '15 minutes' else null end
     where application_id = v_app_id;
    insert into public.portal_login_attempts (ip_hash, success) values (v_ip_hash, false);
    return jsonb_build_object('ok', false, 'error', v_generic);
  end if;

  update public.application_portal_access
     set failed_attempts = 0, locked_until = null, last_login_at = now()
   where application_id = v_app_id;
  insert into public.portal_login_attempts (ip_hash, success) values (v_ip_hash, true);

  delete from public.customer_sessions where application_id = v_app_id and expires_at <= now();
  delete from public.customer_sessions where token_hash in (
    select token_hash from public.customer_sessions where application_id = v_app_id
     order by created_at desc offset 9);

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.customer_sessions (token_hash, application_id, expires_at)
  values (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_app_id, v_expires);

  return jsonb_build_object('ok', true, 'token', v_token, 'expires_at', v_expires, 'reference', v_ref);
end;
$$;
revoke all on function public.customer_login(text, text) from public;
grant execute on function public.customer_login(text, text) to anon, authenticated;

-- What a logged-in customer can see: ONLY their own application.
-- Internal admin notes are never included.
create or replace function public.customer_portal(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_app_id uuid := public.session_application(p_token);
  v_result jsonb;
begin
  if v_app_id is null then
    return jsonb_build_object('ok', false, 'error', 'session_expired');
  end if;
  update public.customer_sessions set last_seen_at = now()
   where token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');

  select jsonb_build_object(
    'ok', true,
    'application', jsonb_build_object(
      'reference', a.reference, 'status', a.status, 'submitted_at', a.submitted_at, 'updated_at', a.updated_at,
      'full_name', a.full_name, 'email', a.email, 'phone', a.phone, 'preferred_contact', a.preferred_contact,
      'answers', a.answers, 'signature_png', a.signature_png, 'signature_name', a.signature_name,
      'signature_date', a.signature_date, 'preferred_currency', a.preferred_currency,
      'agreed_price', a.agreed_price, 'agreed_currency', a.agreed_currency),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id, 'amount', p.amount, 'currency', p.currency, 'paid_at', p.paid_at, 'method', p.method,
               'transaction_ref', p.transaction_ref, 'note', p.note, 'recorded_at', p.recorded_at,
               'voided_at', p.voided_at, 'void_reason', p.void_reason)
             order by p.paid_at, p.recorded_at)
        from public.payments p where p.application_id = a.id), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(jsonb_build_object('status', h.new_status, 'changed_at', h.changed_at) order by h.changed_at)
        from public.application_status_history h where h.application_id = a.id), '[]'::jsonb),
    'documents', coalesce((
      select jsonb_agg(jsonb_build_object('category', d.category, 'file_name', d.file_name) order by d.uploaded_at)
        from public.application_documents d where d.application_id = a.id), '[]'::jsonb),
    'business', (select to_jsonb(s) - 'id' - 'updated_at' from public.business_settings s where s.id = 1))
  into v_result
  from public.applications a where a.id = v_app_id;

  return v_result;
end;
$$;
revoke all on function public.customer_portal(text) from public;
grant execute on function public.customer_portal(text) to anon, authenticated;

create or replace function public.customer_logout(p_token text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.customer_sessions
   where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex');
$$;
revoke all on function public.customer_logout(text) from public;
grant execute on function public.customer_logout(text) to anon, authenticated;

create or replace function public.customer_change_password(p_token text, p_current text, p_new text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_app_id uuid := public.session_application(p_token);
  v_hash   text;
begin
  if v_app_id is null then
    return jsonb_build_object('ok', false, 'error', 'Your session has expired. Please log in again.');
  end if;
  select password_hash into v_hash from public.application_portal_access where application_id = v_app_id;
  if v_hash is null or extensions.crypt(coalesce(p_current, ''), v_hash) <> v_hash then
    return jsonb_build_object('ok', false, 'error', 'Your current password is not correct.');
  end if;
  if p_new is null or char_length(p_new) < 8 or char_length(p_new) > 72 then
    return jsonb_build_object('ok', false, 'error', 'Your new password must be 8 to 72 characters long.');
  end if;
  update public.application_portal_access
     set password_hash = public.hash_portal_password(p_new), updated_at = now()
   where application_id = v_app_id;
  -- Sign out every other device.
  delete from public.customer_sessions
   where application_id = v_app_id
     and token_hash <> encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.customer_change_password(text, text, text) from public;
grant execute on function public.customer_change_password(text, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 7. Admin: see a customer's login status / issue a new login code
-- ---------------------------------------------------------------------
create or replace function public.admin_portal_info(p_application_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_has    boolean := false;
  v_last   timestamptz;
  v_locked timestamptz;
begin
  if not public.is_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select true, last_login_at, locked_until into v_has, v_last, v_locked
    from public.application_portal_access where application_id = p_application_id;
  return jsonb_build_object(
    'has_password', coalesce(v_has, false),
    'last_login_at', v_last,
    'locked_until', case when v_locked > now() then v_locked end,
    'active_sessions', (select count(*) from public.customer_sessions
                         where application_id = p_application_id and expires_at > now()));
end;
$$;
revoke all on function public.admin_portal_info(uuid) from public, anon;
grant execute on function public.admin_portal_info(uuid) to authenticated;

-- Creates a new random login code, replaces the old password and signs the
-- customer out everywhere. The code is shown to the admin only once.
create or replace function public.admin_issue_portal_code(p_application_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_bytes bytea := extensions.gen_random_bytes(10);
  v_code  text := '';
  i int;
begin
  if not public.is_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if not exists (select 1 from public.applications where id = p_application_id) then
    raise exception 'Application not found' using errcode = '22023';
  end if;
  for i in 0..9 loop
    v_code := v_code || substr(v_alphabet, (get_byte(v_bytes, i) % char_length(v_alphabet)) + 1, 1);
    if i = 4 then v_code := v_code || '-'; end if;
  end loop;
  insert into public.application_portal_access (application_id, password_hash)
  values (p_application_id, public.hash_portal_password(v_code))
  on conflict (application_id) do update
    set password_hash = excluded.password_hash, failed_attempts = 0, locked_until = null, updated_at = now();
  delete from public.customer_sessions where application_id = p_application_id;
  return v_code;
end;
$$;
revoke all on function public.admin_issue_portal_code(uuid) from public, anon;
grant execute on function public.admin_issue_portal_code(uuid) to authenticated;

-- =====================================================================
-- Done.
-- =====================================================================
