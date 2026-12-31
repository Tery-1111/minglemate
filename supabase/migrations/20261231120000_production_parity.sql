-- Forward parity: bring a chain-built, staging, or fresh database up to
-- the live production shape and the owner's current decisions.
--
-- Idempotent. Does not rewrite earlier recorded versions. Production itself
-- is maintained by supabase/sql/production/, not by replaying this chain.
--
-- Covers:
--   * onboarding_status() / finalize_onboarding()
--   * Section 1 users UPDATE grants
--   * narrowed profiles_public (no revoked section2 entitlement columns)
--   * complete_force_connect consent snapshot; EXECUTE revoked from authenticated
--     on complete_force_connect and complete_connect_unlock
--   * weekly unmatch + is_section2_partner unmatched-conversation guard
--   * private user-photos bucket and can_view_user_photos()
--   * messages UPDATE limited to read, notifications INSERT lockdown,
--     anon SELECT removed from photos/user_photos, engagement_metrics,
--     notifications/messages realtime publication
--   * bot-only messages inserts (is_bot = true), matching production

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


-- Ensure the client-update guard trigger exists on chain-built databases.
drop trigger if exists trg_guard_users_client_update on public.users;
create trigger trg_guard_users_client_update
  before update on public.users
  for each row execute function public.guard_users_client_update();

-- ------------------------------------------------------------
-- Section 1 UPDATE grants (production hotfix 2026-11-14)
-- ------------------------------------------------------------
grant update (section1_progress, section1_complete, section1_last_edited)
  on public.users to authenticated;

-- ------------------------------------------------------------
-- Narrow profiles_public so security_invoker SELECT no longer
-- reads revoked section2_unlocked / section2_free_expires_at.
-- ------------------------------------------------------------
create or replace view public.profiles_public
with (security_invoker = true) as
select
  id, full_name, age, gender, bio, interests, campus_id,
  residence_type, profile_status, section1_complete, created_at
from public.users;

revoke all on public.profiles_public from anon;
revoke all on public.profiles_public from authenticated;
grant select on public.profiles_public to authenticated;

