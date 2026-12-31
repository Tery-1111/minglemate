-- Staging/fresh copy of supabase/sql/production/20261231220000_production_admin_phase2_moderation.sql
-- Idempotent. Production itself is maintained by supabase/sql/production/.

-- PRODUCTION: admin phase 2 moderation.
-- Apply AFTER 20261231200000_production_admin_phase1_rbac.sql.
-- Re-runnable. Bot-only chat stays in force.
-- STATUS: NOT APPLIED. Production is hand-applied.
-- Matching copy: supabase/migrations/20261231220000_admin_phase2_moderation.sql
--
-- ROLLBACK (commented):
-- /*
-- drop function if exists public.admin_reports_queue(text, integer, integer);
-- drop function if exists public.admin_report_update(uuid, text, uuid, text, text, text);
-- drop function if exists public.admin_sanction_user(uuid, text, text, timestamptz);
-- drop function if exists public.admin_reactivate_user(uuid, text);
-- drop function if exists public.admin_user_timeline(uuid);
-- drop function if exists public.submit_moderation_appeal(text);
-- drop function if exists public.user_is_restricted(uuid);
-- drop table if exists public.moderation_appeals;
-- drop table if exists public.user_sanctions;
-- */

-- Live reports has no created_at; admin_reports_list currently returns null.
alter table public.reports add column if not exists created_at timestamptz default now();
update public.reports set created_at = now() where created_at is null;
alter table public.reports add column if not exists category text;
alter table public.reports add column if not exists evidence text;
alter table public.reports add column if not exists status text default 'open';
alter table public.reports add column if not exists assignee uuid;
alter table public.reports add column if not exists notes text;
alter table public.reports add column if not exists decision text;

update public.reports set status = 'open' where status is null or status = 'pending';

create table if not exists public.user_sanctions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  kind text not null check (kind in ('warning', 'restriction', 'suspension')),
  reason text not null,
  expires_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  lifted_at timestamptz,
  lifted_by uuid,
  lift_reason text
);
alter table public.user_sanctions enable row level security;
revoke all on public.user_sanctions from public, anon, authenticated;
grant select, insert, update on public.user_sanctions to service_role;

create table if not exists public.moderation_appeals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  body text not null,
  status text not null default 'open',
  created_at timestamptz not null default now()
);
alter table public.moderation_appeals enable row level security;
revoke all on public.moderation_appeals from public, anon, authenticated;
grant select, insert on public.moderation_appeals to authenticated, service_role;

drop policy if exists "appeals_insert_own" on public.moderation_appeals;
create policy "appeals_insert_own" on public.moderation_appeals
  for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists "appeals_select_own" on public.moderation_appeals;
create policy "appeals_select_own" on public.moderation_appeals
  for select to authenticated
  using (user_id = auth.uid());

create or replace function public.user_is_restricted(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.users u
    where u.id = p_user_id
      and (
        coalesce(u.status, 'active') = 'suspended'
        or coalesce(u.profile_status, '') = 'suspended'
      )
  )
  or exists (
    select 1 from public.user_sanctions s
    where s.user_id = p_user_id
      and s.kind in ('restriction', 'suspension')
      and s.lifted_at is null
      and (s.expires_at is null or s.expires_at > now())
  );
$$;

create or replace function public.admin_reports_queue(
  p_status text default 'open',
  p_limit integer default 25,
  p_offset integer default 0
)
returns json
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('reports.read');
  return json_build_object(
    'total', (
      select count(*) from public.reports r
      where coalesce(p_status, 'all') = 'all' or coalesce(r.status, 'open') = p_status
    ),
    'reports', (
      select coalesce(json_agg(row_to_json(t)), '[]'::json)
      from (
        select r.id, r.reporter_id, ru.full_name as reporter_name,
               r.reported_id, eu.full_name as reported_name,
               r.reason, r.category, r.evidence, r.status, r.assignee,
               r.notes, r.decision, r.created_at, eu.profile_status as reported_status,
               eu.status as reported_account_status
        from public.reports r
        left join public.users ru on ru.id = r.reporter_id
        left join public.users eu on eu.id = r.reported_id
        where coalesce(p_status, 'all') = 'all' or coalesce(r.status, 'open') = p_status
        order by r.created_at desc nulls last, r.id desc
        limit least(coalesce(p_limit, 25), 100)
        offset greatest(coalesce(p_offset, 0), 0)
      ) t
    )
  );
