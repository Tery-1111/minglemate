-- Staging/fresh copy of supabase/sql/production/20261231180000_production_admin_phase0_security.sql
-- Idempotent. Production itself is maintained by supabase/sql/production/.

-- PRODUCTION: admin phase 0 security fixes for project mhdjnhiqahsllbczbzpk.
-- Apply in the SQL editor AFTER 20261231120000_production_admin_backend.sql.
-- Re-runnable. Does not loosen bot-only chat (messages inserts still require
-- is_bot = true) and does not change section2_chat_progress hardening.
--
-- STATUS: NOT APPLIED by this change. Production is hand-applied.
--
-- Matching staging/fresh copy:
--   supabase/migrations/20261231180000_admin_phase0_security.sql
--
-- ROLLBACK (commented; run only to undo this file):
-- /*
-- drop trigger if exists trg_guard_match_signals_payment_fields on public.match_signals;
-- drop function if exists public.guard_match_signals_payment_fields();
-- drop policy if exists "photos_select_authorized" on public.photos;
-- create policy "Users can read all photos" on public.photos for select to authenticated using (true);
-- drop policy if exists "user_photos_select_authorized" on public.user_photos;
-- create policy "Authenticated users can view user grid photos" on public.user_photos for select to authenticated using (true);
-- drop trigger if exists trg_enforce_bot_only_messages on public.messages;
-- drop function if exists public.enforce_bot_only_messages();
-- drop policy if exists "reports_insert_after_contact" on public.reports;
-- create policy "reports_insert_after_contact" on public.reports for insert to authenticated
-- with check (
--   reporter_id = auth.uid() and reported_id <> auth.uid()
--   and (
--     exists (select 1 from public.messages m
--             where m.sender_id = reported_id and m.recipient_id = auth.uid() and m.is_bot = false)
--     or exists (select 1 from public.connect_unlocks cu
--                where (cu.buyer_id = auth.uid() and cu.seller_id = reported_id)
--                   or (cu.buyer_id = reported_id and cu.seller_id = auth.uid()))
--   )
-- );
-- create policy "Users can insert own token purchases" on public.token_purchases
--   for insert to authenticated with check (auth.uid() = user_id);
-- create policy "Users can insert gift transactions" on public.gift_transactions
--   for insert to authenticated with check (auth.uid() = gifter_user_id);
-- grant insert on public.token_purchases to authenticated;
-- grant insert on public.gift_transactions to authenticated;
-- */

-- ------------------------------------------------------------
-- 1. Client inserts on payment-record tables are closed.
--    payment-callback and other service-role writers keep working
--    because they bypass RLS.
-- ------------------------------------------------------------
drop policy if exists "Users can insert own token purchases" on public.token_purchases;
drop policy if exists "Users can insert gift transactions" on public.gift_transactions;
revoke insert, update, delete, truncate on public.token_purchases from public, anon, authenticated;
revoke insert, update, delete, truncate on public.gift_transactions from public, anon, authenticated;
grant select on public.token_purchases to authenticated;
grant select on public.gift_transactions to authenticated;
grant select, insert, update, delete on public.token_purchases to service_role;
grant select, insert, update, delete on public.gift_transactions to service_role;

-- Legacy payments table: clients must not invent completed rows.
revoke insert, update, delete, truncate on public.payments from public, anon, authenticated;

-- ------------------------------------------------------------
-- 2. match_signals payment fields are server-owned.
-- ------------------------------------------------------------
create or replace function public.guard_match_signals_payment_fields()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_role text;
begin
  v_role := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  );

  if v_role = 'service_role' or (v_role is null and session_user in ('postgres', 'supabase_admin')) then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.payment_status := coalesce(new.payment_status, 'unpaid');
    if new.payment_status is distinct from 'unpaid' or new.unlocked_at is not null then
      raise exception 'payment_status and unlocked_at are server-owned'
        using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;

  if new.payment_status is distinct from old.payment_status
     or new.unlocked_at is distinct from old.unlocked_at then
    raise exception 'payment_status and unlocked_at are server-owned'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_match_signals_payment_fields on public.match_signals;
