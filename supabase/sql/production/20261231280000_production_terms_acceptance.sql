-- PRODUCTION: store terms acceptance at email signup.
-- Apply AFTER 20261231260000_production_relationship_visibility.sql.
-- Re-runnable. Does not mark existing users as having accepted.
-- Does not change the signup trial grant or the onboarding rules.
--
-- STATUS: NOT APPLIED. Production is hand-applied.
-- Matching copy: supabase/migrations/20261231280000_terms_acceptance.sql
--
-- The Terms page has no version string. New email signups that send
-- terms_accepted=true and terms_version=unversioned are recorded.
-- Google sign-in and existing users stay null.
-- NEEDS OWNER CONFIRMATION: the version string, Google sign-in, and
-- whether existing users must accept later.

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
  -- The trial is a grant like any other, so it says why: it is the product's
  -- own offer, granted server-side at signup, not a decision anyone made for
  -- this user. The recorder turns that into a ledger row whose expiry is
  -- checkable against created_at + 14 days.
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
