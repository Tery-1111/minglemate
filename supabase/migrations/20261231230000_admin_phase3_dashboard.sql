-- Staging/fresh copy of supabase/sql/production/20261231230000_production_admin_phase3_dashboard.sql
-- Idempotent. Production itself is maintained by supabase/sql/production/.

-- PRODUCTION: admin phase 3 dashboard metrics.
-- Apply AFTER 20261231220000_production_admin_phase2_moderation.sql.
-- Re-runnable. Does not loosen bot-only chat or expose user free text.
-- STATUS: NOT APPLIED. Production is hand-applied.
-- Matching copy: supabase/migrations/20261231230000_admin_phase3_dashboard.sql
--
-- ROLLBACK (commented):
-- /*
-- drop function if exists public.admin_dashboard_metrics();
-- */

create or replace function public.admin_dashboard_metrics()
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_health json := '{}'::json;
  v_cron json := '[]'::json;
  v_alerts json := '[]'::json;
begin
  perform public.admin_require_permission('dashboard.read');

  if to_regclass('public.platform_health_metrics') is not null then
    execute 'select row_to_json(h) from public.platform_health_metrics h'
      into v_health;
  end if;

  if to_regclass('public.system_alerts') is not null then
    select coalesce(json_agg(row_to_json(a) order by a.created_at desc), '[]'::json)
      into v_alerts
    from (
      select id, alert_type, severity, created_at, resolved
      from public.system_alerts
      where coalesce(resolved, false) = false
      order by created_at desc
      limit 20
    ) a;
  end if;

  begin
    if to_regclass('cron.job') is not null then
      execute $q$
        select coalesce(json_agg(json_build_object(
          'jobid', jobid,
          'jobname', jobname,
          'schedule', schedule,
          'active', active
        ) order by jobid), '[]'::json)
        from cron.job
      $q$ into v_cron;
    end if;
  exception when others then
    v_cron := '[]'::json;
  end;

  return json_build_object(
    'users', json_build_object(
      'total', (select count(*) from public.users),
      'active', (
        select count(*)
        from public.users u
        left join auth.users au on au.id = u.id
        where u.profile_status = 'active'
          and coalesce(au.last_sign_in_at, u.created_at) >= now() - interval '30 days'
      ),
      'inactive', (
        select count(*)
        from public.users u
        left join auth.users au on au.id = u.id
        where u.profile_status = 'active'
          and coalesce(au.last_sign_in_at, u.created_at) < now() - interval '30 days'
      ),
      'paused', (select count(*) from public.users where profile_status = 'paused'),
      'suspended', (
        select count(*) from public.users
        where status = 'suspended' or profile_status = 'suspended'
      ),
      'pendingDeletion', (
        select count(*) from public.users
        where status = 'pending_deletion' or profile_status = 'pending_deletion'
      )
    ),
    'registrations', (
      select coalesce(json_agg(json_build_object('day', d.day, 'count', d.cnt) order by d.day), '[]'::json)
      from (
        select gs::date as day, count(u.id)::integer as cnt
        from generate_series((current_date - 29), current_date, interval '1 day') gs
        left join public.users u on u.created_at::date = gs::date
        group by gs::date
      ) d
    ),
    'trials', json_build_object(
      'activeTrials', (
        select count(*) from public.users
        where section2_free_expires_at is not null
          and section2_free_expires_at > now()
      ),
      'expiredTrials', (
        select count(*) from public.users
        where section2_free_expires_at is not null
          and section2_free_expires_at <= now()
      ),
      'unlocks', (select count(*) from public.users where section2_unlocked)
    ),
    'revenue', json_build_object(
      'succeededIntents', (
        select coalesce(sum(amount), 0) from public.payment_intents where status = 'succeeded'
      ),
      'legacyPurchases', (
        select coalesce(sum(tp.amount), 0)
        from public.token_purchases tp
        where tp.mpesa_transaction_id is null
           or not exists (
             select 1 from public.payment_intents pi
             where pi.status = 'succeeded'
               and pi.mpesa_transaction_id is not null
               and pi.mpesa_transaction_id = tp.mpesa_transaction_id
           )
      ),
      'dedupedTotal', (
        select coalesce((
          select sum(amount) from public.payment_intents where status = 'succeeded'
        ), 0) + coalesce((
          select sum(tp.amount)
          from public.token_purchases tp
          where tp.mpesa_transaction_id is null
             or not exists (
               select 1 from public.payment_intents pi
               where pi.status = 'succeeded'
                 and pi.mpesa_transaction_id is not null
                 and pi.mpesa_transaction_id = tp.mpesa_transaction_id
             )
        ), 0)
      )
    ),
    'reports', json_build_object(
      'open', (
        select count(*) from public.reports
        where coalesce(status, 'open') in ('open', 'investigating', 'pending')
      ),
      'distinctReported', (select count(distinct reported_id) from public.reports)
    ),
    'health', json_build_object(
      'metrics', coalesce(v_health, '{}'::json),
      'openAlerts', coalesce(v_alerts, '[]'::json),
      'cron', coalesce(v_cron, '[]'::json)
    )
  );
end;
$$;

revoke all on function public.admin_dashboard_metrics() from public, anon;
grant execute on function public.admin_dashboard_metrics() to authenticated, service_role;
