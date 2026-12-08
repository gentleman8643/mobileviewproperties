-- =====================================================================
-- Mobile View Properties - UPDATE 3: website messages + admin-set passwords
-- ---------------------------------------------------------------------
-- Run this AFTER updates 1 and 2. SAFE TO RUN MORE THAN ONCE.
-- It only ADDS things: no tables are dropped and no data is deleted.
-- Paste the whole file into Supabase > SQL Editor > New query > Run.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Messages sent from the homepage "Send Us a Message" form
-- ---------------------------------------------------------------------
create table if not exists public.contact_messages (
  id          uuid primary key default gen_random_uuid(),
  full_name   text not null check (char_length(full_name) between 2 and 150),
  email       text not null check (char_length(email) <= 254),
  phone       text not null check (char_length(phone) <= 40),
  address     text check (address is null or char_length(address) <= 300),
  message     text check (message is null or char_length(message) <= 3000),
  status      text not null default 'new' check (status in ('new', 'read', 'replied', 'archived')),
  admin_note  text check (admin_note is null or char_length(admin_note) <= 2000),
  source      text not null default 'homepage',
  created_at  timestamptz not null default now(),
  handled_at  timestamptz,
  handled_by  uuid references auth.users (id) on delete set null,
  ip_hash     text,
  user_agent  text
);
create index if not exists contact_messages_created_idx on public.contact_messages (created_at desc);
create index if not exists contact_messages_status_idx on public.contact_messages (status);
alter table public.contact_messages enable row level security;

drop policy if exists "admins read messages" on public.contact_messages;
create policy "admins read messages" on public.contact_messages
  for select to authenticated using (public.is_admin());

drop policy if exists "admins update messages" on public.contact_messages;
create policy "admins update messages" on public.contact_messages
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

revoke all on public.contact_messages from anon;
revoke insert, delete, truncate on public.contact_messages from authenticated;

-- Admins can only change the status and their private note, never what the visitor wrote.
create or replace function public.contact_messages_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.full_name is distinct from old.full_name or new.email is distinct from old.email
     or new.phone is distinct from old.phone or new.address is distinct from old.address
     or new.message is distinct from old.message or new.created_at is distinct from old.created_at then
    raise exception 'The visitor''s message cannot be edited' using errcode = '22023';
  end if;
  if new.status is distinct from old.status then
    new.handled_at := now();
    new.handled_by := auth.uid();
  end if;
  return new;
end;
$$;

drop trigger if exists contact_messages_guard_trg on public.contact_messages;
create trigger contact_messages_guard_trg
  before update on public.contact_messages
  for each row execute function public.contact_messages_guard();

-- The ONLY way visitors can send a message: validated, with spam protection.
create or replace function public.submit_contact_message(payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name    text := nullif(btrim(payload ->> 'full_name'), '');
  v_email   text := lower(nullif(btrim(payload ->> 'email'), ''));
  v_phone   text := nullif(btrim(payload ->> 'phone'), '');
  v_address text := nullif(btrim(payload ->> 'address'), '');
  v_message text := nullif(btrim(payload ->> 'message'), '');
  v_ip_hash text := public.request_ip_hash();
  v_id      uuid;
begin
  if coalesce(payload ->> 'hp', '') <> '' then
    raise exception 'Message rejected' using errcode = '22023';
  end if;
  if coalesce((payload ->> 'elapsed_ms')::bigint, 0) < 3000 then
    raise exception 'Message rejected: form sent too quickly' using errcode = '22023';
  end if;
  if v_name is null or char_length(v_name) not between 2 and 150 then
    raise exception 'Please enter your full name' using errcode = '22023';
  end if;
  if v_email is null or char_length(v_email) > 254 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Please enter a valid email address' using errcode = '22023';
  end if;
  if v_phone is null or char_length(v_phone) not between 6 and 40 or v_phone !~ '^[0-9+()\-.\s]+$' then
    raise exception 'Please enter a valid phone number' using errcode = '22023';
  end if;
  if char_length(coalesce(v_address, '')) > 300 then
    raise exception 'The address is too long' using errcode = '22023';
  end if;
  if char_length(coalesce(v_message, '')) > 3000 then
    raise exception 'Please keep your message under 3000 characters' using errcode = '22023';
  end if;
  if (select count(*) from public.contact_messages
       where lower(email) = v_email and created_at > now() - interval '24 hours') >= 5 then
    raise exception 'We already received several messages from this email today. We will be in touch soon.' using errcode = '22023';
  end if;
  if v_ip_hash is not null and (select count(*) from public.contact_messages
       where ip_hash = v_ip_hash and created_at > now() - interval '1 hour') >= 6 then
    raise exception 'Too many messages from this connection. Please try again later.' using errcode = '22023';
  end if;

  insert into public.contact_messages (full_name, email, phone, address, message, ip_hash, user_agent)
  values (v_name, v_email, v_phone, v_address, v_message, v_ip_hash, left(payload ->> 'user_agent', 300))
  returning id into v_id;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.submit_contact_message(jsonb) from public;
grant execute on function public.submit_contact_message(jsonb) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. Admin sets a specific password for a customer's tracking login
--    (for customers who applied before logins existed, or who forgot it).
-- ---------------------------------------------------------------------
create or replace function public.admin_set_portal_password(p_application_id uuid, p_password text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if not exists (select 1 from public.applications where id = p_application_id) then
    raise exception 'Application not found' using errcode = '22023';
  end if;
  if p_password is null or char_length(p_password) < 8 or char_length(p_password) > 72 then
    raise exception 'The password must be 8 to 72 characters long' using errcode = '22023';
  end if;
  insert into public.application_portal_access (application_id, password_hash)
  values (p_application_id, public.hash_portal_password(p_password))
  on conflict (application_id) do update
    set password_hash = excluded.password_hash, failed_attempts = 0, locked_until = null, updated_at = now();
  -- Log the customer out everywhere so only the new password works.
  delete from public.customer_sessions where application_id = p_application_id;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.admin_set_portal_password(uuid, text) from public, anon;
grant execute on function public.admin_set_portal_password(uuid, text) to authenticated;

-- =====================================================================
-- Done.
-- =====================================================================
