-- PRODUCTION: chat, Section 2 progress, messages UPDATE, notifications,
-- photo reads, and realtime. Apply in the SQL editor after the earlier
-- production files. Re-runnable. Does not replay the staging migration chain.
--
-- Owner decision (chat mode): keep bot-only inserts. messages_insert_own_sender
-- MUST continue to require is_bot = true. This file does not open typed chat.
--
-- Admin RPCs live in 20261231120000_production_admin_backend.sql, because
-- production currently has no admin_users / is_admin() backend.

-- ------------------------------------------------------------
-- 1. Chat inserts stay bot-only, paired, unblocked, and open
-- ------------------------------------------------------------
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

-- Recipients may mark a message read. No other column is client-writable.
revoke update on public.messages from anon, authenticated;
grant update (read) on public.messages to authenticated;

drop policy if exists "Users can update own messages" on public.messages;
drop policy if exists "messages_update_recipient_read" on public.messages;
create policy "messages_update_recipient_read"
  on public.messages for update
  to authenticated
  using (recipient_id = auth.uid())
  with check (recipient_id = auth.uid());

-- ------------------------------------------------------------
-- 2. Section 2 progress is pair-scoped; the counter is monotonic +1, max 20
-- ------------------------------------------------------------
create or replace function public.clamp_section2_questions_discussed()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.questions_discussed := least(greatest(coalesce(new.questions_discussed, 0), 0), 1);
  else
    new.questions_discussed := least(
      20,
      greatest(
        coalesce(old.questions_discussed, 0),
        least(
          coalesce(new.questions_discussed, 0),
          coalesce(old.questions_discussed, 0) + 1
        )
      )
    );
  end if;
  return new;
end;
$$;

drop trigger if exists trg_clamp_section2_questions_discussed on public.section2_chat_progress;
create trigger trg_clamp_section2_questions_discussed
  before insert or update on public.section2_chat_progress
  for each row execute function public.clamp_section2_questions_discussed();

drop policy if exists "section2_progress_insert_participants" on public.section2_chat_progress;
drop policy if exists "progress_insert_participants" on public.section2_chat_progress;
create policy "section2_progress_insert_participants"
  on public.section2_chat_progress for insert
  to authenticated
  with check (
    (user_id_a = auth.uid() or user_id_b = auth.uid())
    and public.users_are_paired(user_id_a, user_id_b)
  );

drop policy if exists "section2_progress_update_participants" on public.section2_chat_progress;
drop policy if exists "progress_update_participants" on public.section2_chat_progress;
create policy "section2_progress_update_participants"
  on public.section2_chat_progress for update
  to authenticated
  using (user_id_a = auth.uid() or user_id_b = auth.uid())
  with check (
    (user_id_a = auth.uid() or user_id_b = auth.uid())
    and public.users_are_paired(user_id_a, user_id_b)
  );

-- ------------------------------------------------------------
-- 3. Notifications: no client insert. Force Connect writes as definer.
-- ------------------------------------------------------------
drop policy if exists "System can insert notifications" on public.notifications;
revoke insert, update, delete on public.notifications from anon, authenticated, public;
grant select on public.notifications to authenticated;

-- ------------------------------------------------------------
-- 4. Photo metadata is not anonymously readable
-- ------------------------------------------------------------
drop policy if exists "photos_select_public" on public.photos;
revoke select on public.photos from anon;
grant select on public.photos to authenticated;

drop policy if exists "Allow anyone to view user grid photos" on public.user_photos;
revoke select on public.user_photos from anon;

-- ------------------------------------------------------------
-- 5. Legacy profile_photos bucket: drop the public read policy
-- ------------------------------------------------------------
drop policy if exists "Public Read Access for Profile Media" on storage.objects;
drop policy if exists "profile_photos_public_read" on storage.objects;

-- ------------------------------------------------------------
-- 6. Realtime: Home.jsx subscribes to notifications; Chat already uses messages
-- ------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'messages'
  ) then
    alter publication supabase_realtime add table public.messages;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'notifications'
  ) then
    alter publication supabase_realtime add table public.notifications;
  end if;
end
$$;