create trigger trg_guard_match_signals_payment_fields
  before insert or update on public.match_signals
  for each row execute function public.guard_match_signals_payment_fields();

revoke update on public.match_signals from public, anon, authenticated;
grant update (is_interested) on public.match_signals to authenticated;

-- Live ALL policy has USING but no WITH CHECK, so a participant could
-- rewrite sender_id/receiver_id. Keep the same membership rule on write.
drop policy if exists "Allow users to handle their own signals" on public.match_signals;
create policy "Allow users to handle their own signals" on public.match_signals
  for all to authenticated
  using ((auth.uid() = sender_id) or (auth.uid() = receiver_id))
  with check ((auth.uid() = sender_id) or (auth.uid() = receiver_id));

-- ------------------------------------------------------------
-- 3. Unused table privileges, including TRUNCATE.
-- ------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'v', 'm', 'p')
  loop
    execute format(
      'revoke truncate, trigger, references on table public.%I from public, anon, authenticated',
      r.relname
    );
    execute format(
      'revoke insert, update, delete, truncate on table public.%I from anon',
      r.relname
    );
  end loop;
end $$;

revoke insert, update, delete, truncate on public.app_settings from public, anon, authenticated;
revoke insert, update, delete, truncate on public.system_alerts from public, anon, authenticated;

-- Live notifications grants still allow UPDATE/DELETE, and RLS only has SELECT.
revoke insert, update, delete, truncate on public.notifications from public, anon, authenticated;
grant select on public.notifications to authenticated;

-- ------------------------------------------------------------
-- 4. Pin search_path on every public function that still has a
--    mutable search_path.
-- ------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and (
        p.proconfig is null
        or not exists (
          select 1 from unnest(p.proconfig) cfg where cfg like 'search_path=%'
        )
      )
  loop
    execute format('alter function %s set search_path = public', r.sig);
  end loop;
end $$;

-- ------------------------------------------------------------
-- 5. Trigger functions are not a client API.
-- ------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in
    select distinct p.oid::regprocedure as sig
    from pg_trigger t
    join pg_proc p on p.oid = t.tgfoid
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'auth')
      and not t.tgisinternal
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
  end loop;
end $$;

do $$
begin
  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'rls_auto_enable'
  ) then
    revoke all on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'handle_new_user'
  ) then
    revoke all on function public.handle_new_user() from public, anon, authenticated;
  end if;
  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'grant_initial_free_trial'
  ) then
    revoke all on function public.grant_initial_free_trial() from public, anon, authenticated;
  end if;
end $$;

-- ------------------------------------------------------------
-- 6. Photo metadata reads match storage: self, paired/matched,
--    or a current Discover candidate.
-- ------------------------------------------------------------
drop policy if exists "Users can read all photos" on public.photos;
drop policy if exists "photos_select_authorized" on public.photos;
create policy "photos_select_authorized" on public.photos
  for select to authenticated
  using (public.can_view_user_photos(user_id::text));

drop policy if exists "Authenticated users can view user grid photos" on public.user_photos;
drop policy if exists "user_photos_select_authorized" on public.user_photos;
create policy "user_photos_select_authorized" on public.user_photos
  for select to authenticated
  using (public.can_view_user_photos(user_id::text));

-- ------------------------------------------------------------
-- 7. Reports work for paired users under bot-only chat.
--    A pair can report even when the only messages are bot prompts.
--    Non-bot contact and Connect unlock remain accepted paths.
-- ------------------------------------------------------------
alter table public.reports add column if not exists created_at timestamptz default now();

drop policy if exists "reports_insert_after_contact" on public.reports;
create policy "reports_insert_after_contact" on public.reports
  for insert to authenticated
  with check (
    reporter_id = auth.uid()
    and reported_id <> auth.uid()
    and (
      public.users_are_paired(auth.uid(), reported_id)
      or exists (
        select 1 from public.messages m
        where m.sender_id = reported_id
          and m.recipient_id = auth.uid()
          and m.is_bot = false
      )
      or exists (
        select 1 from public.connect_unlocks cu
        where (cu.buyer_id = auth.uid() and cu.seller_id = reported_id)
           or (cu.buyer_id = reported_id and cu.seller_id = auth.uid())
      )
    )
  );

