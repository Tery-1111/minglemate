-- PRODUCTION: relationship-based profile visibility.
-- Apply AFTER 20261231250000_production_admin_phase5_content.sql.
-- Re-runnable. Does not delete existing bios or prompt answers.
-- Does not loosen bot-only chat, matching, payment, or contact unlock.
--
-- STATUS: NOT APPLIED. Production is hand-applied.
-- Matching copy: supabase/migrations/20261231260000_relationship_visibility.sql
--
-- Owner decisions:
--   Discover displays only face photo, first name, and age.
--   Campus and residence type are visible only after a connection.
--   Bio is required to finish onboarding: trimmed length at least 50,
--   the same rule as before phase 0b. Contact-info validation still applies.
--   Full-body photo unlocks only for an established connection.
--   Bio max length stays 300 (existing bio_max_300). Prompt answers stay 280.
--
-- ROLLBACK (commented):
-- /*
-- drop function if exists public.get_profile_for_viewer(uuid);
-- drop function if exists public.users_are_connected(uuid, uuid);
-- drop function if exists public.admin_flagged_profile_text();
-- drop function if exists public.admin_clear_profile_text_flag(uuid, text);
-- drop function if exists public.section2_both_complete(uuid, uuid);
-- drop function if exists public.can_view_user_photo(text, text);
-- drop function if exists public.can_read_profile_photo_object(text);
-- drop function if exists public.profile_text_violation(text);
-- alter table public.users drop column if exists bio_flagged;
-- alter table public.users drop column if exists prompts_flagged;
-- */

