-- PRODUCTION: remaining admin match listing, chat pairing, and Section 2
-- progress hardening. Apply in the SQL editor after the earlier production
-- files. Re-runnable. Does not replay the staging migration chain.
--
-- Production matches is the legacy pair table (status matched/active), not
-- the chain's qrashe-only shape. Weekly Tier 1 / Tier 2 live in match_history.

-- ------------------------------------------------------------
-- 1. Chat inserts require a real pair
-- ------------------------------------------------------------
drop policy if exists "messages_insert_own_sender" on public.messages;
create policy "messages_insert_own_sender" on public.messages for insert to authenticated
with check (
  sender_id = auth.uid()
  and public.users_are_paired(auth.uid(), recipient_id)
  and not exists (select 1 from public.user_blocks ub
                  where (ub.blocker_id = auth.uid() and ub.blocked_id = recipient_id)
                     or (ub.blocker_id = recipient_id and ub.blocked_id = auth.uid()))
  and not exists (select 1 from public.conversations c
                  where ((c.user_a_id = auth.uid() and c.user_b_id = recipient_id)
                      or (c.user_b_id = auth.uid() and c.user_a_id = recipient_id))
                    and c.status in ('locked', 'unmatched'))
);

-- ------------------------------------------------------------
-- 2. Section 2 progress is pair-scoped and the counter is clamped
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
create policy "section2_progress_insert_participants"
  on public.section2_chat_progress for insert
  to authenticated
  with check (
    (user_id_a = auth.uid() or user_id_b = auth.uid())
    and public.users_are_paired(user_id_a, user_id_b)
  );

drop policy if exists "section2_progress_update_participants" on public.section2_chat_progress;
create policy "section2_progress_update_participants"
  on public.section2_chat_progress for update
  to authenticated
  using (user_id_a = auth.uid() or user_id_b = auth.uid())
  with check (
    (user_id_a = auth.uid() or user_id_b = auth.uid())
    and public.users_are_paired(user_id_a, user_id_b)
  );

-- ------------------------------------------------------------
-- 3. Admin match list includes weekly Tier 1 / Tier 2, when the
--    admin backend is present on this project.
-- ------------------------------------------------------------
do $admin$
begin
  if to_regprocedure('public.is_admin()') is null then
    raise notice 'public.is_admin() is absent; admin_matches_list was not replaced';
    return;
  end if;

  execute $fn$
    create or replace function public.admin_matches_list(
      p_filter text default 'all',
      p_page integer default 0
    )
    returns json
    language plpgsql
    security definer
    set search_path = public
    as $body$
    declare
      result json;
      v_offset integer;
      v_filter text;
    begin
      if not public.is_admin() then
        raise exception 'Forbidden' using errcode = '42501';
      end if;

      v_offset := greatest(coalesce(p_page, 0), 0) * 25;
      v_filter := coalesce(nullif(trim(p_filter), ''), 'all');

      with weekly as (
        select
          ('tier1:' || least(mh.user_id, mh.tier1_match_id)::text || ':' || greatest(mh.user_id, mh.tier1_match_id)::text || ':' || coalesce(mh.week_id, '')) as id,
          'tier1'::text as tier,
          null::integer as compatibility_score,
          coalesce(mh.delivered_at, now()) as created_at,
          least(mh.user_id, mh.tier1_match_id) as user_a_id,
          greatest(mh.user_id, mh.tier1_match_id) as user_b_id
        from public.match_history mh
        where mh.tier1_match_id is not null
          and mh.user_id <> mh.tier1_match_id
          and not exists (
            select 1 from public.match_history other
            where other.week_id is not distinct from mh.week_id
              and other.user_id = mh.tier1_match_id
              and other.tier1_match_id = mh.user_id
              and other.user_id < mh.user_id
          )
        union all
        select
          ('tier2:' || least(mh.user_id, mh.tier2_match_id)::text || ':' || greatest(mh.user_id, mh.tier2_match_id)::text || ':' || coalesce(mh.week_id, '')),
          'tier2'::text,
          null::integer,
          coalesce(mh.delivered_at, now()),
          least(mh.user_id, mh.tier2_match_id),
          greatest(mh.user_id, mh.tier2_match_id)
        from public.match_history mh
        where mh.tier2_match_id is not null
          and mh.user_id <> mh.tier2_match_id
          and not exists (
            select 1 from public.match_history other
            where other.week_id is not distinct from mh.week_id
              and other.user_id = mh.tier2_match_id
              and other.tier2_match_id = mh.user_id
              and other.user_id < mh.user_id
          )
      ),
      qrashe as (
        select
          ma.id::text as id,
          'qrashe'::text as tier,
          ma.compatibility_score,
          coalesce(ma.created_at, now()) as created_at,
          ma.user_a_id,
          ma.user_b_id
        from public.matches ma
        where ma.status in ('matched', 'active')
      ),
      combined as (
        select * from weekly
        union all
        select * from qrashe
      ),
      filtered as (
        select * from combined
        where v_filter = 'all' or tier = v_filter
      )
      select json_build_object(
        'total', (select count(*) from filtered),
        'matches', (
          select coalesce(json_agg(row_to_json(t)), '[]'::json)
          from (
            select
              f.id,
              f.tier,
              f.compatibility_score,
              f.created_at,
              f.user_a_id,
              ua.full_name as user_a_name,
              f.user_b_id,
              ub.full_name as user_b_name,
              (exists (
                select 1 from public.conversations cv
                where (cv.user_a_id = f.user_a_id and cv.user_b_id = f.user_b_id)
                   or (cv.user_a_id = f.user_b_id and cv.user_b_id = f.user_a_id)
              )) as has_conversation
            from filtered f
            left join public.users ua on ua.id = f.user_a_id
            left join public.users ub on ub.id = f.user_b_id
            order by f.created_at desc
            limit 25
            offset v_offset
          ) t
        )
      ) into result;

      return result;
    end;
    $body$;
  $fn$;

  execute 'grant execute on function public.admin_matches_list(text, integer) to authenticated';
end;
$admin$;
