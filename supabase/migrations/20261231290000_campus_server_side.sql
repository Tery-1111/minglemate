-- Keep campus server-side so the old and new profile forms both work.
-- Apply AFTER 20261231270000_security_h1_h2_m4_h7.sql.
-- Production copy: supabase/sql/production/20261231290000_production_campus_server_side.sql
-- Owner-approved 2026-12-31 17:56 EAT.
-- Already applied to production 2026-12-31 17:59:49 EAT
-- (schema_migrations version 20261231145949).

create or replace function public.enforce_campus_server_side()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_request_role text := current_setting('role', true);
begin
  if v_request_role in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.campus_id := public.campus_id_for_verified_email(new.id);
    else
      new.campus_id := old.campus_id;
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_campus_server_side() from public, anon, authenticated;

-- Named to sort before trg_section1_completion_guard, so that guard sees the
-- stored campus rather than the value the client sent.
drop trigger if exists trg_campus_server_side on public.users;
create trigger trg_campus_server_side
  before insert or update on public.users
  for each row execute function public.enforce_campus_server_side();

grant update (campus_id) on public.users to authenticated;
