-- Remaining admin-panel and chat hardening after the consolidated chain.
--
-- 1. admin_matches_list / admin_user_detail / admin_overview counted only
--    public.matches. Weekly Tier 1 / Tier 2 live in match_history, and
--    matches_tier_check admits only qrashe, so the Tier 1 and Tier 2 admin
--    filters always returned empty.
-- 2. messages_insert_own_sender required the caller as sender and rejected
--    blocks / locked conversations, but any unblocked recipient was allowed.
--    Inserts now also require users_are_paired().
-- 3. section2_chat_progress let a participant write any questions_discussed
--    value for any other user id. Inserts/updates now require a real pair,
--    and a trigger clamps the counter so it can only stay or rise by one,
--    never above 20.
--
-- Idempotent. Does not rewrite already-recorded earlier versions.

-- ------------------------------------------------------------
-- 1. Admin match records include weekly Tier 1 / Tier 2
-- ------------------------------------------------------------
create or replace function public.admin_matches_list(
  p_filter text default 'all',
  p_page integer default 0
)
returns json
language plpgsql
security definer
set search_path = public
as $$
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
      coalesce(ma.tier, 'qrashe') as tier,
      ma.compatibility_score,
      ma.created_at,
      ma.user_a_id,
      ma.user_b_id
    from public.matches ma
    where ma.tier = 'qrashe' or ma.tier is null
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
$$;

grant execute on function public.admin_matches_list(text, integer) to authenticated;

create or replace function public.admin_overview()
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  result json;
begin
  if not public.is_admin() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  select json_build_object(
    'campuses', (
      select coalesce(json_agg(c order by c.name), '[]'::json)
      from public.campuses c
    ),
    'stats', (
      select json_build_object(
        'totalUsers', (select count(*) from public.users),
        'activeUsers', (select count(*) from public.users where profile_status = 'active'),
        'section1Complete', (select count(*) from public.users where section1_complete),
        'section2Unlocked', (select count(*) from public.users where section2_unlocked),
        'totalMessages', (select count(*) from public.messages),
        'totalMatches', (
          (select count(*) from public.matches)
          + (select count(*) from public.match_history mh
              where mh.tier1_match_id is not null
                and mh.user_id <> mh.tier1_match_id
                and not exists (
                  select 1 from public.match_history other
                  where other.week_id is not distinct from mh.week_id
                    and other.user_id = mh.tier1_match_id
                    and other.tier1_match_id = mh.user_id
                    and other.user_id < mh.user_id
                ))
          + (select count(*) from public.match_history mh
              where mh.tier2_match_id is not null
                and mh.user_id <> mh.tier2_match_id
                and not exists (
                  select 1 from public.match_history other
                  where other.week_id is not distinct from mh.week_id
                    and other.user_id = mh.tier2_match_id
                    and other.tier2_match_id = mh.user_id
                    and other.user_id < mh.user_id
                ))
        ),
        'pendingPayments', (
          select count(*) from public.payment_intents where status = 'pending'
        ),
        'openReports', (select count(*) from public.reports)
      )
    ),
    'transactions', (
      select coalesce(json_agg(t order by t.created_at desc), '[]'::json)
      from (
        select
          pi.id,
          pi.user_id,
          u.full_name as user_name,
          pi.purpose,
          pi.amount,
          pi.status,
          pi.created_at,
          pi.mpesa_transaction_id,
          null::text as legacy_marker
        from public.payment_intents pi
        left join public.users u on u.id = pi.user_id
        order by pi.created_at desc
        limit 100
      ) t
    ),
    'legacy_transactions', (
      select coalesce(json_agg(t order by t.created_at desc), '[]'::json)
      from (
        select
          tp.id,
          tp.user_id,
          u.full_name as user_name,
          'section2_unlock'::text as purpose,
          tp.amount,
          tp.status,
          tp.created_at,
          tp.mpesa_transaction_id,
          'legacy'::text as legacy_marker
        from public.token_purchases tp
        left join public.users u on u.id = tp.user_id
        order by tp.created_at desc
        limit 100
      ) t
    )
  ) into result;

  return result;
end;
$$;

grant execute on function public.admin_overview() to authenticated;

