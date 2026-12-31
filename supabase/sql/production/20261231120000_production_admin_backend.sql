-- PRODUCTION: admin backend installer for project mhdjnhiqahsllbczbzpk.
-- Apply in the SQL editor. Re-runnable. Does not insert an admin_users row;
-- the owner adds membership separately.
--
-- Production matches is the legacy pair table (no tier / created_by).
-- Weekly Tier 1 / Tier 2 live in match_history. token_purchases has no
-- status column. This project has no entitlement-ledger helper, so campus
-- RPCs do not call set_entitlement_context.
--
-- Every function sets search_path = public.

-- ------------------------------------------------------------
-- 1. Membership and audit tables. RLS on, no client policies.
-- ------------------------------------------------------------
create table if not exists public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.admin_users enable row level security;
revoke all on public.admin_users from anon, authenticated, public;

create table if not exists public.admin_audit_log (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid not null references public.admin_users(user_id) on delete cascade,
  target_user_id uuid,
  category text not null,
  details jsonb,
  created_at timestamptz not null default now()
);

alter table public.admin_audit_log enable row level security;
revoke all on public.admin_audit_log from anon, authenticated, public;

-- ------------------------------------------------------------
-- 2. Membership checks
-- ------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
security definer
set search_path = public
as $$
  select exists (select 1 from public.admin_users where user_id = auth.uid());
$$;

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated, service_role;

create or replace function public.am_i_admin()
returns boolean
language sql
security definer
set search_path = public
as $$
  select public.is_admin();
$$;

revoke all on function public.am_i_admin() from public, anon;
grant execute on function public.am_i_admin() to authenticated, service_role;

-- ------------------------------------------------------------
-- 3. Dashboard overview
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
  if not public.is_admin() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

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
          + (select count(*) from public.match_history mh
              where mh.tier1_match_id is not null
                and mh.user_id <> mh.tier1_match_id
                and not exists (
                  select 1 from public.match_history other
                  where other.week_id is not distinct from mh.week_id
                    and other.user_id = mh.tier1_match_id
                    and other.tier1_match_id = mh.user_id
                    and other.user_id < mh.user_id
                ))
          + (select count(*) from public.match_history mh
              where mh.tier2_match_id is not null
                and mh.user_id <> mh.tier2_match_id
                and not exists (
                  select 1 from public.match_history other
                  where other.week_id is not distinct from mh.week_id
                    and other.user_id = mh.tier2_match_id
                    and other.tier2_match_id = mh.user_id
                    and other.user_id < mh.user_id
                ))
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
          pi.id,
          pi.user_id,
          u.full_name as user_name,
          pi.purpose,
          pi.amount,
          pi.status,
          pi.created_at,
          pi.mpesa_transaction_id,
          null::text as legacy_marker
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
          tp.id,
          tp.user_id,
          u.full_name as user_name,
          'section2_unlock'::text as purpose,
          tp.amount,
          null::text as status,
          tp.created_at,
          tp.mpesa_transaction_id,
          'legacy'::text as legacy_marker
        from public.token_purchases tp
        left join public.users u on u.id = tp.user_id
        order by tp.created_at desc
        limit 100
      ) t
    )
  ) into result;

  return result;
end;
$$;

revoke all on function public.admin_overview() from public, anon;
grant execute on function public.admin_overview() to authenticated, service_role;

-- ------------------------------------------------------------
-- 4. Campus mutations used by Admin.jsx
-- ------------------------------------------------------------
create or replace function public.admin_add_campus(p_name text, p_email_domain text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;
  insert into public.campuses (name, email_domain)
  values (p_name, lower(trim(p_email_domain)));
end;
$$;

create or replace function public.admin_set_campus_active(p_campus_id uuid, p_value boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;
  update public.campuses set is_active = p_value where id = p_campus_id;
end;
$$;

create or replace function public.admin_set_campus_matching(p_campus_id uuid, p_value boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;
  update public.campuses set matching_enabled = p_value where id = p_campus_id;
end;
$$;

revoke all on function public.admin_add_campus(text, text) from public, anon;
revoke all on function public.admin_set_campus_active(uuid, boolean) from public, anon;
revoke all on function public.admin_set_campus_matching(uuid, boolean) from public, anon;
grant execute on function public.admin_add_campus(text, text) to authenticated, service_role;
grant execute on function public.admin_set_campus_active(uuid, boolean) to authenticated, service_role;
grant execute on function public.admin_set_campus_matching(uuid, boolean) to authenticated, service_role;

-- ------------------------------------------------------------
-- 5. User directory
-- ------------------------------------------------------------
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
  if not public.is_admin() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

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
          ur.id,
          ur.full_name,
          ur.email,
          ur.gender,
          ur.age,
          ur.campus_id,
          c.name as campus_name,
          ur.profile_status,
          ur.section1_complete,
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
        limit 25
        offset v_offset
      ) t
    )
  ) into result;

  return result;
end;
$$;

revoke all on function public.admin_users_list(text, text, text, boolean, integer) from public, anon;
grant execute on function public.admin_users_list(text, text, text, boolean, integer) to authenticated, service_role;

-- ------------------------------------------------------------
-- 6. User detail, including weekly matches. Production matches has no tier.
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
  v_admin uuid;
  result json;
  v_sensitive boolean := false;
