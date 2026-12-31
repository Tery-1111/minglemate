-- Staging/fresh copy of supabase/sql/production/20261231200000_production_admin_phase1_rbac.sql
-- Idempotent. Production itself is maintained by supabase/sql/production/.

-- PRODUCTION: admin phase 1 RBAC, audit, MFA, rate limits.
-- Apply AFTER 20261231180000_production_admin_phase0_security.sql.
-- Re-runnable. Does not loosen bot-only chat.
--
-- STATUS: NOT APPLIED by this change. Production is hand-applied.
-- Matching copy: supabase/migrations/20261231200000_admin_phase1_rbac.sql
--
-- Owner d0bf0e6b-c355-4daf-9fb4-982e49366a9f becomes super_admin.
--
-- ROLLBACK (commented):
-- /*
-- drop function if exists public.admin_audit_list(integer, integer);
-- drop function if exists public.admin_set_role(uuid, text, text);
-- drop function if exists public.admin_list_roles();
-- drop function if exists public.admin_require_permission(text);
-- drop function if exists public.admin_has_permission(text);
-- drop function if exists public.admin_current_role();
-- drop function if exists public.admin_write_audit(text, text, text, uuid, jsonb, jsonb, text, text);
-- alter table public.admin_users drop column if exists role;
-- */

-- ------------------------------------------------------------
-- 1. Roles
-- ------------------------------------------------------------
alter table public.admin_users add column if not exists role text;

update public.admin_users
set role = 'super_admin'
where user_id = 'd0bf0e6b-c355-4daf-9fb4-982e49366a9f';

update public.admin_users
set role = 'support'
where role is null;

alter table public.admin_users alter column role set default 'support';
alter table public.admin_users alter column role set not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'admin_users_role_check'
      and conrelid = 'public.admin_users'::regclass
  ) then
    alter table public.admin_users
      add constraint admin_users_role_check
      check (role in ('super_admin', 'support', 'moderator'));
  end if;
end $$;

-- ------------------------------------------------------------
-- 2. Audit log: richer columns, append-only, survives admin removal
-- ------------------------------------------------------------
alter table public.admin_audit_log add column if not exists action text;
alter table public.admin_audit_log add column if not exists target_type text;
alter table public.admin_audit_log add column if not exists target_id text;
alter table public.admin_audit_log add column if not exists before_state jsonb;
alter table public.admin_audit_log add column if not exists after_state jsonb;
alter table public.admin_audit_log add column if not exists reason text;
alter table public.admin_audit_log add column if not exists result text;
alter table public.admin_audit_log add column if not exists ip text;
alter table public.admin_audit_log add column if not exists user_agent text;

update public.admin_audit_log
set action = coalesce(action, category, 'legacy'),
    result = coalesce(result, 'success')
where action is null or result is null;

alter table public.admin_audit_log alter column action set default 'legacy';

do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'admin_audit_log_admin_id_fkey'
      and conrelid = 'public.admin_audit_log'::regclass
  ) then
    alter table public.admin_audit_log drop constraint admin_audit_log_admin_id_fkey;
  end if;
end $$;

create or replace function public.admin_audit_log_immutable()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'admin_audit_log is append-only'
    using errcode = 'insufficient_privilege';
end;
$$;

drop trigger if exists trg_admin_audit_log_immutable on public.admin_audit_log;
create trigger trg_admin_audit_log_immutable
  before update or delete on public.admin_audit_log
  for each row execute function public.admin_audit_log_immutable();

revoke update, delete, truncate on public.admin_audit_log from public, anon, authenticated, service_role;

create table if not exists public.admin_denied_audit (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid,
  action text not null,
  reason text,
  created_at timestamptz not null default now()
);
alter table public.admin_denied_audit enable row level security;
revoke all on public.admin_denied_audit from public, anon, authenticated;
grant select, insert on public.admin_denied_audit to service_role;

create table if not exists public.admin_rpc_rate (
  admin_id uuid not null,
  bucket text not null,
  window_started_at timestamptz not null,
  hit_count integer not null default 0,
  primary key (admin_id, bucket)
);
alter table public.admin_rpc_rate enable row level security;
revoke all on public.admin_rpc_rate from public, anon, authenticated;

-- ------------------------------------------------------------
-- 3. Session, role, permission helpers
-- ------------------------------------------------------------
create or replace function public.admin_jwt_role()
returns text
language sql
stable
set search_path = public
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  );
$$;

