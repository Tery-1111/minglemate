-- PRODUCTION: verify uploaded photos by file signature, and hide unverified photos from everyone except the owner.
-- Apply AFTER 20261231290000_production_campus_server_side.sql.
-- Re-runnable. Does not change the PR #55 relationship rules except to require photos.verified for a non-owner.
-- Existing rows stay unverified until the read-only backfill script checks their bytes and a later approved write marks them.
-- STATUS: NOT APPLIED. Production is hand-applied.
-- Matching copy: supabase/migrations/20261231300000_photo_verification.sql

alter table public.photos
  add column if not exists verified boolean not null default false;

revoke insert (verified), update (verified) on public.photos from public, anon, authenticated;

create or replace function public.photos_force_unverified()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_setting('role', true) in ('authenticated', 'anon') then
    new.verified := false;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_photos_force_unverified on public.photos;
create trigger trg_photos_force_unverified
  before insert or update on public.photos
  for each row execute function public.photos_force_unverified();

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
  if kind in ('facial', 'profile', '') and not exists (
    select 1 from public.photos p
    where p.user_id = owner and p.photo_type = 'facial' and p.verified
  ) then
    return false;
  end if;
  if kind in ('full_body') or kind like 'full_body%' then
    if not exists (
      select 1 from public.photos p
      where p.user_id = owner and p.photo_type = 'full_body' and p.verified
    ) then
      return false;
    end if;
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
  select p.photo_type into kind
  from public.photos p
  where p.user_id::text = owner_text
    and p.photo_url like '%/user-photos/' || object_name || '%'
  limit 1;
  if kind is null then
    filename := lower(split_part(coalesce(object_name, ''), '/', 2));
    if filename like 'full_body%' or filename like 'full-%' then
      kind := 'full_body';
    else
      kind := 'facial';
    end if;
  end if;
  return public.can_view_user_photo(owner_text, kind);
end;
$$;
