-- PRODUCTION: one-time terms acceptance for signed-in users whose terms_accepted_at is null.
-- Apply AFTER 20261231280000_production_terms_acceptance.sql.
-- Re-runnable. Does not send anyone back to onboarding.
-- STATUS: NOT APPLIED. Production is hand-applied.
-- Matching copy: supabase/migrations/20261231310000_terms_accept_gate.sql

create or replace function public.users_protect_terms()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_setting('role', true) in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.terms_accepted_at := null;
      new.terms_version := null;
    else
      new.terms_accepted_at := old.terms_accepted_at;
      new.terms_version := old.terms_version;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_users_protect_terms on public.users;
create trigger trg_users_protect_terms
  before insert or update on public.users
  for each row execute function public.users_protect_terms();

create or replace function public.my_terms_accepted()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select terms_accepted_at is not null
  from public.users
  where id = auth.uid();
$$;

create or replace function public.accept_terms()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  update public.users
     set terms_accepted_at = coalesce(terms_accepted_at, now()),
         terms_version = coalesce(terms_version, 'unversioned')
   where id = auth.uid();
end;
$$;

revoke all on function public.my_terms_accepted() from public, anon;
revoke all on function public.accept_terms() from public, anon;
grant execute on function public.my_terms_accepted() to authenticated;
grant execute on function public.accept_terms() to authenticated;
