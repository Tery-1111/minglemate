-- PRODUCTION: keep campus server-side so the old and new profile forms both work.
-- Apply AFTER 20261231270000_production_security_h1_h2_m4_h7.sql.
-- Owner-approved 2026-12-31 17:56 EAT.
--
-- Why: 20261231270000 revoked client UPDATE on users.campus_id. The frontend
-- still served by Vercel (d314239) sends campus_id in the profile setup
-- update, so that save fails with 42501. Also, authenticated still has
-- table-wide INSERT on public.users, so a new profile row could pick a campus.
--
-- What this does:
--   * Adds a SECURITY DEFINER BEFORE INSERT OR UPDATE trigger on public.users.
--     For client requests (session role authenticated or anon):
--       INSERT: campus_id is set from the verified email domain through
--               public.campus_id_for_verified_email (null if none).
--       UPDATE: campus_id is kept as it was (OLD.campus_id).
--     Server-side writers (postgres, service_role, supabase_auth_admin, and
--     SECURITY DEFINER functions such as set_campus_on_verification) are not
--     changed.
--   * Grants UPDATE (campus_id) back to authenticated, so the old form's
--     update no longer errors. The trigger silently keeps the stored campus.
--
-- Role detection: inside a SECURITY DEFINER function current_user is the
-- owner, so the request role is read from the "role" setting, which SET ROLE
-- (PostgREST) changes and SECURITY DEFINER does not.
--
-- Unchanged: trg_set_campus_on_verification, campus_id_for_verified_email,
-- existing campus values (no data is written by this file).
--
-- STATUS: APPLIED to production 2026-12-31 17:59:49 EAT (schema_migrations version 20261231145949).
--
-- ROLLBACK (commented):
-- /*
-- drop trigger if exists trg_campus_server_side on public.users;
-- drop function if exists public.enforce_campus_server_side();
-- revoke update (campus_id) on public.users from authenticated;
-- */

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
