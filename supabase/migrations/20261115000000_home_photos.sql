-- =====================================================================
-- Mobile View Properties - UPDATE 4: shared home photos
-- ---------------------------------------------------------------------
-- Each application gets a "Home photos" area:
--   * the customer (logged in to the portal) and the admin can both upload
--     and both can see every photo
--   * only the admin can delete; a deleted photo goes to "Recently deleted"
--     and is removed permanently after 7 days (it can be restored until then)
-- Run AFTER updates 1-3. SAFE TO RUN MORE THAN ONCE. Only ADDS things.
-- Paste the whole file into Supabase > SQL Editor > New query > Run.
-- =====================================================================

create table if not exists public.application_photos (
  id               uuid primary key default gen_random_uuid(),
  application_id   uuid not null references public.applications (id) on delete cascade,
  storage_path     text not null unique,
  file_name        text not null check (char_length(file_name) between 1 and 200),
  mime_type        text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif')),
  size_bytes       bigint check (size_bytes is null or size_bytes between 1 and 10485760),
  caption          text check (caption is null or char_length(caption) <= 300),
  uploaded_by_role text not null check (uploaded_by_role in ('customer', 'admin')),
  uploaded_by_name text,
  uploaded_at      timestamptz not null default now(),
  deleted_at       timestamptz,
  deleted_by       uuid references auth.users (id) on delete set null
);
create index if not exists application_photos_app_idx on public.application_photos (application_id, uploaded_at);
create index if not exists application_photos_deleted_idx on public.application_photos (deleted_at) where deleted_at is not null;
alter table public.application_photos enable row level security;

drop policy if exists "admins read photos" on public.application_photos;
create policy "admins read photos" on public.application_photos
  for select to authenticated using (public.is_admin());
-- All changes go through the functions below.
revoke all on public.application_photos from anon;
revoke insert, update, delete, truncate on public.application_photos from authenticated;

-- ---------------------------------------------------------------------
-- File storage rules (private bucket "application-files")
-- ---------------------------------------------------------------------
-- Admins may upload into photos/<application id>/...
drop policy if exists "admins upload photos" on storage.objects;
create policy "admins upload photos" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'application-files' and public.is_admin() and name like 'photos/%');

-- Files can only be removed once their photo has been in "Recently deleted"
-- for 7 full days - this rule is enforced by the database, even for admins.
drop policy if exists "admins purge expired photos" on storage.objects;
create policy "admins purge expired photos" on storage.objects
  for delete to authenticated
  using (bucket_id = 'application-files' and public.is_admin()
         and exists (select 1 from public.application_photos p
                      where p.storage_path = storage.objects.name
                        and p.deleted_at is not null
                        and p.deleted_at <= now() - interval '7 days'));

-- ---------------------------------------------------------------------
-- Shared checks for newly uploaded files
-- ---------------------------------------------------------------------
create or replace function public.register_photos(p_app_id uuid, p_files jsonb, p_role text, p_name text, p_prefix text)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_file jsonb;
  v_path text;
  v_mime text;
  v_count int := 0;
