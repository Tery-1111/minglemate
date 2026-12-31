-- PRODUCTION: campus from verified email domain, photo bucket limits,
-- message rate limit, and notification wording support.
-- Apply AFTER 20261231260000_production_relationship_visibility.sql.
-- Re-runnable. Leaves a non-null campus_id unchanged.
-- One-time backfill, owner-approved 2026-12-31: set campus_id from
-- campuses.email_domain only when campus_id is null and the verified
-- email domain matches. A mismatched campus is left unchanged.
-- Does not deploy the send-notification Edge Function.
--
-- STATUS: NOT APPLIED. Production is hand-applied.
-- Matching copy: supabase/migrations/20261231270000_security_h1_h2_m4_h7.sql
--
-- Message limit reused from the migration chain:
--   30 messages per sender per rolling hour. Owner-approved 2026-12-31.
--   Live production currently has no messages_rate_limit trigger.
--
-- ROLLBACK (commented):
-- /*
-- drop trigger if exists trg_set_campus_on_verification on auth.users;
-- drop function if exists public.set_campus_on_verification();
-- drop function if exists public.campus_id_for_verified_email(uuid);
-- grant insert (campus_id), update (campus_id) on public.users to authenticated;
-- drop trigger if exists messages_rate_limit on public.messages;
-- drop function if exists public.enforce_message_rate_limit();
-- */

-- ------------------------------------------------------------
-- H1. Campus comes from the verified university email domain.
--     Clients cannot insert or update campus_id.
--     A non-null campus_id is left unchanged.
--     A null campus_id is filled only when the verified email domain matches.
-- ------------------------------------------------------------
revoke insert (campus_id), update (campus_id) on public.users from public, anon, authenticated;

create or replace function public.campus_id_for_verified_email(p_user_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public, auth
as $$
  select c.id
  from auth.users a
  join public.campuses c
    on lower(c.email_domain) = lower(split_part(coalesce(a.email, ''), '@', 2))
  where a.id = p_user_id
    and a.email_confirmed_at is not null
  limit 1;
$$;

create or replace function public.set_campus_on_verification()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if new.email_confirmed_at is not null
     and (tg_op = 'INSERT' or old.email_confirmed_at is null) then
    update public.users
    set campus_id = public.campus_id_for_verified_email(new.id)
    where id = new.id
      and campus_id is null;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_set_campus_on_verification on auth.users;
create trigger trg_set_campus_on_verification
  after insert or update of email_confirmed_at on auth.users
  for each row execute function public.set_campus_on_verification();

revoke all on function public.campus_id_for_verified_email(uuid) from public, anon, authenticated;
revoke all on function public.set_campus_on_verification() from public, anon, authenticated;

-- Owner-approved one-time backfill. Only empty campuses whose verified
-- email domain matches a campus. Existing campus values stay as they are.
update public.users u
set campus_id = public.campus_id_for_verified_email(u.id)
where u.campus_id is null
  and public.campus_id_for_verified_email(u.id) is not null;

-- ------------------------------------------------------------
-- H2. Photo buckets: 5 MB, JPEG/PNG/WebP only.
--     Matches the client checks in Photos.jsx and PhotoUpload.jsx.
-- ------------------------------------------------------------
update storage.buckets
set file_size_limit = 5242880,
    allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
where id in ('user-photos', 'profile_photos');

-- ------------------------------------------------------------
-- M4. Reinstall the migration-chain message rate limit:
--     30 messages per sender per rolling hour.
-- ------------------------------------------------------------
create or replace function public.enforce_message_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (
    select count(*)
    from public.messages m
    where m.sender_id = new.sender_id
      and m.sent_at > now() - interval '1 hour'
  ) >= 30 then
    raise exception 'RATE_LIMITED'
      using errcode = 'P0001',
            hint = 'Wait a bit before sending more messages.';
  end if;
  return new;
end;
$$;

drop trigger if exists messages_rate_limit on public.messages;
create trigger messages_rate_limit
  before insert on public.messages
  for each row execute function public.enforce_message_rate_limit();

revoke all on function public.enforce_message_rate_limit() from public, anon, authenticated;