-- Keep the existing list signature; fill created_at now that the column exists.
create or replace function public.admin_reports_list(
  p_limit int default 100,
  p_offset int default 0
)
returns table (
  id uuid,
  reporter_id uuid,
  reporter_name text,
  reported_id uuid,
  reported_name text,
  reason text,
  created_at timestamptz,
  reporter_status text
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  return query
    select r.id,
           r.reporter_id,
           ru.full_name,
           r.reported_id,
           eu.full_name,
           r.reason,
           r.created_at,
           pu.profile_status
    from public.reports r
    left join public.users ru on ru.id = r.reporter_id
    left join public.users eu on eu.id = r.reported_id
    left join public.users pu on pu.id = r.reported_id
    order by r.created_at desc nulls last, r.id desc
    limit least(coalesce(p_limit, 100), 200)
    offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

revoke all on function public.admin_reports_list(int, int) from public, anon;
grant execute on function public.admin_reports_list(int, int) to authenticated, service_role;

-- ------------------------------------------------------------
-- 7b. Bot-only chat is enforced in the database, not only in RLS.
--     Authenticated clients still hold INSERT on messages. The live
--     policy already requires is_bot = true, but the column default is
--     false and Chat.jsx still contained a free-text insert path.
--     A trigger rejects every non-bot insert, including omitted is_bot.
-- ------------------------------------------------------------
create or replace function public.enforce_bot_only_messages()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(new.is_bot, false) is not true then
    raise exception 'user-to-user free-text messages are not allowed'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_enforce_bot_only_messages on public.messages;
create trigger trg_enforce_bot_only_messages
  before insert or update
  on public.messages
  for each row execute function public.enforce_bot_only_messages();

revoke all on function public.enforce_bot_only_messages() from public, anon, authenticated;

drop policy if exists "messages_insert_own_sender" on public.messages;
create policy "messages_insert_own_sender" on public.messages for insert to authenticated
with check (
  sender_id = auth.uid()
  and is_bot = true
  and public.users_are_paired(auth.uid(), recipient_id)
  and not exists (select 1 from public.user_blocks ub
                  where (ub.blocker_id = auth.uid() and ub.blocked_id = recipient_id)
                     or (ub.blocker_id = recipient_id and ub.blocked_id = auth.uid()))
  and not exists (select 1 from public.conversations c
                  where ((c.user_a_id = auth.uid() and c.user_b_id = recipient_id)
                      or (c.user_b_id = auth.uid() and c.user_a_id = recipient_id))
                    and c.status in ('locked', 'unmatched'))
);

revoke insert, delete, truncate on public.messages from anon;
alter table public.messages alter column is_bot set default false;

-- ------------------------------------------------------------
-- 8. Retire legacy admin functions that skip admin_users.
-- ------------------------------------------------------------
do $$
begin
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'admin_update_user_status'
  ) then
    execute 'revoke all on function public.admin_update_user_status(uuid, text) from public, anon, authenticated, service_role';
    execute 'alter function public.admin_update_user_status(uuid, text) set search_path = public';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'get_admin_match_stats'
  ) then
    execute 'revoke all on function public.get_admin_match_stats() from public, anon, authenticated';
    execute 'alter function public.get_admin_match_stats() set search_path = public';
  end if;
end $$;

-- ------------------------------------------------------------
-- 9. Idempotency record for the IntaSend webhook.
-- ------------------------------------------------------------
create table if not exists public.intasend_webhook_events (
  invoice_id text primary key,
  user_id uuid,
  state text,
  amount numeric,
  processed_at timestamptz not null default now()
);

alter table public.intasend_webhook_events enable row level security;
revoke all on public.intasend_webhook_events from public, anon, authenticated;
grant select, insert, update on public.intasend_webhook_events to service_role;