-- ------------------------------------------------------------
-- 1. Connection helper
--    Established connection = First Connect / Force Connect
--    (matches.status active|matched) or Tier 1 / Tier 2
--    (match_history). Blocks and unmatched conversations end it.
--    Discover suggestions are not a connection.
-- ------------------------------------------------------------
create or replace function public.users_are_connected(a uuid, b uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_section2_partner(a, b);
$$;

revoke all on function public.users_are_connected(uuid, uuid) from public, anon;
grant execute on function public.users_are_connected(uuid, uuid) to authenticated, service_role;

create or replace function public.profile_first_name(p_full_name text)
returns text
language sql
immutable
set search_path = public
as $$
  select nullif(split_part(btrim(coalesce(p_full_name, '')), ' ', 1), '');
$$;

revoke all on function public.profile_first_name(text) from public, anon;
grant execute on function public.profile_first_name(text) to authenticated, service_role;

-- ------------------------------------------------------------
-- 2. Bio and prompt contact checks. Empty text is allowed.
-- ------------------------------------------------------------
create or replace function public.profile_text_violation(p_text text)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  t text := coalesce(p_text, '');
  digits text;
begin
  if btrim(t) = '' then
    return false;
  end if;
  if t ~* '[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}' then
    return true;
  end if;
  if t ~* '(https?://|www\.)' then
    return true;
  end if;
  if t ~* '(^|[^A-Za-z0-9])[A-Za-z0-9\-]+\.(com|net|org|app|io|co\.ke|co|ke|me|info|xyz)([^A-Za-z0-9]|$)' then
    return true;
  end if;
  if t ~ '@[A-Za-z0-9._]{2,}' then
    return true;
  end if;
  if t ~* '(whats?app|instagram|snapchat|tiktok|telegram|t\.me/)' then
    return true;
  end if;
  if t ~* '(^|[^A-Za-z])(ig|snap)([^A-Za-z]|$)' then
    return true;
  end if;
  digits := regexp_replace(t, '[^0-9]', '', 'g');
  if digits ~ '(254|0)?7[0-9]{8}' or length(digits) >= 9 then
    return true;
  end if;
  return false;
end;
$$;

revoke all on function public.profile_text_violation(text) from public, anon;
grant execute on function public.profile_text_violation(text) to authenticated, service_role;

alter table public.users add column if not exists bio_flagged boolean not null default false;
alter table public.users add column if not exists prompts_flagged boolean not null default false;

-- Flag existing violators. Do not change the stored text.
update public.users
set bio_flagged = public.profile_text_violation(bio)
where bio is not null
  and bio_flagged is distinct from public.profile_text_violation(bio);

update public.users u
set prompts_flagged = exists (
  select 1
  from jsonb_array_elements(coalesce(u.profile_prompts, '[]'::jsonb)) p
  where public.profile_text_violation(p->>'answer')
)
where u.profile_prompts is not null;

-- ------------------------------------------------------------
-- 3. Writes: owner may edit bio again. Contact details are rejected.
-- ------------------------------------------------------------
grant update (bio) on public.users to authenticated;

create or replace function public.guard_display_name()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_role text;
  v_name text;
  v_prompt jsonb;
begin
  v_role := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  );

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

  if new.bio is not null and (tg_op = 'INSERT' or new.bio is distinct from old.bio) then
    if char_length(new.bio) > 300 or public.profile_text_violation(new.bio) then
      raise exception 'bio failed validation' using errcode = 'check_violation';
    end if;
    new.bio_flagged := false;
  end if;

  if new.profile_prompts is not null
     and (tg_op = 'INSERT' or new.profile_prompts is distinct from old.profile_prompts) then
    if jsonb_typeof(new.profile_prompts) <> 'array' or jsonb_array_length(new.profile_prompts) > 3 then
      raise exception 'profile_prompts failed validation' using errcode = 'check_violation';
    end if;
    for v_prompt in select value from jsonb_array_elements(new.profile_prompts)
    loop
      if char_length(coalesce(v_prompt->>'answer', '')) > 280
         or public.profile_text_violation(v_prompt->>'answer') then
        raise exception 'profile_prompts failed validation' using errcode = 'check_violation';
      end if;
    end loop;
    new.prompts_flagged := false;
  end if;

  -- Flag columns are not client-writable.
  if v_role = 'authenticated' and tg_op = 'UPDATE' then
    new.bio_flagged := old.bio_flagged;
    new.prompts_flagged := old.prompts_flagged;
    if new.bio is distinct from old.bio then
      new.bio_flagged := false;
    end if;
    if new.profile_prompts is distinct from old.profile_prompts then
      new.prompts_flagged := false;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_display_name on public.users;
create trigger trg_guard_display_name
  before insert or update on public.users
  for each row execute function public.guard_display_name();

revoke all on function public.guard_display_name() from public, anon, authenticated;

-- ------------------------------------------------------------
-- 4. Close blanket reads of other users' rows.
--    Own row stays readable. Other profiles go through the RPC.
-- ------------------------------------------------------------
drop policy if exists "Allow public read access for active profiles" on public.users;
drop policy if exists "Users can read paired users profiles" on public.users;

-- Keep the phase 0b column revokes. Campus, residence, and interests stay
-- selectable on the caller's own row; other users' rows are closed below.
revoke select (bio, profile_prompts) on public.users from public, anon, authenticated;

drop view if exists public.profiles_public;
create view public.profiles_public
with (security_invoker = true) as
select
  id, full_name, age, gender, interests, campus_id, residence_type,
  profile_status, section1_complete, created_at
from public.users;

revoke all on public.profiles_public from anon, authenticated, public;
grant select on public.profiles_public to authenticated, service_role;

create or replace function public.get_profile_for_viewer(p_target uuid)
returns json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  target public.users;
  connected boolean := false;
  blocked boolean := false;