begin
  if p_files is null or jsonb_typeof(p_files) <> 'array' or jsonb_array_length(p_files) = 0 then
    raise exception 'No photos were sent' using errcode = '22023';
  end if;
  if jsonb_array_length(p_files) > 10 then
    raise exception 'Please upload at most 10 photos at a time' using errcode = '22023';
  end if;
  if (select count(*) from public.application_photos where application_id = p_app_id and deleted_at is null)
     + jsonb_array_length(p_files) > 60 then
    raise exception 'This application already has the maximum of 60 photos' using errcode = '22023';
  end if;
  for v_file in select * from jsonb_array_elements(p_files) loop
    v_path := v_file ->> 'path';
    v_mime := lower(coalesce(v_file ->> 'mime_type', ''));
    if v_path is null or v_path not like p_prefix || '%' or v_path ~ '\.\.' then
      raise exception 'A photo could not be verified. Please try again.' using errcode = '22023';
    end if;
    if v_mime not in ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif') then
      raise exception 'Only JPG, PNG, WebP or HEIC photos can be uploaded' using errcode = '22023';
    end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'application-files' and o.name = v_path)
       or exists (select 1 from public.application_photos where storage_path = v_path)
       or exists (select 1 from public.application_documents where storage_path = v_path) then
      raise exception 'A photo could not be verified. Please try again.' using errcode = '22023';
    end if;
    insert into public.application_photos (application_id, storage_path, file_name, mime_type, size_bytes, caption,
                                           uploaded_by_role, uploaded_by_name)
    values (p_app_id, v_path,
            left(coalesce(nullif(btrim(v_file ->> 'file_name'), ''), 'photo'), 200), v_mime,
            nullif(v_file ->> 'size', '')::bigint,
            nullif(left(btrim(coalesce(v_file ->> 'caption', '')), 300), ''),
            p_role, left(p_name, 120));
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.register_photos(uuid, jsonb, text, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Customer functions (use the portal login token)
-- ---------------------------------------------------------------------
-- Customers upload the file into incoming/<random id>/... first (allowed by the
-- existing upload rule), then call this to attach it to their own application.
create or replace function public.customer_add_photos(p_token text, p_files jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_app_id uuid := public.session_application(p_token);
  v_name   text;
  v_n      int;
begin
  if v_app_id is null then
    return jsonb_build_object('ok', false, 'error', 'Your session has ended. Please log in again.');
  end if;
  if (select count(*) from public.application_photos
       where application_id = v_app_id and uploaded_by_role = 'customer'
         and uploaded_at > now() - interval '1 hour') >= 30 then
    return jsonb_build_object('ok', false, 'error', 'You have uploaded a lot of photos in the last hour. Please try again later.');
  end if;
  select full_name into v_name from public.applications where id = v_app_id;
  v_n := public.register_photos(v_app_id, p_files, 'customer', v_name, 'incoming/');
  return jsonb_build_object('ok', true, 'added', v_n);
end;
$$;
revoke all on function public.customer_add_photos(text, jsonb) from public;
grant execute on function public.customer_add_photos(text, jsonb) to anon, authenticated;

-- File locations of the customer's visible photos. Used by the website server
-- (/api/portal-photos) to create short-lived private viewing links.
create or replace function public.customer_photo_paths(p_token text)
returns table (id uuid, storage_path text)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, p.storage_path from public.application_photos p
   where p.application_id = public.session_application(p_token) and p.deleted_at is null;
$$;
revoke all on function public.customer_photo_paths(text) from public;
grant execute on function public.customer_photo_paths(text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- Admin functions
-- ---------------------------------------------------------------------
create or replace function public.admin_add_photos(p_application_id uuid, p_files jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
  v_n    int;
begin
  if not public.is_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if not exists (select 1 from public.applications where id = p_application_id) then
    raise exception 'Application not found' using errcode = '22023';
  end if;
  select username into v_name from public.admin_users where user_id = auth.uid();
  v_n := public.register_photos(p_application_id, p_files, 'admin', coalesce(v_name, 'admin'),
                                'photos/' || p_application_id::text || '/');
  return jsonb_build_object('ok', true, 'added', v_n);
end;
$$;
revoke all on function public.admin_add_photos(uuid, jsonb) from public, anon;
grant execute on function public.admin_add_photos(uuid, jsonb) to authenticated;

-- Delete = move to "Recently deleted". Hidden from the customer straight away.
create or replace function public.admin_delete_photo(p_photo_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  update public.application_photos set deleted_at = now(), deleted_by = auth.uid()
   where id = p_photo_id and deleted_at is null;
  if not found then
    raise exception 'Photo not found or already deleted' using errcode = '22023';
  end if;
  return jsonb_build_object('ok', true, 'purge_after', now() + interval '7 days');
end;
$$;
revoke all on function public.admin_delete_photo(uuid) from public, anon;
grant execute on function public.admin_delete_photo(uuid) to authenticated;

create or replace function public.admin_restore_photo(p_photo_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  update public.application_photos p set deleted_at = null, deleted_by = null
   where p.id = p_photo_id and p.deleted_at is not null
     and exists (select 1 from storage.objects o where o.bucket_id = 'application-files' and o.name = p.storage_path);
  if not found then
    raise exception 'This photo can no longer be restored' using errcode = '22023';
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.admin_restore_photo(uuid) from public, anon;
grant execute on function public.admin_restore_photo(uuid) to authenticated;

-- Photos deleted 7+ days ago: their files are removed first (by the dashboard
-- or the daily clean-up), then this removes the records whose file is gone.
create or replace function public.finish_photo_purge()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n int;
begin
  if not (public.is_admin() or coalesce(auth.role(), '') = 'service_role') then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  delete from public.application_photos p
   where p.deleted_at is not null and p.deleted_at <= now() - interval '7 days'
     and not exists (select 1 from storage.objects o where o.bucket_id = 'application-files' and o.name = p.storage_path);
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.finish_photo_purge() from public, anon;
grant execute on function public.finish_photo_purge() to authenticated, service_role;

-- ---------------------------------------------------------------------
-- customer_portal: same as update 2, plus the visible photos
-- ---------------------------------------------------------------------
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
    'photos', coalesce((
      select jsonb_agg(jsonb_build_object('id', ph.id, 'file_name', ph.file_name, 'caption', ph.caption,
               'uploaded_by_role', ph.uploaded_by_role, 'uploaded_at', ph.uploaded_at) order by ph.uploaded_at desc)
        from public.application_photos ph where ph.application_id = a.id and ph.deleted_at is null), '[]'::jsonb),
    'business', (select to_jsonb(s) - 'id' - 'updated_at' from public.business_settings s where s.id = 1))
  into v_result
  from public.applications a where a.id = v_app_id;

  return v_result;
end;
$$;
revoke all on function public.customer_portal(text) from public;
grant execute on function public.customer_portal(text) to anon, authenticated;

-- =====================================================================
-- Done.
-- =====================================================================
