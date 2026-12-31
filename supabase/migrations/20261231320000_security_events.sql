-- PRODUCTION: append-only security event log for denied access.
-- Apply AFTER 20261231200000_production_admin_phase1_rbac.sql.
-- Re-runnable. Stores user id, function name, reason, and timestamp. No request bodies or PII.
-- STATUS: NOT APPLIED. Production is hand-applied.
-- Matching copy: supabase/migrations/20261231320000_security_events.sql

create table if not exists public.security_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid,
  function_name text not null,
  reason text not null,
  created_at timestamptz not null default now()
);

alter table public.security_events enable row level security;
revoke all on public.security_events from public, anon, authenticated;
grant select, insert on public.security_events to service_role;

create or replace function public.security_events_immutable()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'security_events is append-only';
end;
$$;

drop trigger if exists trg_security_events_immutable on public.security_events;
create trigger trg_security_events_immutable
  before update or delete on public.security_events
  for each row execute function public.security_events_immutable();

create or replace function public.log_security_event(p_user_id uuid, p_function text, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.security_events (user_id, function_name, reason)
  values (p_user_id, left(coalesce(p_function, 'unknown'), 80), left(coalesce(p_reason, 'denied'), 80));
end;
$$;

revoke all on function public.log_security_event(uuid, text, text) from public, anon, authenticated;
grant execute on function public.log_security_event(uuid, text, text) to service_role;

create or replace function public.admin_security_events(p_limit integer default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('audit.read');
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'user_id', e.user_id,
      'function_name', e.function_name,
      'reason', e.reason,
      'created_at', e.created_at
    ) order by e.created_at desc)
    from (
      select * from public.security_events
      order by created_at desc
      limit greatest(1, least(coalesce(p_limit, 50), 100))
    ) e
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.admin_security_events(integer) from public, anon;
grant execute on function public.admin_security_events(integer) to authenticated;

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
    insert into public.security_events (user_id, function_name, reason)
    values (auth.uid(), 'admin_require_permission', 'mfa_required');
    raise exception 'MFA required' using errcode = '42501';
  end if;

  if not public.admin_has_permission(p_permission) then
    insert into public.admin_denied_audit (admin_id, action, reason)
    values (auth.uid(), p_permission, 'forbidden');
    insert into public.security_events (user_id, function_name, reason)
    values (auth.uid(), 'admin_require_permission', 'forbidden');
    raise exception 'Forbidden' using errcode = '42501';
  end if;
end;
$$;