-- ------------------------------------------------------------
-- Force Connect writes a consent-filtered contact snapshot.
-- Clients cannot execute the payment completion RPCs.
-- ------------------------------------------------------------
create or replace function public.complete_force_connect(intent_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  it public.payment_intents;
  buyer public.users;
  target public.users;
  pair_a uuid;
  pair_b uuid;
  affected_rows integer;
begin
  select pi.* into it
  from public.payment_intents pi
  where pi.id = intent_id
  for update;

  if it.id is null
     or it.purpose <> 'force_connect'
     or it.recipient_user_id is null
     or it.status <> 'succeeded' then
    return;
  end if;

  select u.* into buyer from public.users u where u.id = it.user_id;
  select u.* into target from public.users u where u.id = it.recipient_user_id;

  if buyer.id is null or target.id is null or buyer.id = target.id then
    return;
  end if;

  pair_a := least(buyer.id, target.id);
  pair_b := greatest(buyer.id, target.id);

  insert into public.connect_unlocks (
    buyer_id, seller_id, tier, amount, payment_intent_id,
    phone, whatsapp_number, email, social_instagram, social_x, social_tiktok
  )
  select buyer.id, target.id, 'qrashe', it.amount, it.id,
    case when target.share_phone then target.phone end,
    case when target.share_whatsapp then target.whatsapp_number end,
    case when target.share_email then target.email end,
    case when target.share_social_instagram then target.social_instagram end,
    case when target.share_social_x then target.social_x end,
    case when target.share_social_tiktok then target.social_tiktok end
  on conflict (buyer_id, seller_id) do nothing;

  if exists (
    select 1 from public.conversations c
    where c.user_a_id = pair_a
      and c.user_b_id = pair_b
      and c.match_tier = 'qrashe'
      and c.status = 'active'
  ) then
    return;
  end if;

  update public.matches m
  set status = 'matched',
      is_visible = true,
      last_interaction_at = now()
  where (m.user_a_id = pair_a and m.user_b_id = pair_b)
     or (m.user_a_id = pair_b and m.user_b_id = pair_a);

  get diagnostics affected_rows = row_count;

  if affected_rows = 0 then
    insert into public.matches (
      user_a_id, user_b_id, status, is_visible, compatibility_score
    )
    values (pair_a, pair_b, 'matched', true, 0);
  end if;

  insert into public.conversations (
    user_a_id, user_b_id, match_tier, status, locked_at
  )
  values (pair_a, pair_b, 'qrashe', 'active', null)
  on conflict (user_a_id, user_b_id) do update
    set status = 'active',
        locked_at = null,
        match_tier = 'qrashe';

  insert into public.messages (sender_id, recipient_id, content, is_bot)
  values (
    buyer.id, target.id,
    '⚡ ' || buyer.full_name || ' sent you a Force Connect. You are now matched.',
    true
  );

  insert into public.notifications (user_id, message)
  values (
    target.id,
    '⚡ Force Connect: ' || buyer.full_name || ' connected with you.'
  );
end;
$$;

revoke all on function public.complete_force_connect(uuid) from public, anon, authenticated;
grant execute on function public.complete_force_connect(uuid) to service_role;

revoke all on function public.complete_connect_unlock(uuid) from public, anon, authenticated;
grant execute on function public.complete_connect_unlock(uuid) to service_role;

-- ------------------------------------------------------------
-- Weekly unmatching, including the unmatched-conversation guard
-- ------------------------------------------------------------
create or replace function public.is_section2_partner(a uuid, b uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select a is not null and b is not null and a <> b
    and (auth.role() is distinct from 'authenticated' or auth.uid() = a or auth.uid() = b)
    and not exists (
      select 1 from public.user_blocks ub
      where (ub.blocker_id = a and ub.blocked_id = b)
         or (ub.blocker_id = b and ub.blocked_id = a)
    )
    and not exists (
      select 1 from public.conversations c
      where c.status = 'unmatched'
        and ((c.user_a_id = a and c.user_b_id = b)
          or (c.user_a_id = b and c.user_b_id = a))
    )
    and (
      exists (
        select 1 from public.match_history mh
        where (mh.user_id = a and (mh.tier1_match_id = b or mh.tier2_match_id = b))
           or (mh.user_id = b and (mh.tier1_match_id = a or mh.tier2_match_id = a))
      )
      or exists (
        select 1 from public.matches m
        where m.status in ('active','matched')
          and ((m.user_a_id = a and m.user_b_id = b)
            or (m.user_a_id = b and m.user_b_id = a))
      )
    );
$$;

revoke all on function public.is_section2_partner(uuid, uuid) from public, anon;
grant execute on function public.is_section2_partner(uuid, uuid) to authenticated, service_role;

create or replace function public.unmatch_conversation(other_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  pair_a uuid;
  pair_b uuid;
  tier text;
begin
  if me is null or other_user_id is null or me = other_user_id then
    raise exception 'Not authenticated';
  end if;
  if not public.users_are_paired(me, other_user_id) then
    raise exception 'You are not matched with this person';
  end if;
  if exists (
    select 1 from public.connect_unlocks cu
    where (cu.buyer_id = me and cu.seller_id = other_user_id)
       or (cu.buyer_id = other_user_id and cu.seller_id = me)
  ) then
    raise exception 'Cannot unmatch after Connect';
  end if;

  pair_a := least(me, other_user_id);
  pair_b := greatest(me, other_user_id);
  tier := case
    when exists (
      select 1 from public.match_history mh
      where (mh.user_id = me and mh.tier2_match_id = other_user_id)
         or (mh.user_id = other_user_id and mh.tier2_match_id = me)
    ) then 'tier2'
    else 'tier1'
  end;

  insert into public.conversations (user_a_id, user_b_id, match_tier, status)
  values (pair_a, pair_b, tier, 'unmatched')
  on conflict (user_a_id, user_b_id) do update
    set status = 'unmatched'
    where public.conversations.status = 'active';

  update public.matches
  set status = 'discarded', discarded_at = now()
  where status in ('matched', 'active')
    and ((user_a_id = pair_a and user_b_id = pair_b)
      or (user_a_id = pair_b and user_b_id = pair_a));
end;
$$;

revoke all on function public.unmatch_conversation(uuid) from public, anon;
grant execute on function public.unmatch_conversation(uuid) to authenticated, service_role;

-- ------------------------------------------------------------
-- Private user-photos bucket and authorized reads
-- ------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('user-photos', 'user-photos', false)
on conflict (id) do update set public = false;

insert into storage.buckets (id, name, public)
values ('profile_photos', 'profile_photos', false)
on conflict (id) do update set public = false;

create or replace function public.can_view_user_photos(owner_text text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  owner uuid;
begin
  if me is null or owner_text is null
     or owner_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  owner := owner_text::uuid;
  if owner = me then return true; end if;
  if public.is_section2_partner(me, owner) then return true; end if;
  if exists (select 1 from public.discover_candidates() c where c.id = owner) then return true; end if;
  return false;
end;
$$;

revoke all on function public.can_view_user_photos(text) from public, anon;
grant execute on function public.can_view_user_photos(text) to authenticated, service_role;

drop policy if exists "profile_photos_public_read_user_photos" on storage.objects;
drop policy if exists "Public Read Access for Profile Media" on storage.objects;
drop policy if exists "profile_photos_public_read" on storage.objects;
drop policy if exists "user_photos_authorized_read" on storage.objects;
create policy "user_photos_authorized_read"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'user-photos'
    and public.can_view_user_photos((storage.foldername(name))[1])
  );

drop policy if exists "user_photos_owner_insert" on storage.objects;
drop policy if exists "profile_photos_owner_insert_user_photos" on storage.objects;
create policy "user_photos_owner_insert"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'user-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "user_photos_owner_update" on storage.objects;
drop policy if exists "profile_photos_owner_update_user_photos" on storage.objects;
drop policy if exists "Users can update own photos" on storage.objects;
create policy "user_photos_owner_update"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'user-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'user-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "user_photos_owner_delete" on storage.objects;
drop policy if exists "profile_photos_owner_delete_user_photos" on storage.objects;
create policy "user_photos_owner_delete"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'user-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- ------------------------------------------------------------
-- Chat inserts stay bot-only on chain databases too
-- ------------------------------------------------------------
drop policy if exists "messages_insert_own_sender" on public.messages;
create policy "messages_insert_own_sender"
  on public.messages for insert
  to authenticated
  with check (
    sender_id = auth.uid()
    and is_bot = true
    and public.users_are_paired(auth.uid(), recipient_id)
    and not exists (
      select 1 from public.user_blocks ub
      where (ub.blocker_id = auth.uid() and ub.blocked_id = recipient_id)
         or (ub.blocker_id = recipient_id and ub.blocked_id = auth.uid())
    )
    and not exists (
      select 1 from public.conversations c
      where (
        (c.user_a_id = auth.uid() and c.user_b_id = recipient_id)
        or (c.user_b_id = auth.uid() and c.user_a_id = recipient_id)
      )
      and c.status in ('locked','unmatched')
    )
  );

revoke update on public.messages from anon, authenticated;
grant update (read) on public.messages to authenticated;

drop policy if exists "Users can update own messages" on public.messages;
drop policy if exists "messages_update_recipient_read" on public.messages;
create policy "messages_update_recipient_read"
  on public.messages for update
  to authenticated
  using (recipient_id = auth.uid())
  with check (recipient_id = auth.uid());

-- ------------------------------------------------------------
-- Notifications INSERT lockdown
-- ------------------------------------------------------------
alter table public.notifications enable row level security;
drop policy if exists "System can insert notifications" on public.notifications;
revoke insert, update, delete on public.notifications from anon, authenticated, public;
grant select on public.notifications to authenticated;

drop policy if exists "notifications_select_own" on public.notifications;
drop policy if exists "Users can view their own notifications" on public.notifications;
create policy "notifications_select_own"
  on public.notifications for select
  to authenticated
  using (user_id = auth.uid());

-- ------------------------------------------------------------
-- Photo metadata: authenticated reads stay; anon SELECT goes
-- ------------------------------------------------------------
drop policy if exists "photos_select_public" on public.photos;
revoke select on public.photos from anon;
grant select on public.photos to authenticated;

drop policy if exists "photos_select_authenticated" on public.photos;
drop policy if exists "Users can read all photos" on public.photos;
create policy "photos_select_authenticated"
  on public.photos for select
  to authenticated
  using (true);

do $$
begin
  if to_regclass('public.user_photos') is not null then
    execute 'drop policy if exists "Allow anyone to view user grid photos" on public.user_photos';
    execute 'revoke select on public.user_photos from anon';
  end if;
end
$$;

-- ------------------------------------------------------------
-- engagement_metrics: create if absent, owner-only RLS
-- ------------------------------------------------------------
create table if not exists public.engagement_metrics (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.users(id) on delete cascade,
  week_id text not null,
  messages_sent integer default 0,
  response_rate double precision default 0,
  meetup_confirmed boolean default false,
  section2_completed boolean default false,
  tier3_score double precision default 1.0,
  created_at timestamptz default now()
);

alter table public.engagement_metrics enable row level security;
revoke all on public.engagement_metrics from anon;
grant select, insert, update on public.engagement_metrics to authenticated;

drop policy if exists "Users can insert own engagement metrics" on public.engagement_metrics;
create policy "Users can insert own engagement metrics"
  on public.engagement_metrics for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can read own engagement metrics" on public.engagement_metrics;
create policy "Users can read own engagement metrics"
  on public.engagement_metrics for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can update own engagement metrics" on public.engagement_metrics;
create policy "Users can update own engagement metrics"
  on public.engagement_metrics for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- ------------------------------------------------------------
-- Realtime publication: messages and notifications, RLS already on
-- ------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'messages'
  ) then
    alter publication supabase_realtime add table public.messages;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'notifications'
  ) then
    alter publication supabase_realtime add table public.notifications;
  end if;
end
$$;
