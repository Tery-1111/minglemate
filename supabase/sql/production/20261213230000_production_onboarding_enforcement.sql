-- PRODUCTION RECORD (not a migration). Applied by direct SQL on 2026-12-13 to
-- production project mhdjnhiqahsllbczbzpk (minglemate). Staging has NOT received it.
-- What it does: adds onboarding_missing_row(), onboarding_status() and
-- finalize_onboarding(), and adds rules (e) and (f) to guard_users_client_update():
--   (e) a client may only set profile_status to 'active' when onboarding is complete;
--   (f) a complete, active profile cannot be edited into an incomplete one.
-- Also applied separately on the same day (data only, not in this file): the three
-- legacy accounts d0bf0e6b, 5042595c and 14431c33 were reset from 'active' to 'incomplete'.
-- To undo: restore guard_users_client_update() without rules (e) and (f), then
-- drop function public.finalize_onboarding(), public.onboarding_status(),
-- public.onboarding_missing_row(public.users).


-- 1. Single source of truth: which required items are missing for a users row, in flow order.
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
  -- A signed-in user may only evaluate their own row. Direct database and
  -- service-role callers have no auth.uid() and may evaluate any row.
  if auth.uid() is not null and auth.uid() is distinct from r.id then
    raise exception 'not allowed to evaluate another user' using errcode = 'insufficient_privilege';
  end if;

  if not exists (select 1 from auth.users a where a.id = r.id and a.email_confirmed_at is not null) then
    m := array_append(m, 'email_confirmed'::text);
  end if;

  -- basics
  if nullif(btrim(coalesce(r.full_name, '')), '') is null then m := array_append(m, 'full_name'::text); end if;
  if r.age is null or r.age < 18 then m := array_append(m, 'age'::text); end if;
  if r.gender is null or r.gender not in ('male', 'female') then m := array_append(m, 'gender'::text); end if;
  if nullif(btrim(coalesce(r.residence_type, '')), '') is null then m := array_append(m, 'residence_type'::text); end if;
  if r.campus_id is null then m := array_append(m, 'campus'::text); end if;

  -- interests
  if coalesce(array_length(r.interests, 1), 0) < 3 then m := array_append(m, 'interests'::text); end if;

  -- section 1 (the flag itself is verified against the 50 stored answers by enforce_section1_completion)
  if r.section1_complete is not true then m := array_append(m, 'section1'::text); end if;

  -- bio and contact
  if char_length(btrim(coalesce(r.bio, ''))) < 50 then m := array_append(m, 'bio'::text); end if;
  if nullif(btrim(coalesce(r.phone, '')), '') is null then m := array_append(m, 'phone'::text); end if;
  if nullif(btrim(coalesce(r.whatsapp_number, '')), '') is null then m := array_append(m, 'whatsapp_number'::text); end if;

  -- photos (last)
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

-- 2. What the app asks: where am I, what is missing, what is the next step.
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
    when m[1] in ('bio', 'phone', 'whatsapp_number') then 'contact'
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
      jsonb_build_object('key', 'contact', 'done', not (m && array['bio', 'phone', 'whatsapp_number']::text[])),
      jsonb_build_object('key', 'photos', 'done', not (m && array['photo_facial', 'photo_full_body']::text[]))
    )
  );
end;
$fn$;

-- 3. Activation: only succeeds when nothing is missing. Safe to call repeatedly.
create or replace function public.finalize_onboarding()
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $fn$
declare
  r public.users;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;

  select * into r from public.users where id = auth.uid();
  if found
     and coalesce(r.profile_status, 'incomplete') = 'incomplete'
     and cardinality(public.onboarding_missing_row(r)) = 0 then
    update public.users set profile_status = 'active' where id = auth.uid();
  end if;

  return public.onboarding_status();
end;
$fn$;