begin
  if me is null or p_target is null then
    return null;
  end if;

  select * into target from public.users where id = p_target;
  if not found then
    return null;
  end if;

  if me = p_target then
    return json_build_object(
      'id', target.id,
      'relationship', 'self',
      'first_name', public.profile_first_name(target.full_name),
      'age', target.age,
      'interests', target.interests,
      'bio', target.bio,
      'profile_prompts', target.profile_prompts
    );
  end if;

  blocked := exists (
    select 1 from public.user_blocks ub
    where (ub.blocker_id = me and ub.blocked_id = p_target)
       or (ub.blocker_id = p_target and ub.blocked_id = me)
  );
  if blocked or target.profile_status is distinct from 'active' then
    return null;
  end if;

  connected := public.users_are_connected(me, p_target);

  if not connected then
    -- First name and age only for someone in the viewer's current Discover five.
    if not exists (select 1 from public.discover_candidates() c where c.id = p_target) then
      return null;
    end if;
    return json_build_object(
      'id', target.id,
      'relationship', 'discover',
      'first_name', public.profile_first_name(target.full_name),
      'age', target.age
    );
  end if;

  return json_build_object(
    'id', target.id,
    'relationship', 'connected',
    'first_name', public.profile_first_name(target.full_name),
    'age', target.age,
    'interests', target.interests,
    'campus', (select c.name from public.campuses c where c.id = target.campus_id),
    'residence_type', target.residence_type,
    'bio', case when not coalesce(target.bio_flagged, false) then target.bio else null end,
    'profile_prompts', case when not coalesce(target.prompts_flagged, false) then target.profile_prompts else null end
  );
end;
$$;

revoke all on function public.get_profile_for_viewer(uuid) from public, anon;
grant execute on function public.get_profile_for_viewer(uuid) to authenticated, service_role;

-- Discover cards: first name and age only. Still capped at 5.
drop function if exists public.discover_candidates();
create function public.discover_candidates()
returns table(id uuid, first_name text, age integer)
language sql
security definer
set search_path = public
as $$
  select u.id, public.profile_first_name(u.full_name), u.age
  from public.users u
  cross join (select * from public.users me where me.id = auth.uid()) caller
  where caller.id is not null
    and coalesce(caller.status, 'active') = 'active'
    and coalesce(caller.profile_status, 'incomplete') <> 'suspended'
    and coalesce(caller.profile_status, 'incomplete') <> 'paused'
    and not public.user_is_restricted(caller.id)
    and u.id <> caller.id
    and u.profile_status = 'active'
    and coalesce(u.status, 'active') = 'active'
    and not public.user_is_restricted(u.id)
    and u.section1_complete = true
    and u.gender <> caller.gender
    and (
      u.campus_id = caller.campus_id
      or (u.campus_id is null and caller.campus_id is null)
    )
    and not exists (
      select 1 from public.user_blocks ub
      where (ub.blocker_id = caller.id and ub.blocked_id = u.id)
         or (ub.blocker_id = u.id and ub.blocked_id = caller.id)
    )
    and not exists (
      select 1 from public.matches m
      where (m.user_a_id = caller.id and m.user_b_id = u.id)
         or (m.user_b_id = caller.id and m.user_a_id = u.id)
    )
    and not exists (
      select 1 from public.match_history mh
      where (mh.user_id = caller.id and (mh.tier1_match_id = u.id or mh.tier2_match_id = u.id))
         or (mh.user_id = u.id and (mh.tier1_match_id = caller.id or mh.tier2_match_id = caller.id))
    )
  order by u.created_at
  limit 5;
$$;

revoke all on function public.discover_candidates() from public, anon;
grant execute on function public.discover_candidates() to authenticated, service_role;

