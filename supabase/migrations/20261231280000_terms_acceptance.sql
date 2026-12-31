-- Store terms acceptance at email signup.
-- Matching production copy: supabase/sql/production/20261231280000_production_terms_acceptance.sql
-- Does not mark existing users as having accepted.

alter table public.users
  add column if not exists terms_accepted_at timestamptz,
  add column if not exists terms_version text;

revoke select (terms_accepted_at, terms_version),
       insert (terms_accepted_at, terms_version),
       update (terms_accepted_at, terms_version)
  on public.users from public, anon, authenticated;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  accepted boolean := coalesce(new.raw_user_meta_data->>'terms_accepted', '') in ('true', 't');
  version text := new.raw_user_meta_data->>'terms_version';
begin
  perform public.set_entitlement_context(
    'section2_trial_14d',
    'the product 14-day Section 2 trial, granted server-side when the account row is created',
    'auth.users',
    new.id::text);

  insert into public.users (
    id, email, section2_unlocked, section2_free_expires_at,
    terms_accepted_at, terms_version
  )
  values (
    new.id,
    new.email,
    false,
    now() + interval '14 days',
    case when accepted and version = 'unversioned' then now() else null end,
    case when accepted and version = 'unversioned' then 'unversioned' else null end
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;
