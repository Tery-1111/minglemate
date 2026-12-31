-- Staging/fresh copy of supabase/sql/production/20261231190000_production_structured_public_profile.sql
-- Idempotent. Production itself is maintained by supabase/sql/production/.

-- PRODUCTION: hide user-authored free text from other users.
-- Apply AFTER 20261231180000_production_admin_phase0_security.sql.
-- Re-runnable. Existing bio and prompt answers stay on the row for the
-- owner (my_profile) and admins. They are not deleted.
--
-- STATUS: NOT APPLIED. Production is hand-applied.
-- Matching copy: supabase/migrations/20261231190000_structured_public_profile.sql
--
-- ROLLBACK (commented):
-- /*
-- grant select (bio, profile_prompts) on public.users to authenticated;
-- drop trigger if exists trg_guard_display_name on public.users;
-- */

-- Other users read profiles_public. Drop the free-text bio from that view.
-- Interests, looking_for and residence_type are already predefined choices.
drop view if exists public.profiles_public;
create view public.profiles_public
with (security_invoker = true) as
select
  id, full_name, age, gender, interests, campus_id, residence_type,
  profile_status, section1_complete, created_at
from public.users;

revoke all on public.profiles_public from anon, authenticated, public;
grant select on public.profiles_public to authenticated, service_role;

-- Direct table reads must not return bio or prompt answers to other users.
-- Live policy "Allow public read access for active profiles" still lets a
-- signed-in user select granted columns of every active row, so the column
-- revoke is required in addition to dropping bio from profiles_public.
-- The owner still reads them through my_profile(), which is SECURITY DEFINER.
revoke select (bio, profile_prompts) on public.users from public, anon, authenticated;

-- Keep the active-profile read path for non-private columns, but only for
-- signed-in users. Anon must not inherit the public-role policy.
drop policy if exists "Allow public read access for active profiles" on public.users;
create policy "Allow public read access for active profiles" on public.users
  for select to authenticated
  using ((profile_status = 'active') or (auth.uid() = id));

-- New public profile writes cannot add free-text bios. Existing bios stay.
create or replace function public.guard_display_name()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_role text;
  v_name text;
begin
  v_role := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  );

  if v_role = 'authenticated' and tg_op = 'UPDATE' and new.bio is distinct from old.bio then
    raise exception 'bio is private and cannot be changed from the client'
      using errcode = 'insufficient_privilege';
  end if;

  if new.full_name is not null
     and (tg_op = 'INSERT' or new.full_name is distinct from old.full_name) then
    v_name := btrim(new.full_name);
    if char_length(v_name) < 2 or char_length(v_name) > 60
       or v_name !~ '^[A-Za-z][A-Za-z'' -]{0,58}[A-Za-z]$'
       or v_name ~* '(https?:|www\.|@|[0-9]{7,})' then
      raise exception 'full_name failed validation' using errcode = 'check_violation';
    end if;
  end if;

  if new.looking_for is not null
     and new.looking_for not in ('something_serious','something_casual','still_figuring_it_out','new_friends') then
    raise exception 'looking_for must be a predefined choice' using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_display_name on public.users;
create trigger trg_guard_display_name
  before insert or update on public.users
  for each row execute function public.guard_display_name();

revoke all on function public.guard_display_name() from public, anon, authenticated;
revoke update (bio) on public.users from anon, authenticated;

-- Onboarding no longer requires a free-text bio. Phone and WhatsApp stay.
create or replace function public.onboarding_missing_row(r public.users)
returns text[]
language plpgsql
stable
security definer
set search_path = public, auth
as $fn$
declare
  m text[] := '{}'::text[];
begin
  if auth.uid() is not null and auth.uid() is distinct from r.id then
    raise exception 'not allowed to evaluate another user' using errcode = 'insufficient_privilege';
  end if;

  if not exists (select 1 from auth.users a where a.id = r.id and a.email_confirmed_at is not null) then
    m := array_append(m, 'email_confirmed'::text);
  end if;

  if nullif(btrim(coalesce(r.full_name, '')), '') is null then m := array_append(m, 'full_name'::text); end if;
  if r.age is null or r.age < 18 then m := array_append(m, 'age'::text); end if;
  if r.gender is null or r.gender not in ('male', 'female') then m := array_append(m, 'gender'::text); end if;
  if nullif(btrim(coalesce(r.residence_type, '')), '') is null then m := array_append(m, 'residence_type'::text); end if;
  if r.campus_id is null then m := array_append(m, 'campus'::text); end if;
  if coalesce(array_length(r.interests, 1), 0) < 3 then m := array_append(m, 'interests'::text); end if;
  if r.section1_complete is not true then m := array_append(m, 'section1'::text); end if;
  if nullif(btrim(coalesce(r.phone, '')), '') is null then m := array_append(m, 'phone'::text); end if;
  if nullif(btrim(coalesce(r.whatsapp_number, '')), '') is null then m := array_append(m, 'whatsapp_number'::text); end if;

  if not exists (select 1 from public.photos p
                  where p.user_id = r.id and p.photo_type = 'facial'
                    and nullif(btrim(coalesce(p.photo_url, '')), '') is not null) then
    m := array_append(m, 'photo_facial'::text);
  end if;
  if not exists (select 1 from public.photos p
                  where p.user_id = r.id and p.photo_type = 'full_body'
                    and nullif(btrim(coalesce(p.photo_url, '')), '') is not null) then
    m := array_append(m, 'photo_full_body'::text);
  end if;

  return m;
end;
$fn$;

create or replace function public.onboarding_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, auth
as $fn$
declare
  r public.users;
  m text[];
  nxt text;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;

  select * into r from public.users where id = auth.uid();
  if not found then
    return jsonb_build_object('complete', false, 'active', false, 'next_step', 'no_profile_row',
                              'missing', '[]'::jsonb, 'steps', '[]'::jsonb, 'profile_status', null);
  end if;

  m := public.onboarding_missing_row(r);

  nxt := case
    when cardinality(m) = 0 then null
    when m[1] = 'email_confirmed' then 'verify_email'
    when m[1] in ('full_name', 'age', 'gender', 'residence_type', 'campus') then 'basics'
    when m[1] = 'interests' then 'interests'
    when m[1] = 'section1' then 'section1'
    when m[1] in ('phone', 'whatsapp_number') then 'contact'
    else 'photos'
  end;

  return jsonb_build_object(
    'complete', cardinality(m) = 0,
    'active', r.profile_status = 'active',
    'profile_status', r.profile_status,
    'next_step', nxt,
    'missing', to_jsonb(m),
    'steps', jsonb_build_array(
      jsonb_build_object('key', 'verify_email', 'done', not (m && array['email_confirmed']::text[])),
      jsonb_build_object('key', 'basics', 'done', not (m && array['full_name', 'age', 'gender', 'residence_type', 'campus']::text[])),
      jsonb_build_object('key', 'interests', 'done', not (m && array['interests']::text[])),
      jsonb_build_object('key', 'section1', 'done', not (m && array['section1']::text[])),
      jsonb_build_object('key', 'contact', 'done', not (m && array['phone', 'whatsapp_number']::text[])),
      jsonb_build_object('key', 'photos', 'done', not (m && array['photo_facial', 'photo_full_body']::text[]))
    )
  );
end;
$fn$;

-- Report text is for admins. Users insert; they do not read report rows.
revoke select on public.reports from anon, authenticated;