-- ------------------------------------------------------------
-- 5. Photos: keep facial access for Discover and connections.
--    Full-body follows the Section 2 partner gate (users_are_connected):
--    established connections only, never Discover, revoked on block.
-- ------------------------------------------------------------
create or replace function public.can_view_user_photo(owner_text text, photo_kind text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  owner uuid;
  kind text := lower(coalesce(photo_kind, ''));
begin
  if me is null or owner_text is null
     or owner_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  owner := owner_text::uuid;
  if owner = me then
    return true;
  end if;
  if exists (
    select 1 from public.user_blocks ub
    where (ub.blocker_id = me and ub.blocked_id = owner)
       or (ub.blocker_id = owner and ub.blocked_id = me)
  ) then
    return false;
  end if;
  if exists (
    select 1 from public.photos p where p.user_id = owner and coalesce(p.hidden, false)
  ) or exists (
    select 1 from public.user_photos p where p.user_id = owner and coalesce(p.hidden, false)
  ) then
    return false;
  end if;
  if public.users_are_connected(me, owner) then
    return kind in ('facial', 'full_body', 'profile', '');
  end if;
  if kind in ('full_body') or kind like 'full_body%' then
    return false;
  end if;
  if exists (select 1 from public.discover_candidates() c where c.id = owner) then
    return true;
  end if;
  return false;
end;
$$;

create or replace function public.can_view_user_photos(owner_text text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.can_view_user_photo(owner_text, 'facial');
$$;

create or replace function public.can_read_profile_photo_object(object_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  owner_text text;
  filename text;
  kind text;
begin
  owner_text := split_part(coalesce(object_name, ''), '/', 1);
  filename := lower(split_part(coalesce(object_name, ''), '/', 2));
  if filename like 'full_body%' or filename like 'full-%' then
    kind := 'full_body';
  else
    kind := 'facial';
  end if;
  return public.can_view_user_photo(owner_text, kind);
end;
$$;

drop policy if exists "photos_select_authorized" on public.photos;
create policy "photos_select_authorized" on public.photos
  for select to authenticated
  using (public.can_view_user_photo(user_id::text, photo_type));

drop policy if exists "user_photos_select_authorized" on public.user_photos;
create policy "user_photos_select_authorized" on public.user_photos
  for select to authenticated
  using (
    public.can_view_user_photo(
      user_id::text,
      case when coalesce(slot_key, '') ilike '%full%' then 'full_body' else 'facial' end
    )
  );

drop policy if exists "user_photos_authorized_read" on storage.objects;
create policy "user_photos_authorized_read" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'user-photos'
    and public.can_read_profile_photo_object(name)
  );

revoke all on function public.can_view_user_photo(text, text) from public, anon;
revoke all on function public.can_read_profile_photo_object(text) from public, anon;
grant execute on function public.can_view_user_photo(text, text) to authenticated, service_role;
grant execute on function public.can_read_profile_photo_object(text) to authenticated, service_role;
grant execute on function public.can_view_user_photos(text) to authenticated;

-- ------------------------------------------------------------
-- 6. Section 2 comparison only when both answered all 20.
--    Raw answers stay hidden until that gate opens.
-- ------------------------------------------------------------
create or replace function public.section2_both_complete(a uuid, b uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select a is not null and b is not null
    and (select count(distinct question_number) from public.section2_responses where user_id = a and question_number between 1 and 20) = 20
    and (select count(distinct question_number) from public.section2_responses where user_id = b and question_number between 1 and 20) = 20;
$$;

revoke all on function public.section2_both_complete(uuid, uuid) from public, anon;
grant execute on function public.section2_both_complete(uuid, uuid) to authenticated, service_role;

drop policy if exists "section2_responses_select_own_or_partner" on public.section2_responses;
create policy "section2_responses_select_own_or_partner" on public.section2_responses
  for select to authenticated
  using (
    user_id = auth.uid()
    or (
      public.users_are_connected(user_id, auth.uid())
      and public.section2_both_complete(user_id, auth.uid())
    )
  );

-- ------------------------------------------------------------
-- 7. Admin: moderator and support never receive bio or prompts.
--    Super admin needs a reason; the read is audited.
-- ------------------------------------------------------------
create or replace function public.admin_user_detail(
  p_user_id uuid,
  p_categories text[] default array['profile','status'],
  p_reason text default null
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  result json;
  v_sensitive boolean := false;
  v_bio boolean := false;
begin
  perform public.admin_require_permission('users.detail');
  perform public.admin_rate_limit('user_detail', 40);

  if 'contacts' = any (p_categories) or 'questionnaire' = any (p_categories) then
    v_sensitive := true;
  end if;
  if 'bio' = any (p_categories) then
    v_bio := true;
  end if;

  if v_sensitive and (p_reason is null or length(trim(p_reason)) < 4) then
    raise exception 'A reason (min 4 characters) is required to access contacts or questionnaire answers';
  end if;

  if v_bio then
    if public.admin_current_role() is distinct from 'super_admin' then
      raise exception 'Forbidden' using errcode = 'insufficient_privilege';
    end if;
    if p_reason is null or length(trim(p_reason)) < 4 then
      raise exception 'A reason (min 4 characters) is required to access bio or prompts';
    end if;
  end if;

  select json_build_object(
    'profile', (
      select row_to_json(t)
      from (
        select ur.id, ur.full_name, ur.email, ur.gender, ur.age,
               case when v_bio then ur.bio else null end as bio,
               case when v_bio then ur.profile_prompts else null end as profile_prompts,
               ur.bio_flagged, ur.prompts_flagged,
               ur.created_at, ur.campus_id, c.name as campus_name
        from public.users ur
        left join public.campuses c on c.id = ur.campus_id
        where ur.id = p_user_id
      ) t
    ),
    'status', (
      select json_build_object(
        'profile_status', ur.profile_status,
        'status', coalesce(ur.status, ur.profile_status, 'active'),
        'section1_complete', ur.section1_complete,
        'section2_unlocked', ur.section2_unlocked,
        'is_active', (coalesce(ur.profile_status, '') = 'active'),
        'interests', ur.interests,
        'share_phone', ur.share_phone,
        'share_whatsapp', ur.share_whatsapp,
        'share_social', (coalesce(ur.share_social_instagram, false)
                         or coalesce(ur.share_social_x, false)
                         or coalesce(ur.share_social_tiktok, false))
      )
      from public.users ur where ur.id = p_user_id
    ),
    'photos', (
      select coalesce(json_agg(row_to_json(p) order by p.display_order), '[]'::json)
      from public.photos p
      where p.user_id = p_user_id and p.photo_type in ('facial','full_body')
    ),
    'questionnaire', case
      when 'questionnaire' = any (p_categories) then (
        select coalesce(
          json_agg(json_build_object('question_number', qn.qn, 'responses_array', ur2.responses_array[qn.qn]) order by qn.qn),
          '[]'::json
        )
        from generate_series(1, 50) as qn(qn)
        join public.user_responses ur2 on ur2.user_id = p_user_id
      )
      else null
    end,
    'contacts', case
      when 'contacts' = any (p_categories) then (
        select json_build_object(
          'phone', ur.phone,
          'whatsapp_number', ur.whatsapp_number,
          'social_handles', concat_ws(' · ',
            nullif(ur.social_instagram, ''),
            nullif(ur.social_x, ''),
            nullif(ur.social_tiktok, ''))
        )
        from public.users ur where ur.id = p_user_id
      )
      else null
    end,
    'matches', case
      when 'matches' = any (p_categories) then (
        select coalesce(json_agg(row_to_json(m)), '[]'::json)
        from (
          select ma.id::text as id, 'qrashe'::text as tier, ma.compatibility_score, ma.created_at,
                 case when ma.user_a_id = p_user_id then ma.user_b_id else ma.user_a_id end as partner_id,
                 pu.full_name as partner_name
          from public.matches ma
          join public.users pu
            on pu.id = case when ma.user_a_id = p_user_id then ma.user_b_id else ma.user_a_id end
          where (ma.user_a_id = p_user_id or ma.user_b_id = p_user_id)
            and ma.status in ('matched', 'active')
          limit 50
        ) m
      )
      else null
    end
  ) into result
  from (select 1) x;

  perform public.admin_write_audit(
    case
      when v_bio then 'user.detail.bio'
      when v_sensitive then 'user.detail.sensitive'
      else 'user.detail'
    end,
    'user', p_user_id::text, p_user_id,
    null,
    jsonb_build_object('categories', p_categories),
    p_reason,
    'success'
  );

  return result;
end;
$$;

create or replace function public.admin_flagged_profile_text()
returns json
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('users.detail');
  if public.admin_current_role() is distinct from 'super_admin'
     and public.admin_jwt_role() is distinct from 'service_role' then
    raise exception 'Forbidden' using errcode = 'insufficient_privilege';
  end if;
  return (
    select coalesce(json_agg(row_to_json(t)), '[]'::json)
    from (
      select id, full_name, bio_flagged, prompts_flagged
      from public.users
      where bio_flagged or prompts_flagged
      order by full_name
      limit 100
    ) t
  );
end;
$$;

create or replace function public.admin_clear_profile_text_flag(p_user_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('users.detail');
  if public.admin_current_role() is distinct from 'super_admin'
     and public.admin_jwt_role() is distinct from 'service_role' then
    raise exception 'Forbidden' using errcode = 'insufficient_privilege';
  end if;
  if p_reason is null or length(trim(p_reason)) < 4 then
    raise exception 'A reason (min 4 characters) is required';
  end if;
  update public.users
  set bio_flagged = false, prompts_flagged = false
  where id = p_user_id;
  perform public.admin_write_audit(
    'profile_text.flag_clear', 'user', p_user_id::text, p_user_id,
    jsonb_build_object('flagged', true),
    jsonb_build_object('flagged', false),
    trim(p_reason),
    'success'
  );
end;
$$;

revoke all on function public.admin_user_detail(uuid, text[], text) from public, anon;
revoke all on function public.admin_flagged_profile_text() from public, anon;
revoke all on function public.admin_clear_profile_text_flag(uuid, text) from public, anon;
grant execute on function public.admin_user_detail(uuid, text[], text) to authenticated, service_role;
grant execute on function public.admin_flagged_profile_text() to authenticated, service_role;
grant execute on function public.admin_clear_profile_text_flag(uuid, text) to authenticated, service_role;

-- ------------------------------------------------------------
-- 8. Restore the pre-phase-0b onboarding bio rule.
--    Trimmed bio must be at least 50 characters. Already active or
--    paused profiles are not sent back through onboarding if that
--    bio is missing; handling of those accounts is not finalised.
-- ------------------------------------------------------------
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
  if char_length(btrim(coalesce(r.bio, ''))) < 50 then m := array_append(m, 'bio'::text); end if;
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

  -- Already activated under the phase 0b rule. Do not lock the account
  -- out of the app solely because the restored bio rule is unmet.
  if coalesce(r.profile_status, 'incomplete') in ('active', 'paused') then
    m := array_remove(m, 'bio');
  end if;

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

revoke all on function public.onboarding_missing_row(public.users) from public, anon;
revoke all on function public.onboarding_status() from public, anon;
grant execute on function public.onboarding_missing_row(public.users) to authenticated, service_role;
grant execute on function public.onboarding_status() to authenticated, service_role;

-- The blocker can see the first name of people they blocked. The blocked
-- person receives nothing from this function.
create or replace function public.my_blocked_users()
returns table(blocked_id uuid, created_at timestamptz, first_name text)
language sql
stable
security definer
set search_path = public
as $$
  select ub.blocked_id, ub.created_at, public.profile_first_name(u.full_name)
  from public.user_blocks ub
  join public.users u on u.id = ub.blocked_id
  where ub.blocker_id = auth.uid()
  order by ub.created_at desc;
$$;

revoke all on function public.my_blocked_users() from public, anon;
grant execute on function public.my_blocked_users() to authenticated, service_role;