-- Keep admin_user_detail's other categories; only the matches slice changes.
create or replace function public.admin_user_detail(
  p_user_id uuid,
  p_categories text[] default array['profile','status'],
  p_reason text default null
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin uuid;
  result json;
  v_sensitive boolean := false;
begin
  select au.user_id into v_admin
  from public.admin_users au
  where au.user_id = auth.uid();
  if v_admin is null then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if 'contacts' = any (p_categories) or 'questionnaire' = any (p_categories) then
    v_sensitive := true;
  end if;

  if v_sensitive and (p_reason is null or length(trim(p_reason)) < 4) then
    raise exception 'A reason (min 4 characters) is required to access contacts or questionnaire answers';
  end if;

  select json_build_object(
    'profile', (
      select row_to_json(t)
      from (
        select
          ur.id, ur.full_name, ur.email, ur.gender, ur.age, ur.bio,
          ur.created_at, ur.campus_id, c.name as campus_name
        from public.users ur
        left join public.campuses c on c.id = ur.campus_id
        where ur.id = p_user_id
      ) t
    ),
    'status', (
      select json_build_object(
        'profile_status', ur.profile_status,
        'status', coalesce(ur.profile_status, 'active'),
        'section1_complete', ur.section1_complete,
        'section2_unlocked', ur.section2_unlocked,
        'is_active', (coalesce(ur.profile_status, '') = 'active'),
        'interests', ur.interests,
        'share_phone', ur.share_phone,
        'share_whatsapp', ur.share_whatsapp,
        'share_social', (coalesce(ur.share_social_instagram, false)
                         or coalesce(ur.share_social_x, false)
                         or coalesce(ur.share_social_tiktok, false))
      )
      from public.users ur where ur.id = p_user_id
    ),
    'photos', (
      select coalesce(json_agg(row_to_json(p) order by p.display_order), '[]'::json)
      from public.photos p
      where p.user_id = p_user_id and p.photo_type in ('facial','full_body')
    ),
    'questionnaire', case
      when 'questionnaire' = any (p_categories) then (
        select coalesce(
          json_agg(
            json_build_object(
              'question_number', qn.qn,
              'responses_array', ur2.responses_array[qn.qn]
            )
            order by qn.qn
          ),
          '[]'::json
        )
        from generate_series(1, 50) as qn(qn)
        join public.user_responses ur2 on ur2.user_id = p_user_id
      )
      else null
    end,
    'contacts', case
      when 'contacts' = any (p_categories) then (
        select json_build_object(
          'phone', ur.phone,
          'whatsapp_number', ur.whatsapp_number,
          'social_handles', concat_ws(' · ',
            nullif(ur.social_instagram, ''),
            nullif(ur.social_x, ''),
            nullif(ur.social_tiktok, ''))
        )
        from public.users ur where ur.id = p_user_id
      )
      else null
    end,
    'matches', case
      when 'matches' = any (p_categories) then (
        select coalesce(json_agg(row_to_json(m)), '[]'::json)
        from (
          select
            ma.id::text as id,
            coalesce(ma.tier, 'qrashe') as tier,
            ma.compatibility_score,
            ma.created_at,
            case when ma.user_a_id = p_user_id
                 then ma.user_b_id else ma.user_a_id end as partner_id,
            pu.full_name as partner_name
          from public.matches ma
          join public.users pu
            on pu.id = case when ma.user_a_id = p_user_id
                            then ma.user_b_id else ma.user_a_id end
          where ma.user_a_id = p_user_id or ma.user_b_id = p_user_id
          union all
          select
            ('tier1:' || mh.tier1_match_id::text),
            'tier1',
            null::integer,
            coalesce(mh.delivered_at, now()),
            mh.tier1_match_id,
            pu.full_name
          from public.match_history mh
          join public.users pu on pu.id = mh.tier1_match_id
          where mh.user_id = p_user_id and mh.tier1_match_id is not null
          union all
          select
            ('tier2:' || mh.tier2_match_id::text),
            'tier2',
            null::integer,
            coalesce(mh.delivered_at, now()),
            mh.tier2_match_id,
            pu.full_name
          from public.match_history mh
          join public.users pu on pu.id = mh.tier2_match_id
          where mh.user_id = p_user_id and mh.tier2_match_id is not null
          order by 4 desc
          limit 50
        ) m
      )
      else null
    end
  ) into result
  from (select 1) x;

  if v_sensitive then
    insert into public.admin_audit_log (admin_id, target_user_id, category, details)
    values (
      v_admin, p_user_id,
      case
        when 'contacts' = any (p_categories) and 'questionnaire' = any (p_categories)
          then 'contacts+questionnaire'
        when 'contacts' = any (p_categories) then 'contacts'
        else 'questionnaire'
      end,
      json_build_object('reason', p_reason)
    );
  end if;

  return result;
end;
$$;

grant execute on function public.admin_user_detail(uuid, text[], text) to authenticated;

-- ------------------------------------------------------------
-- 2. Chat inserts require a real pair
-- ------------------------------------------------------------
drop policy if exists "messages_insert_own_sender" on public.messages;
create policy "messages_insert_own_sender"
  on public.messages for insert
  to authenticated
  with check (
    sender_id = auth.uid()
    and is_bot = true
    and public.users_are_paired(auth.uid(), recipient_id)
    and not exists (
      select 1 from public.user_blocks ub
      where (ub.blocker_id = auth.uid() and ub.blocked_id = recipient_id)
         or (ub.blocker_id = recipient_id and ub.blocked_id = auth.uid())
    )
    and not exists (
      select 1 from public.conversations c
      where (
        (c.user_a_id = auth.uid() and c.user_b_id = recipient_id)
        or (c.user_b_id = auth.uid() and c.user_a_id = recipient_id)
      )
      and c.status in ('locked','unmatched')
    )
  );

-- ------------------------------------------------------------
-- 3. Section 2 progress is pair-scoped and the counter is clamped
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