-- 4. Grants: signed-in users only.
revoke all on function public.onboarding_missing_row(public.users) from public, anon;
revoke all on function public.onboarding_status() from public, anon;
revoke all on function public.finalize_onboarding() from public, anon;
grant execute on function public.onboarding_missing_row(public.users) to authenticated, service_role;
grant execute on function public.onboarding_status() to authenticated, service_role;
grant execute on function public.finalize_onboarding() to authenticated, service_role;

-- 5. The lock: the existing client-update guard gains two rules (e) and (f).
create or replace function public.guard_users_client_update()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
declare
  v_next_profile_status text := coalesce(new.profile_status, 'incomplete');
  v_jwt_role             text;
  v_jwt_uid              uuid;
  v_trusted_session      boolean;
begin
  -- Trust boundary: the verified request JWT. current_user is deliberately NOT
  -- part of this chain — a SECURITY DEFINER function rewrites it for the caller.
  v_jwt_role := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  );

  begin
    v_jwt_uid := auth.uid();
  exception when others then
    v_jwt_uid := null;  -- auth schema absent (bare database, migration runner)
  end;

  -- The only session-layer bypass: a direct database session, identified by
  -- the login role (session_user), never by current_user.
  v_trusted_session :=
    v_jwt_role is null
    and session_user in ('postgres', 'supabase_admin');

  if v_jwt_role = 'service_role' or v_trusted_session then
    return new;  -- server-side writer (payment callback, admin RPC, definer triggers)
  end if;

  -- Fail closed. A known end-user role without an identity is not a trusted
  -- server writer; it is a request that lost its subject claim.
  if v_jwt_role is distinct from 'authenticated' or v_jwt_uid is null then
    raise exception
      'this request is not authorised to modify public.users'
      using errcode = 'insufficient_privilege';
  end if;

  -- a. Allowed profile_status vocabulary.
  if v_next_profile_status not in ('incomplete', 'active', 'paused') then
    raise exception
      'profile_status must be one of incomplete, active, paused (got %)',
      v_next_profile_status
      using errcode = 'check_violation';
  end if;

  -- b. No self-reactivation out of an administrator suspension.
  if v_next_profile_status = 'active'
     and coalesce(old.profile_status, 'incomplete') is distinct from 'active'
     and (
          coalesce(old.status, 'active') is distinct from 'active'
       or coalesce(old.profile_status, 'incomplete') = 'suspended'
     )
  then
    raise exception
      'this account is suspended and cannot be reactivated from the client'
      using errcode = 'insufficient_privilege';
  end if;

  -- c. status is server-owned.
  if coalesce(new.status, 'active') is distinct from coalesce(old.status, 'active') then
    raise exception
      'status is server-owned and cannot be changed from the client'
      using errcode = 'insufficient_privilege';
  end if;

  -- d. reputation_score is server-owned.
  if coalesce(new.reputation_score, 0) is distinct from coalesce(old.reputation_score, 0) then
    raise exception
      'reputation_score is server-owned and cannot be changed from the client'
      using errcode = 'insufficient_privilege';
  end if;

  -- e. Becoming active requires a complete onboarding.
  if v_next_profile_status = 'active'
     and coalesce(old.profile_status, 'incomplete') is distinct from 'active'
     and cardinality(public.onboarding_missing_row(new)) > 0
  then
    raise exception
      'finish every onboarding step before your profile can go active; missing: %',
      array_to_string(public.onboarding_missing_row(new), ', ')
      using errcode = 'check_violation';
  end if;

  -- f. A complete, active profile cannot be edited into an incomplete one.
  --    Applies only when the stored row was complete, so legacy rows are not trapped.
  if v_next_profile_status = 'active'
     and coalesce(old.profile_status, 'incomplete') = 'active'
     and cardinality(public.onboarding_missing_row(old)) = 0
     and cardinality(public.onboarding_missing_row(new)) > 0
  then
    raise exception
      'this change would leave your profile incomplete; missing: %',
      array_to_string(public.onboarding_missing_row(new), ', ')
      using errcode = 'check_violation';
  end if;

  return new;
end;
$function$;
