-- ============================================================
-- PRODUCTION CHANGE RECORD - WP2 BUYER-ONLY PAYMENT STATUS
--
-- Target: project `minglemate`, ref mhdjnhiqahsllbczbzpk.
-- Runs AFTER 20261206120000_production_payment_reliability_state.sql
-- (it reads payment_intents.purchase_key and the review columns).
--
-- STATUS: NOT APPLIED by this work package. Production is hand-applied.
--
-- THIS FILE IS THE PRODUCTION COPY OF
--   supabase/migrations/20261206130000_payment_status_rpc.sql
-- The statements are identical; the migration is the canonical copy.
--
-- WHAT IT ADDS
--   public.my_payment_status(p_purpose, p_recipient_user_id) - the smallest
--   interface that lets the Payment screen ask the server what happened to the
--   CALLER'S OWN payment for one purchase. Identity is auth.uid(), so the
--   purchase argument cannot be used to read anyone else's row. It publishes no
--   callback key, no phone, no provider credential and no recipient identity,
--   and it does not widen access to payment_intents, which keeps its zero
--   policies.
-- ============================================================

create or replace function public.my_payment_status(
  p_purpose text,
  p_recipient_user_id uuid default null
)
returns table (
  intent_id uuid,
  purpose text,
  status text,
  payment_state text,
  amount numeric,
  entitlement_state text,
  entitlement_present boolean,
  refund_review_required boolean,
  late_payment boolean,
  initiated_at timestamptz,
  settled_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_me uuid := auth.uid();
  v_key text;
begin
  -- Identity is the JWT, never an argument. No session, no answer.
  if v_me is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  -- The purchase this question is about, using the shared definition.
  v_key := public.payment_intent_purchase_key(p_purpose, v_me, p_recipient_user_id);

  return query
  with latest as (
    select pi.*
      from public.payment_intents pi
     where pi.user_id = v_me
       and pi.purchase_key = v_key
     order by pi.created_at desc
     limit 1
  )
  select
    l.id,
    l.purpose,
    l.status,
    -- What the buyer should be told. 'unresolved' is a real answer and is
    -- never rendered as a failure: the provider may still have collected.
    case
      when l.status = 'succeeded' then 'succeeded'
      when l.status = 'failed' then 'failed'
      when l.status = 'expired' then 'unresolved'
      when l.status = 'submitted' and l.submission_state = 'ambiguous' then 'unresolved'
      when l.status in ('pending','submitted')
           and public.payment_intent_expiry_state(l.id) = 'expired' then 'unresolved'
      when l.status in ('pending','submitted') then 'awaiting_confirmation'
      else 'unresolved'
    end,
    l.amount,
    l.entitlement_state,
    -- Is the thing this money buys actually present for the buyer now?
    case
      when l.purpose = 'section2' then
        coalesce((select u.section2_unlocked from public.users u where u.id = v_me), false)
      when l.purpose = 'force_connect' then
        -- ONE definition of the Force Connect entitlement, mirroring
        -- payment-callback/index.ts entitlementPresent(): the pair row AND the
        -- Qrashe conversation that Force Connect creates for that pair. A
        -- connect_unlocks row is a side effect of this product, not the
        -- entitlement, so it no longer answers this question; a Connect
        -- purchase creates a *locked* tier1/tier2 conversation for the same
        -- pair, which is why match_tier is part of the test.
        -- Pair columns are the ones complete_force_connect writes
        -- (user_a_id, user_b_id, match_tier, status).
        exists (
          select 1 from public.matches m
           where (m.user_a_id = v_me and m.user_b_id = l.recipient_user_id)
              or (m.user_a_id = l.recipient_user_id and m.user_b_id = v_me)
        )
        and exists (
          select 1 from public.conversations c
           where ((c.user_a_id = v_me and c.user_b_id = l.recipient_user_id)
               or (c.user_a_id = l.recipient_user_id and c.user_b_id = v_me))
             and c.match_tier = 'qrashe'
        )
      else
        exists (
          select 1 from public.connect_unlocks cu
           -- Only tier1/tier2 rows are the Connect entitlement (matches payment-callback entitlementPresent()); a qrashe row belongs to Force Connect.
           where cu.buyer_id = v_me and cu.seller_id = l.recipient_user_id
             and cu.tier in ('tier1','tier2')
        )
    end,
    l.refund_review_required,
    -- A genuine payment honoured after the local window closed.
    (l.status = 'succeeded' and l.late_callback_at is not null),
    l.created_at,
    l.settled_at
  from latest l;
end;
$$;

revoke all on function public.my_payment_status(text, uuid) from anon, public;
grant execute on function public.my_payment_status(text, uuid) to authenticated, service_role;

comment on function public.my_payment_status(text, uuid) is
  'Buyer-only payment status for one purchase. Identity is auth.uid(); asks for no argument it can be lied to about other than the purchase. Publishes no callback key, no phone and no other buyer''s row. payment_state distinguishes awaiting_confirmation | unresolved | succeeded | failed so the screen never presents a timeout as a payment failure.';

-- ------------------------------------------------------------
-- Verify — run these after applying.
--
--   -- owed to nobody but service_role and signed-in users:
--   select has_function_privilege('anon', 'public.my_payment_status(text,uuid)', 'EXECUTE');   -- false
--   select has_function_privilege('authenticated', 'public.my_payment_status(text,uuid)', 'EXECUTE'); -- true
--
--   -- as a signed-in buyer (SQL editor with request.jwt.claims set), the
--   -- function answers only for their own purchase; another buyer's
--   -- purchase returns zero rows.
-- ============================================================

-- ------------------------------------------------------------
-- POST-CHECK
-- ------------------------------------------------------------
do $wp2_status_check$
begin
  if to_regprocedure('public.my_payment_status(text, uuid)') is null then
    raise exception 'post-check: my_payment_status(text, uuid) is missing';
  end if;

  if has_function_privilege('anon', 'public.my_payment_status(text,uuid)', 'EXECUTE') then
    raise exception 'post-check: anon can execute my_payment_status';
  end if;
  if not has_function_privilege('authenticated', 'public.my_payment_status(text,uuid)', 'EXECUTE') then
    raise exception 'post-check: authenticated cannot execute my_payment_status';
  end if;
  if not has_function_privilege('service_role', 'public.my_payment_status(text,uuid)', 'EXECUTE') then
    raise exception 'post-check: service_role cannot execute my_payment_status';
  end if;

  if (select prosecdef from pg_proc
       where oid = 'public.my_payment_status(text, uuid)'::regprocedure) is not true then
    raise exception 'post-check: my_payment_status is not SECURITY DEFINER';
  end if;

  if (select array_to_string(proconfig, ',') from pg_proc
       where oid = 'public.my_payment_status(text, uuid)'::regprocedure)
     not like '%search_path=public%' then
    raise exception 'post-check: my_payment_status does not pin search_path';
  end if;
end $wp2_status_check$;