end;
$$;

create or replace function public.admin_report_update(
  p_report_id uuid,
  p_status text,
  p_assignee uuid,
  p_notes text,
  p_decision text,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_before jsonb;
begin
  perform public.admin_require_permission('reports.moderate');
  perform public.admin_rate_limit('reports', 40);
  if p_reason is null or length(trim(p_reason)) < 4 then
    raise exception 'A reason (min 4 characters) is required';
  end if;
  if p_status is not null and p_status not in ('open', 'investigating', 'resolved', 'dismissed') then
    raise exception 'Invalid report status';
  end if;

  select to_jsonb(r) into v_before from public.reports r where r.id = p_report_id;
  if v_before is null then
    raise exception 'Report not found';
  end if;

  update public.reports
  set status = coalesce(p_status, status),
      assignee = coalesce(p_assignee, assignee),
      notes = coalesce(p_notes, notes),
      decision = coalesce(p_decision, decision)
  where id = p_report_id;

  perform public.admin_write_audit(
    'report.update', 'report', p_report_id::text, (v_before ->> 'reported_id')::uuid,
    v_before,
    (select to_jsonb(r) from public.reports r where r.id = p_report_id),
    p_reason, 'success'
  );
end;
$$;

create or replace function public.admin_sanction_user(
  p_user_id uuid,
  p_kind text,
  p_reason text,
  p_expires_at timestamptz default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('reports.moderate');
  perform public.admin_rate_limit('sanction', 20);
  if p_reason is null or length(trim(p_reason)) < 4 then
    raise exception 'A reason (min 4 characters) is required';
  end if;
  if p_kind not in ('warning', 'restriction', 'suspension') then
    raise exception 'Sanction must be warning, restriction, or suspension';
  end if;
  if p_kind = 'restriction' and p_expires_at is null then
    raise exception 'A restriction requires an expiry';
  end if;
  if p_kind = 'restriction' and p_expires_at <= now() then
    raise exception 'Restriction expiry must be in the future';
  end if;

  insert into public.user_sanctions (user_id, kind, reason, expires_at, created_by)
  values (p_user_id, p_kind, trim(p_reason), p_expires_at, auth.uid());

  if p_kind = 'suspension' then
    update public.users set status = 'suspended' where id = p_user_id;
  end if;

  perform public.admin_write_audit(
    'user.sanction', 'user', p_user_id::text, p_user_id,
    null,
    jsonb_build_object('kind', p_kind, 'expires_at', p_expires_at),
    p_reason, 'success'
  );
end;
$$;

create or replace function public.admin_reactivate_user(p_user_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('reports.moderate');
  perform public.admin_rate_limit('sanction', 20);
  if p_reason is null or length(trim(p_reason)) < 4 then
    raise exception 'A reason (min 4 characters) is required';
  end if;

  update public.user_sanctions
  set lifted_at = now(), lifted_by = auth.uid(), lift_reason = trim(p_reason)
  where user_id = p_user_id
    and lifted_at is null
    and kind in ('restriction', 'suspension');

  update public.users
  set status = 'active'
  where id = p_user_id;

  perform public.admin_write_audit(
    'user.reactivate', 'user', p_user_id::text, p_user_id,
    null, jsonb_build_object('status', 'active'),
    p_reason, 'success'
  );
end;
$$;

create or replace function public.admin_user_timeline(p_user_id uuid)
returns json
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('users.detail');
  return json_build_object(
    'reports_against', (
      select coalesce(json_agg(row_to_json(r) order by r.created_at desc), '[]'::json)
      from public.reports r where r.reported_id = p_user_id
    ),
    'reports_filed', (
      select coalesce(json_agg(row_to_json(r) order by r.created_at desc), '[]'::json)
      from public.reports r where r.reporter_id = p_user_id
    ),
    'sanctions', (
      select coalesce(json_agg(row_to_json(s) order by s.created_at desc), '[]'::json)
      from public.user_sanctions s where s.user_id = p_user_id
    ),
    'matches', (
      select coalesce(json_agg(row_to_json(m)), '[]'::json)
      from (
        select id, user_a_id, user_b_id, status, created_at
        from public.matches
        where user_a_id = p_user_id or user_b_id = p_user_id
        order by created_at desc
        limit 50
      ) m
    )
  );
end;
$$;

create or replace function public.submit_moderation_appeal(p_body text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_body is null or length(trim(p_body)) < 10 then
    raise exception 'Please explain the appeal in at least 10 characters';
  end if;
  insert into public.moderation_appeals (user_id, body)
  values (auth.uid(), trim(p_body))
  returning id into v_id;
  return v_id;
end;
$$;

-- Discovery: restricted accounts cannot browse or be shown.
create or replace function public.discover_candidates()
returns table(id uuid, full_name text, age integer)
language sql
security definer
set search_path = public
as $$
  select u.id, u.full_name, u.age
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

-- Bot-only inserts stay required. Restricted users cannot send.
drop policy if exists "messages_insert_own_sender" on public.messages;
create policy "messages_insert_own_sender" on public.messages for insert to authenticated
with check (
  sender_id = auth.uid()
  and is_bot = true
  and not public.user_is_restricted(auth.uid())
  and not public.user_is_restricted(recipient_id)
  and public.users_are_paired(auth.uid(), recipient_id)
  and not exists (select 1 from public.user_blocks ub
                  where (ub.blocker_id = auth.uid() and ub.blocked_id = recipient_id)
                     or (ub.blocker_id = recipient_id and ub.blocked_id = auth.uid()))
  and not exists (select 1 from public.conversations c
                  where ((c.user_a_id = auth.uid() and c.user_b_id = recipient_id)
                      or (c.user_b_id = auth.uid() and c.user_a_id = recipient_id))
                    and c.status in ('locked', 'unmatched'))
);

-- Users list: suspended / restricted filters. Keep the existing signature
-- and add optional status values suspended and restricted.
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
      where (
          coalesce(p_status, 'all') = 'all'
          or (p_status = 'suspended' and (ur.status = 'suspended' or ur.profile_status = 'suspended'))
          or (p_status = 'restricted' and public.user_is_restricted(ur.id) and coalesce(ur.status, 'active') <> 'suspended')
          or (p_status not in ('suspended', 'restricted') and ur.profile_status = p_status)
        )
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
          coalesce(ur.status, ur.profile_status, 'active') as status,
          ur.created_at
        from public.users ur
        left join public.campuses c on c.id = ur.campus_id
        where (
            coalesce(p_status, 'all') = 'all'
            or (p_status = 'suspended' and (ur.status = 'suspended' or ur.profile_status = 'suspended'))
            or (p_status = 'restricted' and public.user_is_restricted(ur.id) and coalesce(ur.status, 'active') <> 'suspended')
            or (p_status not in ('suspended', 'restricted') and ur.profile_status = p_status)
          )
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

-- Client updates still cannot clear a suspension: guard_users_client_update
-- already rejects status changes and reactivation of a suspended account.

revoke all on function public.user_is_restricted(uuid) from public, anon;
revoke all on function public.admin_reports_queue(text, integer, integer) from public, anon;
revoke all on function public.admin_report_update(uuid, text, uuid, text, text, text) from public, anon;
revoke all on function public.admin_sanction_user(uuid, text, text, timestamptz) from public, anon;
revoke all on function public.admin_reactivate_user(uuid, text) from public, anon;
revoke all on function public.admin_user_timeline(uuid) from public, anon;
revoke all on function public.submit_moderation_appeal(text) from public, anon;

grant execute on function public.user_is_restricted(uuid) to authenticated, service_role;
grant execute on function public.admin_reports_queue(text, integer, integer) to authenticated, service_role;
grant execute on function public.admin_report_update(uuid, text, uuid, text, text, text) to authenticated, service_role;
grant execute on function public.admin_sanction_user(uuid, text, text, timestamptz) to authenticated, service_role;
grant execute on function public.admin_reactivate_user(uuid, text) to authenticated, service_role;
grant execute on function public.admin_user_timeline(uuid) to authenticated, service_role;
grant execute on function public.submit_moderation_appeal(text) to authenticated, service_role;
grant execute on function public.discover_candidates() to authenticated, service_role;
grant execute on function public.admin_users_list(text, text, text, boolean, integer) to authenticated, service_role;
