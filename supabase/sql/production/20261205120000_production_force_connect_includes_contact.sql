-- PRODUCTION change record: Force Connect (the Qrashe) includes the contact
-- snapshot. Project mhdjnhiqahsllbczbzpk. APPLIED 2026-12-05 (owner-approved, hand-applied after a rolled-back test, T0-T9 all passed).
--
-- Owner ruling (2026-12-05): exactly three prices exist. KSh 50 Tier 2,
-- KSh 70 Tier 1, KSh 80 Force Connect. Force Connect and Qrashe are one
-- thing; the KSh 80 buys the Qrashe AND the crush's contact details.
--
-- Before: complete_force_connect created the match, the active conversation,
-- the bot message and the notification, but never wrote public.connect_unlocks,
-- so the buyer needed a second payment (purpose connect_qrashe, KSh 50).
--
-- After: the same function also writes the buyer's snapshot of the crush's
-- shared contact fields (tier 'qrashe', amount = the intent's amount),
-- exactly as complete_connect_unlock does. The snapshot is written BEFORE the
-- "qrashe conversation already active" early return, so a buyer whose pair
-- already has an active Qrashe (for example the crush paying to Force Connect
-- the original buyer) still receives the contact they paid for. It is
-- idempotent: on conflict (buyer_id, seller_id) do nothing.
--
-- Unchanged on purpose: signature, SECURITY DEFINER, search_path 'public',
-- owner, ACL ({postgres, service_role}), the match / conversation / message /
-- notification logic, and the connect_qrashe allowance in the payment_intents
-- purpose check and in complete_connect_unlock (dead once nothing can
-- initiate it; cleanup is a separate later change).
begin;

create or replace function public.complete_force_connect(intent_id uuid)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  it public.payment_intents;
  buyer public.users;
  target public.users;
  pair_a uuid;
  pair_b uuid;
  affected_rows integer;
begin
  select pi.* into it
  from public.payment_intents pi
  where pi.id = intent_id
  for update;

  if it.id is null
     or it.purpose <> 'force_connect'
     or it.recipient_user_id is null
     or it.status <> 'succeeded' then
    return;
  end if;

  select u.* into buyer from public.users u where u.id = it.user_id;
  select u.* into target from public.users u where u.id = it.recipient_user_id;

  if buyer.id is null or target.id is null or buyer.id = target.id then
    return;
  end if;

  pair_a := least(buyer.id, target.id);
  pair_b := greatest(buyer.id, target.id);

  -- The KSh 80 includes the crush's contact details: snapshot only the fields
  -- the crush chose to share. Runs before the early return below.
  insert into public.connect_unlocks (
    buyer_id, seller_id, tier, amount, payment_intent_id,
    phone, whatsapp_number, email, social_instagram, social_x, social_tiktok
  )
  select buyer.id, target.id, 'qrashe', it.amount, it.id,
    case when target.share_phone then target.phone end,
    case when target.share_whatsapp then target.whatsapp_number end,
    case when target.share_email then target.email end,
    case when target.share_social_instagram then target.social_instagram end,
    case when target.share_social_x then target.social_x end,
    case when target.share_social_tiktok then target.social_tiktok end
  on conflict (buyer_id, seller_id) do nothing;

  if exists (
    select 1 from public.conversations c
    where c.user_a_id = pair_a
      and c.user_b_id = pair_b
      and c.match_tier = 'qrashe'
      and c.status = 'active'
  ) then
    return;
  end if;

  update public.matches m
  set status = 'matched',
      is_visible = true,
      last_interaction_at = now()
  where (m.user_a_id = pair_a and m.user_b_id = pair_b)
     or (m.user_a_id = pair_b and m.user_b_id = pair_a);

  get diagnostics affected_rows = row_count;

  if affected_rows = 0 then
    insert into public.matches (
      user_a_id, user_b_id, status, is_visible, compatibility_score
    )
    values (pair_a, pair_b, 'matched', true, 0);
  end if;

  insert into public.conversations (
    user_a_id, user_b_id, match_tier, status, locked_at
  )
  values (pair_a, pair_b, 'qrashe', 'active', null)
  on conflict (user_a_id, user_b_id) do update
    set status = 'active',
        locked_at = null,
        match_tier = 'qrashe';

  insert into public.messages (sender_id, recipient_id, content, is_bot)
  values (
    buyer.id, target.id,
    '⚡ ' || buyer.full_name || ' sent you a Force Connect. You are now matched.',
    true
  );

  insert into public.notifications (user_id, message)
  values (
    target.id,
    '⚡ Force Connect: ' || buyer.full_name || ' connected with you.'
  );
end;
$function$;

-- Post-conditions: abort (rolling everything back) if anything drifted.
do $check$
declare p record;
begin
  select pr.* into p
  from pg_proc pr join pg_namespace n on n.oid = pr.pronamespace
  where n.nspname = 'public' and pr.proname = 'complete_force_connect';

  if p.oid is null then raise exception 'FC-1 failed: function missing'; end if;
  if not p.prosecdef then raise exception 'FC-2 failed: not SECURITY DEFINER'; end if;
  if p.proconfig is distinct from array['search_path=public'] then
    raise exception 'FC-3 failed: search_path changed: %', p.proconfig;
  end if;
  if position('connect_unlocks' in p.prosrc) = 0 or position('''qrashe''' in p.prosrc) = 0 then
    raise exception 'FC-4 failed: snapshot insert not present';
  end if;
  if has_function_privilege('anon', p.oid, 'EXECUTE')
     or has_function_privilege('authenticated', p.oid, 'EXECUTE') then
    raise exception 'FC-5 failed: a client role can execute the function';
  end if;
  if not has_function_privilege('service_role', p.oid, 'EXECUTE') then
    raise exception 'FC-6 failed: service_role lost execute';
  end if;
  if pg_get_userbyid(p.proowner) <> 'postgres' then
    raise exception 'FC-7 failed: owner changed';
  end if;
end
$check$;

commit;
