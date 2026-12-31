-- PRODUCTION: verify the weekly match-generator HTTP call and retry once on failure.
-- Apply AFTER 20261231320000_production_security_events.sql.
-- Does not change the Tuesday 17:30 UTC schedule except to record the pg_net request id.
-- STATUS: NOT APPLIED. Production is hand-applied.
-- Matching copy: supabase/migrations/20261231330000_weekly_match_verification.sql

create table if not exists public.weekly_match_requests (
  request_id bigint primary key,
  created_at timestamptz not null default now()
);

create table if not exists public.job_failures (
  id uuid primary key default gen_random_uuid(),
  job_name text not null,
  request_id bigint,
  status_code integer,
  timed_out boolean,
  detail text not null,
  created_at timestamptz not null default now()
);

alter table public.weekly_match_requests enable row level security;
alter table public.job_failures enable row level security;
revoke all on public.weekly_match_requests from public, anon, authenticated;
revoke all on public.job_failures from public, anon, authenticated;
grant select, insert on public.weekly_match_requests to service_role;
grant select, insert on public.job_failures to service_role;

create or replace function public.weekly_match_status()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when not exists (select 1 from public.weekly_match_requests) then 'none'
    when exists (
      select 1
      from public.job_failures
      where job_name = 'weekly-match-generation'
        and created_at > now() - interval '8 days'
    ) then 'failed'
    else 'ok'
  end;
$$;

revoke all on function public.weekly_match_status() from public, anon, authenticated;
grant execute on function public.weekly_match_status() to service_role;

create or replace function public.verify_weekly_match_generation()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request bigint;
  v_status integer;
  v_timed_out boolean;
  v_retry bigint;
begin
  select request_id into v_request
  from public.weekly_match_requests
  order by created_at desc
  limit 1;

  if v_request is null then
    return;
  end if;

  select status_code, timed_out into v_status, v_timed_out
  from net._http_response
  where id = v_request;

  if v_status = 200 and coalesce(v_timed_out, false) = false then
    return;
  end if;

  insert into public.job_failures (job_name, request_id, status_code, timed_out, detail)
  values (
    'weekly-match-generation',
    v_request,
    v_status,
    v_timed_out,
    case
      when v_status is null then 'no response'
      when v_timed_out then 'timeout'
      else 'non-200'
    end
  );

  select net.http_post(
    url := 'https://mhdjnhiqahsllbczbzpk.supabase.co/functions/v1/match-generator',
    headers := (
      select jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || decrypted_secret,
        'apikey', decrypted_secret
      )
      from vault.decrypted_secrets
      where name = 'MATCH_GENERATOR_SERVICE_KEY'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  ) into v_retry;

  insert into public.weekly_match_requests (request_id) values (v_retry);
end;
$$;

revoke all on function public.verify_weekly_match_generation() from public, anon, authenticated;

select cron.alter_job(
  11,
  command := $cmd$
    insert into public.weekly_match_requests (request_id)
    select net.http_post(
      url := 'https://mhdjnhiqahsllbczbzpk.supabase.co/functions/v1/match-generator',
      headers := (
        select jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || decrypted_secret,
          'apikey', decrypted_secret
        )
        from vault.decrypted_secrets
        where name = 'MATCH_GENERATOR_SERVICE_KEY'
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 120000
    );
  $cmd$
);

select cron.schedule(
  'weekly-match-generation-verify',
  '35 17 * * 2',
  $$select public.verify_weekly_match_generation();$$
);