begin
  select au.user_id into v_admin
  from public.admin_users au
  where au.user_id = auth.uid();
  if v_admin is null then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if 'contacts' = any (p_categories) or 'questionnaire' = any (p_categories) then
    v_sensitive := true;
  end if;

  if v_sensitive and (p_reason is null or length(trim(p_reason)) < 4) then
    raise exception 'A reason (min 4 characters) is required to access contacts or questionnaire answers';
  end if;

  select json_build_object(
    'profile', (
      select row_to_json(t)
      from (
        select
          ur.id, ur.full_name, ur.email, ur.gender, ur.age, ur.bio,
          ur.created_at, ur.campus_id, c.name as campus_name
        from public.users ur
        left join public.campuses c on c.id = ur.campus_id
        where ur.id = p_user_id
      ) t
    ),
    'status', (
      select json_build_object(
        'profile_status', ur.profile_status,
        'status', coalesce(ur.profile_status, 'active'),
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
          json_agg(
            json_build_object(
              'question_number', qn.qn,
              'responses_array', ur2.responses_array[qn.qn]
            )
            order by qn.qn
          ),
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
          select
            ma.id::text as id,
            'qrashe'::text as tier,
            ma.compatibility_score,
            ma.created_at,
            case when ma.user_a_id = p_user_id
                 then ma.user_b_id else ma.user_a_id end as partner_id,
            pu.full_name as partner_name
          from public.matches ma
          join public.users pu
            on pu.id = case when ma.user_a_id = p_user_id
                            then ma.user_b_id else ma.user_a_id end
          where (ma.user_a_id = p_user_id or ma.user_b_id = p_user_id)
            and ma.status in ('matched', 'active')
          union all
          select
            ('tier1:' || mh.tier1_match_id::text),
            'tier1',
            null::integer,
            coalesce(mh.delivered_at, now()),
            mh.tier1_match_id,
            pu.full_name
          from public.match_history mh
          join public.users pu on pu.id = mh.tier1_match_id
          where mh.user_id = p_user_id and mh.tier1_match_id is not null
          union all
          select
            ('tier2:' || mh.tier2_match_id::text),
            'tier2',
            null::integer,
            coalesce(mh.delivered_at, now()),
            mh.tier2_match_id,
            pu.full_name
          from public.match_history mh
          join public.users pu on pu.id = mh.tier2_match_id
          where mh.user_id = p_user_id and mh.tier2_match_id is not null
          order by 4 desc
          limit 50
        ) m
      )
      else null
    end
  ) into result
  from (select 1) x;

  if v_sensitive then
    insert into public.admin_audit_log (admin_id, target_user_id, category, details)
    values (
      v_admin, p_user_id,
      case
        when 'contacts' = any (p_categories) and 'questionnaire' = any (p_categories)
          then 'contacts+questionnaire'
        when 'contacts' = any (p_categories) then 'contacts'
        else 'questionnaire'
      end,
      json_build_object('reason', p_reason)
    );
  end if;

  return result;
end;
$$;

revoke all on function public.admin_user_detail(uuid, text[], text) from public, anon;
grant execute on function public.admin_user_detail(uuid, text[], text) to authenticated, service_role;

-- ------------------------------------------------------------
-- 7. Match list: weekly Tier 1 / Tier 2 plus legacy Qrashe pairs
-- ------------------------------------------------------------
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
  if not public.is_admin() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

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
          f.id,
          f.tier,
          f.compatibility_score,
          f.created_at,
          f.user_a_id,
          ua.full_name as user_a_name,
          f.user_b_id,
          ub.full_name as user_b_name,
          (exists (
            select 1 from public.conversations cv
            where (cv.user_a_id = f.user_a_id and cv.user_b_id = f.user_b_id)
               or (cv.user_a_id = f.user_b_id and cv.user_b_id = f.user_a_id)
          )) as has_conversation
        from filtered f
        left join public.users ua on ua.id = f.user_a_id
        left join public.users ub on ub.id = f.user_b_id
        order by f.created_at desc
        limit 25
        offset v_offset
      ) t
    )
  ) into result;

  return result;
end;
$$;

revoke all on function public.admin_matches_list(text, integer) from public, anon;
grant execute on function public.admin_matches_list(text, integer) to authenticated, service_role;

-- ------------------------------------------------------------
-- 8. Reports list
--    Production reports currently has no created_at. Add it if missing
--    so the Admin panel can show when a report was filed.
-- ------------------------------------------------------------
alter table public.reports add column if not exists created_at timestamptz default now();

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
  if not public.is_admin() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  return query
    select r.id,
           r.reporter_id,
           ru.full_name,
           r.reported_id,
           eu.full_name,
           r.reason,
           r.created_at,
           pu.profile_status
    from public.reports r
    left join public.users ru on ru.id = r.reporter_id
    left join public.users eu on eu.id = r.reported_id
    left join public.users pu on pu.id = r.reported_id
    order by r.created_at desc
    limit least(coalesce(p_limit, 100), 200)
    offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

revoke all on function public.admin_reports_list(int, int) from public, anon, authenticated;
grant execute on function public.admin_reports_list(int, int) to authenticated, service_role;

-- After running, insert the owner as admin:
--   insert into public.admin_users (user_id) values ('YOUR-AUTH-USER-UUID');