create or replace function public.admin_jwt_aal()
returns text
language sql
stable
set search_path = public
as $$
  select coalesce(
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal'),
    nullif(current_setting('request.jwt.claim.aal', true), ''),
    'aal1'
  );
$$;

create or replace function public.admin_current_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select au.role from public.admin_users au where au.user_id = auth.uid();
$$;

create or replace function public.admin_has_permission(p_permission text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role text;
  v_jwt_role text;
begin
  v_jwt_role := public.admin_jwt_role();
  if v_jwt_role = 'service_role' then
    return true;
  end if;

  if auth.uid() is null then
    return false;
  end if;

  if public.admin_jwt_aal() is distinct from 'aal2' then
    return false;
  end if;

  select au.role into v_role
  from public.admin_users au
  where au.user_id = auth.uid();

  if v_role is null then
    return false;
  end if;

  if v_role = 'super_admin' then
    return true;
  end if;

  if v_role = 'support' then
    return p_permission in (
      'users.read', 'users.detail', 'payments.read', 'dashboard.read'
    );
  end if;

  if v_role = 'moderator' then
    return p_permission in (
      'users.read', 'users.detail', 'reports.read', 'reports.moderate', 'dashboard.read'
    );
  end if;

  return false;
end;
$$;

create or replace function public.admin_write_audit(
  p_action text,
  p_target_type text,
  p_target_id text,
  p_target_user_id uuid,
  p_before jsonb,
  p_after jsonb,
  p_reason text,
  p_result text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_headers json;
  v_ip text;
  v_ua text;
begin
  begin
    v_headers := nullif(current_setting('request.headers', true), '')::json;
    v_ip := coalesce(v_headers ->> 'x-forwarded-for', v_headers ->> 'cf-connecting-ip');
    v_ua := v_headers ->> 'user-agent';
  exception when others then
    v_ip := null;
    v_ua := null;
  end;

  insert into public.admin_audit_log (
    admin_id, target_user_id, category, details,
    action, target_type, target_id, before_state, after_state,
    reason, result, ip, user_agent
  ) values (
    coalesce(auth.uid(), '00000000-0000-0000-0000-000000000000'),
    p_target_user_id,
    coalesce(p_action, 'unknown'),
    jsonb_build_object('target_type', p_target_type, 'target_id', p_target_id),
    coalesce(p_action, 'unknown'),
    p_target_type,
    p_target_id,
    p_before,
    p_after,
    p_reason,
    coalesce(p_result, 'success'),
    v_ip,
    v_ua
  );
end;
$$;

create or replace function public.admin_rate_limit(p_bucket text, p_limit integer default 30)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin uuid := auth.uid();
  v_count integer;
begin
  if v_admin is null or public.admin_jwt_role() = 'service_role' then
    return;
  end if;

  insert into public.admin_rpc_rate (admin_id, bucket, window_started_at, hit_count)
  values (v_admin, p_bucket, now(), 1)
  on conflict (admin_id, bucket) do update
    set hit_count = case
          when public.admin_rpc_rate.window_started_at < now() - interval '1 minute'
            then 1
          else public.admin_rpc_rate.hit_count + 1
        end,
        window_started_at = case
          when public.admin_rpc_rate.window_started_at < now() - interval '1 minute'
            then now()
          else public.admin_rpc_rate.window_started_at
        end
  returning hit_count into v_count;

  if v_count > p_limit then
    raise exception 'Rate limit exceeded' using errcode = '54000';
  end if;
end;
$$;

create or replace function public.admin_require_permission(p_permission text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.admin_jwt_role() is distinct from 'service_role'
     and public.admin_jwt_aal() is distinct from 'aal2' then
    insert into public.admin_denied_audit (admin_id, action, reason)
    values (auth.uid(), p_permission, 'mfa_required');
    raise exception 'MFA required' using errcode = '42501';
  end if;

  if not public.admin_has_permission(p_permission) then
    insert into public.admin_denied_audit (admin_id, action, reason)
    values (auth.uid(), p_permission, 'forbidden');
    raise exception 'Forbidden' using errcode = '42501';
  end if;
end;
$$;

-- is_admin / am_i_admin stay membership checks and remain callable at aal1
-- so /admin can enroll TOTP before any privileged RPC requires aal2.
-- Privileged RPCs use admin_require_permission, which also requires aal2.
drop function if exists public.am_i_admin();

create or replace function public.is_admin()
returns boolean
language sql
security definer
set search_path = public
as $$
  select exists (select 1 from public.admin_users where user_id = auth.uid());
$$;

create or replace function public.am_i_admin()
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
begin
  select au.role into v_role
  from public.admin_users au
  where au.user_id = auth.uid();

  if v_role is null then
    return json_build_object('is_admin', false);
  end if;

  return json_build_object(
    'is_admin', true,
    'role', v_role,
    'aal', public.admin_jwt_aal(),
    'mfa_required', public.admin_jwt_aal() is distinct from 'aal2'
  );
end;
$$;

-- ------------------------------------------------------------
-- 4. Existing admin RPCs now check a permission
-- ------------------------------------------------------------
create or replace function public.admin_overview()
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  result json;
begin
  perform public.admin_require_permission('dashboard.read');

  select json_build_object(
    'campuses', (
      select coalesce(json_agg(c order by c.name), '[]'::json)
      from public.campuses c
    ),
    'stats', (
      select json_build_object(
        'totalUsers', (select count(*) from public.users),
        'activeUsers', (select count(*) from public.users where profile_status = 'active'),
        'section1Complete', (select count(*) from public.users where section1_complete),
        'section2Unlocked', (select count(*) from public.users where section2_unlocked),
        'totalMessages', (select count(*) from public.messages),
        'totalMatches', (
          (select count(*) from public.matches where status in ('matched', 'active'))
        ),
        'pendingPayments', (
          select count(*) from public.payment_intents where status = 'pending'
        ),
        'openReports', (select count(*) from public.reports)
      )
    ),
    'transactions', (
      select coalesce(json_agg(t order by t.created_at desc), '[]'::json)
      from (
        select
          pi.id, pi.user_id, u.full_name as user_name, pi.purpose, pi.amount,
          pi.status, pi.created_at, pi.mpesa_transaction_id, null::text as legacy_marker
        from public.payment_intents pi
        left join public.users u on u.id = pi.user_id
        order by pi.created_at desc
        limit 100
      ) t
    ),
    'legacy_transactions', (
      select coalesce(json_agg(t order by t.created_at desc), '[]'::json)
      from (
        select
          tp.id, tp.user_id, u.full_name as user_name,
          'section2_unlock'::text as purpose, tp.amount, null::text as status,
          tp.created_at, tp.mpesa_transaction_id, 'legacy'::text as legacy_marker
        from public.token_purchases tp
        left join public.users u on u.id = tp.user_id
        order by tp.created_at desc
        limit 100
      ) t
    )
  ) into result;

  if not public.admin_has_permission('payments.read') then
    result := (result::jsonb - 'transactions' - 'legacy_transactions')::json;
  end if;
  if not public.admin_has_permission('campuses.write')
     and public.admin_current_role() is distinct from 'super_admin'
     and public.admin_jwt_role() is distinct from 'service_role' then
    result := (result::jsonb - 'campuses')::json;
  end if;

  return result;
end;
$$;

create or replace function public.admin_add_campus(p_name text, p_email_domain text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('campuses.write');
  perform public.admin_rate_limit('campus_write', 20);
  if p_name is null or length(trim(p_name)) < 2 then
    raise exception 'Campus name is required';
  end if;
  if p_email_domain is null or position('.' in trim(p_email_domain)) = 0 then
    raise exception 'A valid email domain is required';
  end if;
  insert into public.campuses (name, email_domain)
  values (trim(p_name), lower(trim(p_email_domain)));
  perform public.admin_write_audit(
    'campus.add', 'campus', lower(trim(p_email_domain)), null,
    null, jsonb_build_object('name', trim(p_name), 'email_domain', lower(trim(p_email_domain))),
    null, 'success'
  );
end;
$$;

create or replace function public.admin_set_campus_active(p_campus_id uuid, p_value boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_before boolean;
begin
  perform public.admin_require_permission('campuses.write');
  perform public.admin_rate_limit('campus_write', 20);
  select is_active into v_before from public.campuses where id = p_campus_id;
  if v_before is null then
    raise exception 'Campus not found';
  end if;
  update public.campuses set is_active = p_value where id = p_campus_id;
  perform public.admin_write_audit(
    'campus.set_active', 'campus', p_campus_id::text, null,
    jsonb_build_object('is_active', v_before),
    jsonb_build_object('is_active', p_value),
    null, 'success'
  );
end;
$$;

create or replace function public.admin_set_campus_matching(p_campus_id uuid, p_value boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_before boolean;
begin
  perform public.admin_require_permission('campuses.write');
  perform public.admin_rate_limit('campus_write', 20);
  select matching_enabled into v_before from public.campuses where id = p_campus_id;
  if v_before is null then
    raise exception 'Campus not found';
  end if;
  update public.campuses set matching_enabled = p_value where id = p_campus_id;
  perform public.admin_write_audit(
    'campus.set_matching', 'campus', p_campus_id::text, null,
    jsonb_build_object('matching_enabled', v_before),
    jsonb_build_object('matching_enabled', p_value),
    null, 'success'
  );
end;
$$;

create or replace function public.admin_users_list(
  p_q text default null,
  p_status text default 'all',
  p_sort text default 'created',
  p_asc boolean default false,
  p_page integer default 0
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  result json;
  v_offset integer;
begin
  perform public.admin_require_permission('users.read');
  v_offset := greatest(coalesce(p_page, 0), 0) * 25;

  select json_build_object(
    'total', (
      select count(*)
      from public.users ur
      where (coalesce(p_status, 'all') = 'all' or ur.profile_status = p_status)
        and (p_q is null or p_q = ''
             or ur.full_name ilike '%' || p_q || '%'
             or ur.email ilike '%' || p_q || '%')
    ),
    'users', (
      select coalesce(json_agg(row_to_json(t)), '[]'::json)
      from (
        select
          ur.id, ur.full_name, ur.email, ur.gender, ur.age, ur.campus_id,
          c.name as campus_name, ur.profile_status, ur.section1_complete,
          ur.section2_unlocked,
          (coalesce(ur.profile_status, '') = 'active') as is_active,
          coalesce(ur.profile_status, 'active') as status,
          ur.created_at
        from public.users ur
        left join public.campuses c on c.id = ur.campus_id
        where (coalesce(p_status, 'all') = 'all' or ur.profile_status = p_status)
          and (p_q is null or p_q = ''
               or ur.full_name ilike '%' || p_q || '%'
               or ur.email ilike '%' || p_q || '%')
        order by
          case when p_sort = 'name' and coalesce(p_asc, false)
               then lower(ur.full_name) end asc nulls last,
          case when p_sort = 'name' and not coalesce(p_asc, false)
               then lower(ur.full_name) end desc nulls last,
          case when coalesce(p_sort, 'created') <> 'name' and coalesce(p_asc, false)
               then ur.created_at end asc nulls last,
          case when coalesce(p_sort, 'created') <> 'name' and not coalesce(p_asc, false)
               then ur.created_at end desc nulls last,
          ur.id
        limit 25 offset v_offset
      ) t
    )
  ) into result;
  return result;
end;
$$;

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
begin
  perform public.admin_require_permission('users.detail');
  perform public.admin_rate_limit('user_detail', 40);

  if 'contacts' = any (p_categories) or 'questionnaire' = any (p_categories) then
    v_sensitive := true;
  end if;

  if v_sensitive and (p_reason is null or length(trim(p_reason)) < 4) then
    raise exception 'A reason (min 4 characters) is required to access contacts or questionnaire answers';
  end if;

  -- Support and moderator may open a user record. Contacts and questionnaire
  -- answers still require a logged reason. Super_admin is unrestricted.
  if v_sensitive
     and public.admin_current_role() = 'moderator'
     and not ('questionnaire' = any (p_categories) or 'contacts' = any (p_categories)) then
    null;
  end if;

  select json_build_object(
    'profile', (
      select row_to_json(t)
      from (
        select ur.id, ur.full_name, ur.email, ur.gender, ur.age, ur.bio,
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
    case when v_sensitive then 'user.detail.sensitive' else 'user.detail' end,
    'user', p_user_id::text, p_user_id,
    null,
    jsonb_build_object('categories', p_categories),
    p_reason,
    'success'
  );

  return result;
end;
$$;

create or replace function public.admin_matches_list(
  p_filter text default 'all',
  p_page integer default 0
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  result json;
  v_offset integer;
  v_filter text;
begin
  perform public.admin_require_permission('users.read');
  v_offset := greatest(coalesce(p_page, 0), 0) * 25;
  v_filter := coalesce(nullif(trim(p_filter), ''), 'all');

  with weekly as (
    select
      ('tier1:' || least(mh.user_id, mh.tier1_match_id)::text || ':' || greatest(mh.user_id, mh.tier1_match_id)::text || ':' || coalesce(mh.week_id, '')) as id,
      'tier1'::text as tier,
      null::integer as compatibility_score,
      coalesce(mh.delivered_at, now()) as created_at,
      least(mh.user_id, mh.tier1_match_id) as user_a_id,
      greatest(mh.user_id, mh.tier1_match_id) as user_b_id
    from public.match_history mh
    where mh.tier1_match_id is not null
      and mh.user_id <> mh.tier1_match_id
      and not exists (
        select 1 from public.match_history other
        where other.week_id is not distinct from mh.week_id
          and other.user_id = mh.tier1_match_id
          and other.tier1_match_id = mh.user_id
          and other.user_id < mh.user_id
      )
    union all
    select
      ('tier2:' || least(mh.user_id, mh.tier2_match_id)::text || ':' || greatest(mh.user_id, mh.tier2_match_id)::text || ':' || coalesce(mh.week_id, '')),
      'tier2'::text,
      null::integer,
      coalesce(mh.delivered_at, now()),
      least(mh.user_id, mh.tier2_match_id),
      greatest(mh.user_id, mh.tier2_match_id)
    from public.match_history mh
    where mh.tier2_match_id is not null
      and mh.user_id <> mh.tier2_match_id
      and not exists (
        select 1 from public.match_history other
        where other.week_id is not distinct from mh.week_id
          and other.user_id = mh.tier2_match_id
          and other.tier2_match_id = mh.user_id
          and other.user_id < mh.user_id
      )
  ),
  qrashe as (
    select
      ma.id::text as id,
      'qrashe'::text as tier,
      ma.compatibility_score,
      coalesce(ma.created_at, now()) as created_at,
      ma.user_a_id,
      ma.user_b_id
    from public.matches ma
    where ma.status in ('matched', 'active')
  ),
  combined as (
    select * from weekly
    union all
    select * from qrashe
  ),
  filtered as (
    select * from combined
    where v_filter = 'all' or tier = v_filter
  )
  select json_build_object(
    'total', (select count(*) from filtered),
    'matches', (
      select coalesce(json_agg(row_to_json(t)), '[]'::json)
      from (
        select
          f.id, f.tier, f.compatibility_score, f.created_at,
          f.user_a_id, ua.full_name as user_a_name,
          f.user_b_id, ub.full_name as user_b_name,
          (exists (
            select 1 from public.conversations cv
            where (cv.user_a_id = f.user_a_id and cv.user_b_id = f.user_b_id)
               or (cv.user_a_id = f.user_b_id and cv.user_b_id = f.user_a_id)
          )) as has_conversation
        from filtered f
        left join public.users ua on ua.id = f.user_a_id
        left join public.users ub on ub.id = f.user_b_id
        order by f.created_at desc
        limit 25 offset v_offset
      ) t
    )
  ) into result;
  return result;
end;
$$;

create or replace function public.admin_reports_list(
  p_limit int default 100,
  p_offset int default 0
)
returns table (
  id uuid,
  reporter_id uuid,
  reporter_name text,
  reported_id uuid,
  reported_name text,
  reason text,
  created_at timestamptz,
  reporter_status text
)
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('reports.read');
  return query
    select r.id, r.reporter_id, ru.full_name, r.reported_id, eu.full_name,
           r.reason, r.created_at, pu.profile_status
    from public.reports r
    left join public.users ru on ru.id = r.reporter_id
    left join public.users eu on eu.id = r.reported_id
    left join public.users pu on pu.id = r.reported_id
    order by r.created_at desc nulls last, r.id desc
    limit least(coalesce(p_limit, 100), 200)
    offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

create or replace function public.admin_set_maintenance_message(p_message text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_before text;
begin
  perform public.admin_require_permission('maintenance.write');
  perform public.admin_rate_limit('maintenance', 10);
  if p_message is not null and length(p_message) > 280 then
    raise exception 'Maintenance message must be 280 characters or fewer';
  end if;
  select maintenance_message into v_before from public.app_settings where id = 1;
  update public.app_settings
  set maintenance_message = coalesce(p_message, ''),
      updated_at = now(),
      updated_by = auth.uid()
  where id = 1;
  perform public.admin_write_audit(
    'maintenance.set', 'app_settings', '1', null,
    jsonb_build_object('maintenance_message', v_before),
    jsonb_build_object('maintenance_message', coalesce(p_message, '')),
    null, 'success'
  );
end;
$$;

-- ------------------------------------------------------------
-- 5. Role management and audit viewer (super_admin)
-- ------------------------------------------------------------
create or replace function public.admin_list_roles()
returns json
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('roles.manage');
  return (
    select coalesce(json_agg(row_to_json(t) order by t.created_at), '[]'::json)
    from (
      select au.user_id, au.role, au.created_at, u.email, u.full_name
      from public.admin_users au
      left join public.users u on u.id = au.user_id
    ) t
  );
end;
$$;

create or replace function public.admin_set_role(p_user_id uuid, p_role text, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_before text;
begin
  perform public.admin_require_permission('roles.manage');
  perform public.admin_rate_limit('roles', 10);
  if p_reason is null or length(trim(p_reason)) < 4 then
    raise exception 'A reason (min 4 characters) is required';
  end if;
  if p_role is null or p_role not in ('super_admin', 'support', 'moderator', 'none') then
    raise exception 'Role must be super_admin, support, moderator, or none';
  end if;
  if p_user_id = 'd0bf0e6b-c355-4daf-9fb4-982e49366a9f' and p_role is distinct from 'super_admin' then
    raise exception 'The owner account must remain super_admin';
  end if;

  select role into v_before from public.admin_users where user_id = p_user_id;

  if p_role = 'none' then
    delete from public.admin_users where user_id = p_user_id;
  else
    insert into public.admin_users (user_id, role)
    values (p_user_id, p_role)
    on conflict (user_id) do update set role = excluded.role;
  end if;

  perform public.admin_write_audit(
    'role.set', 'admin_user', p_user_id::text, p_user_id,
    jsonb_build_object('role', v_before),
    jsonb_build_object('role', p_role),
    p_reason, 'success'
  );
end;
$$;

create or replace function public.admin_audit_list(p_limit integer default 50, p_offset integer default 0)
returns json
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('audit.read');
  return json_build_object(
    'total', (select count(*) from public.admin_audit_log),
    'rows', (
      select coalesce(json_agg(row_to_json(t)), '[]'::json)
      from (
        select id, admin_id, target_user_id, action, category, target_type, target_id,
               before_state, after_state, reason, result, ip, user_agent, details, created_at
        from public.admin_audit_log
        order by created_at desc
        limit least(coalesce(p_limit, 50), 200)
        offset greatest(coalesce(p_offset, 0), 0)
      ) t
    ),
    'denied', (
      select coalesce(json_agg(row_to_json(d)), '[]'::json)
      from (
        select id, admin_id, action, reason, created_at
        from public.admin_denied_audit
        order by created_at desc
        limit 50
      ) d
    )
  );
end;
$$;

-- Grants
revoke all on function public.admin_jwt_role() from public, anon;
revoke all on function public.admin_jwt_aal() from public, anon;
revoke all on function public.admin_current_role() from public, anon;
revoke all on function public.admin_has_permission(text) from public, anon;
revoke all on function public.admin_require_permission(text) from public, anon;
revoke all on function public.admin_write_audit(text, text, text, uuid, jsonb, jsonb, text, text) from public, anon, authenticated;
revoke all on function public.admin_rate_limit(text, integer) from public, anon, authenticated;
revoke all on function public.admin_list_roles() from public, anon;
revoke all on function public.admin_set_role(uuid, text, text) from public, anon;
revoke all on function public.admin_audit_list(integer, integer) from public, anon;
revoke all on function public.am_i_admin() from public, anon;

grant execute on function public.admin_has_permission(text) to authenticated, service_role;
grant execute on function public.admin_current_role() to authenticated, service_role;
grant execute on function public.admin_list_roles() to authenticated, service_role;
grant execute on function public.admin_set_role(uuid, text, text) to authenticated, service_role;
grant execute on function public.admin_audit_list(integer, integer) to authenticated, service_role;
grant execute on function public.am_i_admin() to authenticated, service_role;
grant execute on function public.is_admin() to authenticated, service_role;
grant execute on function public.admin_overview() to authenticated, service_role;
grant execute on function public.admin_users_list(text, text, text, boolean, integer) to authenticated, service_role;
grant execute on function public.admin_user_detail(uuid, text[], text) to authenticated, service_role;
grant execute on function public.admin_matches_list(text, integer) to authenticated, service_role;
grant execute on function public.admin_reports_list(int, int) to authenticated, service_role;
grant execute on function public.admin_add_campus(text, text) to authenticated, service_role;
grant execute on function public.admin_set_campus_active(uuid, boolean) to authenticated, service_role;
grant execute on function public.admin_set_campus_matching(uuid, boolean) to authenticated, service_role;
grant execute on function public.admin_set_maintenance_message(text) to authenticated, service_role;
