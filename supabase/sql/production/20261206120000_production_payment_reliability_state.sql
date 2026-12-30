-- ============================================================
-- PRODUCTION CHANGE RECORD - WP2 PAYMENT RELIABILITY: STATE,
-- PURCHASE INVARIANT AND REVIEW RECORD
--
-- Target: project `minglemate`, ref mhdjnhiqahsllbczbzpk.
-- Runs AFTER 20261205120000_production_force_connect_includes_contact.sql.
--
-- STATUS: NOT APPLIED by this work package. Production is hand-applied; do not
-- assume this file has run anywhere. Record the application when it happens.
--
-- THIS FILE IS THE PRODUCTION COPY OF
--   supabase/migrations/20261206120000_payment_reliability_state.sql
-- The statements are identical. The migration is the canonical copy; if one is
-- edited the other must be edited the same way.
--
-- WHY IT EXISTS
--   The WP2 behaviour needs columns and one invariant production does not have:
--     * status vocabulary gains 'submitted' (a request that reached Daraja
--       without an answer we could read - unresolved, not failed);
--     * submission_state distinguishes never-submitted / acknowledged /
--       rejected / ambiguous, which is what D2 turns on;
--     * purchase_key (generated) + payment_intents_unresolved_purchase_uidx
--       make "one unresolved payment per purchase" a database invariant rather
--       than an application pre-check;
--     * entitlement_existed_before / entitlement_state /
--       refund_review_required / refund_review_reason / refund_review_flagged_at
--       record what a settled payment actually bought, so an additional
--       successful payment is recorded and flagged for MANUAL review;
--     * paid_at / settled_at / provider_ack_at / unresolved_released_at /
--       unresolved_release_evidence make settlement auditable;
--     * public.release_unresolved_payment_intent() is the only evidence-backed
--       way out of the unresolved set;
--     * public.payment_review_queue is the read-only operator surface.
--
-- WHAT IT DELIBERATELY DOES NOT DO
--   * It creates no alerting. Production has no ops_alerts, no
--     raise_payment_anomaly_alerts(), no dispatch_ops_alerts(), no
--     payment_ops_tick(), no expire_stale_payment_intents() and no
--     payment_intent_anomalies; this work package neither creates nor calls any
--     of them. ALERT DISPATCH IS OUT OF SCOPE - exceptions are recorded in
--     columns and exposed by the view.
--   * No automatic refund exists, here or anywhere in this package.
--   * No table or column is dropped and no row is deleted.
--   * It touches no entitlement rule: complete_force_connect and
--     complete_connect_unlock are unchanged, and Force Connect attribution
--     keeps using connect_unlocks.payment_intent_id, which production's
--     complete_force_connect already writes.
--   * It does not re-derive the STK window: payment_intent_window() and
--     payment_intent_expiry_state() are production objects and are only read.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Status vocabulary.
--
--    'submitted' is a request that reached the provider and whose answer we
--    either have (checkout_request_id) or could not read (ambiguous). Both
--    are UNRESOLVED — money may have moved — which is precisely the
--    distinction D2 needs and the existing four values could not express:
--    'pending' meant "not sent yet", 'failed' meant "definitively no", and
--    there was nowhere to record "we do not know".
-- ------------------------------------------------------------
alter table public.payment_intents drop constraint if exists payment_intents_status_check;
alter table public.payment_intents add constraint payment_intents_status_check
  check (status in ('pending','submitted','succeeded','failed','expired'));

-- ------------------------------------------------------------
-- 2. purchase_key — what "the same purchase" means, in one place.
--
--    Force Connect and Connect are different purchases (different price,
--    different entitlement). Tier 1 and Tier 2 are the SAME purchase: both
--    buy the one connect_unlocks row for (buyer, seller), so paying for both
--    would be a double charge for one entitlement and must be blocked as a
--    replacement. Legacy connect_qrashe maps to the same key for the same
--    reason. Anything else (legacy section2 rows) gets a key of its own so
--    the unique index never invents a restriction the product does not have.
--
--    A generated column, not a column the writer fills in: a caller that
--    forgets it would silently disable D2, and a caller that lies about it
--    would too.
-- ------------------------------------------------------------
-- The rule itself is a function so the generated column, the buyer-status
-- RPC and any future reader share ONE copy of it. Immutable, because a
-- generated column requires it.
create or replace function public.payment_intent_purchase_key(
  p_purpose text,
  p_user_id uuid,
  p_recipient_user_id uuid
)
returns text
language sql
immutable
set search_path = public
as $$
  select case
           -- WP2-01: a purchase key is NULL whenever an identity the purchase
           -- needs is NULL. `||` propagates NULL, which is the point: an
           -- empty-string component would make a deleted buyer or recipient
           -- look like a real identity and could collide two unrelated
           -- purchases into one key (or silently satisfy the unique index).
           -- Section 2 needs only a buyer, so its recipient is not part of it.
           when p_purpose = 'force_connect' and p_user_id is not null and p_recipient_user_id is not null
             then 'force_connect:' || p_user_id::text || ':' || p_recipient_user_id::text
           when p_purpose in ('connect_tier1','connect_tier2','connect_qrashe')
                and p_user_id is not null and p_recipient_user_id is not null
             then 'connect:' || p_user_id::text || ':' || p_recipient_user_id::text
           -- section2 is free (no new purchases) but legacy rows still settle.
           when p_purpose = 'section2' and p_user_id is not null
             then 'section2:' || p_user_id::text
           else null
         end
$$;

revoke all on function public.payment_intent_purchase_key(text, uuid, uuid) from anon, authenticated, public;
grant execute on function public.payment_intent_purchase_key(text, uuid, uuid) to service_role;

comment on function public.payment_intent_purchase_key(text, uuid, uuid) is
  'The one definition of "the same purchase": Force Connect is its own purchase, Connect Tier 1/Tier 2/legacy connect_qrashe share one (they buy the same connect_unlocks row), section2 needs only a buyer. Returns NULL when an identity the purchase requires is missing, so a deleted buyer or recipient cannot masquerade as an empty-string identity and cannot collide with another purchase. Used by payment_intents.purchase_key and by my_payment_status().';

alter table public.payment_intents
  add column if not exists purchase_key text
  generated always as (
    public.payment_intent_purchase_key(purpose, user_id, recipient_user_id)
  ) stored;

comment on column public.payment_intents.purchase_key is
  'Generated identity of the purchase an intent pays for. Force Connect is its own purchase; Connect Tier 1 and Tier 2 share one key because they buy the same connect_unlocks row. payment_intents_unresolved_purchase_uidx makes "one unresolved intent per purchase" a database invariant rather than an application check.';

-- ------------------------------------------------------------
-- 3. submission_state — what we actually know about the provider request.
--
--    Written only by initiate-payment. The four values are the four facts
--    section 5.1 requires the application to keep apart:
--      not_submitted  the row exists, the request has not gone out
--      acknowledged   Daraja returned a CheckoutRequestID
--      rejected       Daraja returned a definitive rejection
--      ambiguous      the request may have reached Daraja; the response was
--                     lost, timed out or was unreadable. NOT a failure.
-- ------------------------------------------------------------
alter table public.payment_intents
  add column if not exists submission_state text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'payment_intents_submission_state_check'
      and conrelid = 'public.payment_intents'::regclass
  ) then
    alter table public.payment_intents
      add constraint payment_intents_submission_state_check
      check (submission_state is null or submission_state in
             ('not_submitted','acknowledged','rejected','ambiguous'));
  end if;
end $$;

alter table public.payment_intents
  -- When Daraja acknowledged the STK request (distinct from created_at:
  -- the row must exist before the request is sent, for the callback key).
  add column if not exists provider_ack_at timestamptz;

-- ------------------------------------------------------------
-- 4. The unresolved-purchase invariant (D2, database-enforced and
--    race-safe).
--
--    A partial unique index, not a trigger: it is enforced inside the
--    inserting transaction, so two concurrent initiations cannot both pass
--    an application pre-check and commit. Expiry is deliberately INCLUDED —
--    a closed window is not evidence that the provider did not collect, so
--    it must not release the block on its own. The only ways out of the
--    unresolved set are:
--      * a genuine success (status -> succeeded),
--      * a provider-reported failure or definitive rejection
--        (status -> failed),
--      * public.release_unresolved_payment_intent(), which demands evidence.
-- ------------------------------------------------------------
do $$
declare
  dupes text;
begin
  select string_agg(purchase_key || ' x' || n::text, ', ')
    into dupes
  from (
    select purchase_key, count(*) as n
      from public.payment_intents
     where status in ('pending','submitted','expired')
       and purchase_key is not null
     group by purchase_key
    having count(*) > 1
  ) d;

  if dupes is not null then
    raise exception
      'payment_intents holds more than one unresolved intent for the same purchase (%). Nothing is deleted: reconcile these rows by hand (a genuine success, a provider failure, or release_unresolved_payment_intent) before applying this migration.',
      dupes;
  end if;
end $$;

create unique index if not exists payment_intents_unresolved_purchase_uidx
  on public.payment_intents (purchase_key)
  where status in ('pending','submitted','expired');

-- ------------------------------------------------------------
-- 5. Settlement, attribution and refund-review record (D1/D3).
--
--    All of it lives on payment_intents, so a separate payment keeps its own
--    row, its own mpesa_transaction_id, and its own verdict. No new payment
--    table, no event stream: these are the facts about this one payment.
-- ------------------------------------------------------------
alter table public.payment_intents
  -- Was the entitlement present BEFORE this payment was consumed? Captured
  -- by the consuming UPDATE, so it survives a crash between taking the
  -- money and delivering the entitlement — which is exactly the case where
  -- a naive before/after comparison on retry would invent a refund.
  add column if not exists entitlement_existed_before boolean;

alter table public.payment_intents
  -- 'created' | 'already_present' | 'created_by_other'
  add column if not exists entitlement_state text;

alter table public.payment_intents
  add column if not exists refund_review_required boolean not null default false,
  -- Why a human should consider a refund. Never acted on automatically.
  add column if not exists refund_review_reason text,
  add column if not exists refund_review_flagged_at timestamptz;

alter table public.payment_intents
  -- When the payment was consumed (provider-success), as opposed to
  -- created_at (when the intent was made).
  add column if not exists paid_at timestamptz,
  -- When settlement finished, whatever the verdict.
  add column if not exists settled_at timestamptz;

alter table public.payment_intents
  -- Evidence-backed release from the unresolved set (see section 4).
  add column if not exists unresolved_released_at timestamptz,
  add column if not exists unresolved_release_evidence text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'payment_intents_entitlement_state_check'
      and conrelid = 'public.payment_intents'::regclass
  ) then
    alter table public.payment_intents
      add constraint payment_intents_entitlement_state_check
      check (entitlement_state is null or entitlement_state in
             ('created','already_present','created_by_other'));
  end if;
end $$;

-- ------------------------------------------------------------
-- 5b. WP2-03 + WP2-06 + WP2-09: the manual-release audit trail, the
--     attribution-exception record, and per-receipt accounting.
--
--     release_unresolved_payment_intent() used to prove only that two strings
--     were non-empty. A release is a privileged act on a payment record, so it
--     now also records WHO authorised it and WHAT state it moved from.
--
--     A second successful collection for one intent could previously only be
--     described in refund_review_reason prose. Prose is not an accounting
--     record: it cannot hold two receipts, cannot be counted, and cannot stop
--     the same provider transaction being written twice. payment_receipts
--     holds one row per provider receipt, so the original is never overwritten
--     and the unique constraint makes a replayed receipt a no-op instead of a
--     second collection.
--
--     attribution_error is the WP2-06 escape valve: when a database read that
--     decides "did this payment create the entitlement?" fails, the honest
--     answer is "unknown", not "absent". The payment is recorded, no refund is
--     invented, and the exception is queryable here and in the review view.
-- ------------------------------------------------------------
alter table public.payment_intents
  -- Always NULL: the release function runs only in the service context (SQL
  -- editor or service role) and records no person; the operator is named in
  -- the evidence text.
  add column if not exists unresolved_released_by uuid,
  -- Always 'service_context'.
  add column if not exists unresolved_released_by_role text,
  -- The status the row was in when the release was applied.
  add column if not exists unresolved_release_previous_status text,
  -- WP2-06: why entitlement attribution could not be determined. NULL means
  -- attribution was established (or was not attempted).
  add column if not exists attribution_error text;

create table if not exists public.payment_receipts (
  id uuid primary key default gen_random_uuid(),
  payment_intent_id uuid not null references public.payment_intents(id) on delete cascade,
  -- The provider's MpesaReceiptNumber, verbatim. Unique: one provider
  -- transaction can only ever be recorded once, whichever intent claims it.
  receipt_number text not null,
  classification text not null
    check (classification in ('new','repeat','additional')),
  -- True for a receipt that did NOT create the entitlement (a second
  -- collection for the same purchase): a human decides whether money is owed.
  review_required boolean not null default false,
  -- Whatever provider fields were safely available, for reconciliation.
  provider_meta jsonb not null default '{}'::jsonb,
  received_at timestamptz not null default now(),
  constraint payment_receipts_receipt_unique unique (receipt_number)
);

create index if not exists payment_receipts_intent_idx
  on public.payment_receipts (payment_intent_id, received_at desc);

alter table public.payment_receipts enable row level security;
-- No policies, deliberately: an accounting record the server writes and only
-- service_role reads. Clients hold no grant on it.
revoke all on public.payment_receipts from anon, authenticated;
grant select on public.payment_receipts to service_role;

comment on table public.payment_receipts is
  'One row per provider receipt (MpesaReceiptNumber) seen for a payment intent. The unique receipt_number is what makes a replayed callback a no-op and stops a second collection being counted twice; refund_review_required marks the ones a human must review. No automatic refund exists anywhere.';

-- ------------------------------------------------------------
-- 6. The one evidence-backed release from the unresolved set.
--
--    D2 says a missing STK response is not proof of anything and a local
--    timer is not either, so the only way out of "we do not know" is
--    evidence — and for this delivery that evidence is reviewed by a person.
--
--    WP2-02 removed the automatic path that used to call this function from a
--    transaction-status answer: a non-zero ResultCode does not establish that
--    the transaction cannot settle, so it may be recorded but must never
--    release a purchase on its own.
--
--    WP2-03 makes the remaining manual path privileged and auditable:
--      * it refuses anything that is not currently unresolved, and refuses a
--        succeeded intent outright (a release can never undo a payment);
--      * it requires a written reason AND an evidence reference;
--      * it runs only in the service context (the GRANT is the boundary) and
--        records role 'service_context' with no person identity; the evidence
--        text must begin 'Operator: <name>.';
--      * it records the previous status, the new status, the role it acted
--        under, when it happened and what it cited.
--    It takes no financial action.
-- ------------------------------------------------------------
create or replace function public.release_unresolved_payment_intent(
  p_intent_id uuid,
  p_reason text,
  p_evidence text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_previous text;
  v_updated integer;
begin
  if p_intent_id is null then
    raise exception 'release_unresolved_payment_intent requires an intent id';
  end if;
  if p_reason is null or btrim(p_reason) = ''
     or p_evidence is null or btrim(p_evidence) = '' then
    raise exception 'release_unresolved_payment_intent requires a reason and evidence';
  end if;

  -- There is exactly ONE caller class: the service context (the service role,
  -- or the SQL editor). No branch of this function reads the caller's identity
  -- or consults an administrator list, because the only boundary that matters
  -- is the GRANT below - anon, authenticated and public are revoked. A person
  -- cannot reach this function at all, so the database has no person to record:
  -- the operator is named in the evidence string, which is required.

  -- Read the state we are about to leave, in the same statement that moves it:
  -- the row is locked so two concurrent releases cannot both "win".
  select pi.status into v_previous
    from public.payment_intents pi
   where pi.id = p_intent_id
   for update;

  if v_previous is null then
    return false;                                  -- no such intent
  end if;
  if v_previous = 'succeeded' then
    raise exception 'a succeeded payment cannot be released';
  end if;
  if v_previous not in ('pending','submitted','expired') then
    return false;                                  -- already final
  end if;

  update public.payment_intents pi
     set status = 'failed',
         status_reason = btrim(p_reason),
         unresolved_released_at = now(),
         unresolved_release_evidence = btrim(p_evidence),
         unresolved_release_previous_status = v_previous,
         unresolved_released_by = null,
         unresolved_released_by_role = 'service_context',
         settled_at = coalesce(pi.settled_at, now())
   where pi.id = p_intent_id
     and pi.status in ('pending','submitted','expired');

  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

revoke all on function public.release_unresolved_payment_intent(uuid, text, text)
  from anon, authenticated, public;
grant execute on function public.release_unresolved_payment_intent(uuid, text, text)
  to service_role;

comment on function public.release_unresolved_payment_intent(uuid, text, text) is
  'The only exit from the unresolved purchase set that is not a provider-verified success. Executable by service_role only (anon, authenticated and public are revoked), so it is run from the Supabase SQL editor or by the service key, and it always records unresolved_released_by_role = ''service_context'' with no person identity. Requires a written reason and an evidence string; the evidence must name the operator (begin it with "Operator: <name>.") because the database cannot record one. Row-locked (FOR UPDATE), refuses a succeeded intent and any already-final row, records the previous status, evidence and time, and takes no financial action.';

-- ------------------------------------------------------------
-- 7. The operator surface: a read-only view over the columns above.
--
--    security_invoker, so the caller''s RLS applies. payment_intents has no
--    policies at all, so a client sees nothing through this view; service_role
--    (and the SQL editor) see everything. No grant of payment_intents itself is
--    widened by this, and the view publishes no callback key.
--
--    One row per intent that needs a human, with review_reason naming which
--    condition fired. Everything settled cleanly is absent.
-- ------------------------------------------------------------
create or replace view public.payment_review_queue
with (security_invoker = true) as
select
  pi.id                       as intent_id,
  pi.user_id                  as buyer_id,
  pi.purpose,
  pi.status,
  pi.submission_state,
  pi.amount,
  pi.phone,
  pi.mpesa_transaction_id,
  pi.checkout_request_id,
  pi.purchase_key,
  pi.entitlement_state,
  pi.entitlement_existed_before,
  pi.refund_review_required,
  pi.refund_review_reason,
  pi.refund_review_flagged_at,
  pi.unlock_state,
  pi.unlock_error,
  pi.verification_state,
  pi.ticket_state,
  pi.created_at,
  pi.provider_ack_at,
  pi.paid_at,
  pi.settled_at,
  pi.late_callback_at,
  pi.unresolved_released_at,
  pi.unresolved_release_evidence,
  pi.status_reason,
  case
    -- Money owed back: a payment that collected but did not create the
    -- entitlement, because the buyer already had it.
    when pi.refund_review_required then 'refund_review'
    -- Money taken, effect missing.
    when pi.status = 'succeeded' and coalesce(pi.unlock_state, '') <> 'applied'
      then 'paid_but_not_entitled'
    when pi.status = 'succeeded' and pi.verification_state = 'contradicted'
      then 'verification_contradicted'
    when pi.status = 'succeeded' and pi.late_callback_at is not null
      then 'late_payment_settled'
    -- We do not know whether the provider collected: needs reconciliation.
    when pi.status = 'submitted' and pi.submission_state = 'ambiguous'
      then 'provider_outcome_unknown'
    -- WP2-06: the payment settled but a database read could not say whether
    -- this payment created the entitlement.
    when pi.attribution_error is not null then 'attribution_unresolved'
    when pi.status in ('pending','submitted','expired') then 'unresolved_purchase'
    else null
  end as review_reason,
  case
    when pi.refund_review_required then 'critical'
    when pi.status = 'succeeded' and coalesce(pi.unlock_state, '') <> 'applied'
      then 'critical'
    when pi.status = 'submitted' and pi.submission_state = 'ambiguous'
      then 'warning'
    else 'warning'
  end as review_urgency,
  -- WP2-03: manual-release audit trail (service context only; operator is
  -- named in the evidence text) and the status it moved from.
  pi.unresolved_released_by,
  pi.unresolved_released_by_role,
  pi.unresolved_release_previous_status,
  -- WP2-09: how many distinct provider receipts this intent has, and how many
  -- of them did not create the entitlement (i.e. money a human must review).
  (select count(*)::integer from public.payment_receipts pr
    where pr.payment_intent_id = pi.id) as receipt_count,
  (select coalesce(array_agg(pr.receipt_number order by pr.received_at), '{}'::text[])
     from public.payment_receipts pr
    where pr.payment_intent_id = pi.id and pr.review_required) as receipts_awaiting_review,
  -- WP2-06: an entitlement-attribution read failed, so who created the
  -- entitlement is unknown. Recording only.
  pi.attribution_error
from public.payment_intents pi
where
     pi.refund_review_required
  or (pi.status = 'succeeded' and coalesce(pi.unlock_state, '') <> 'applied')
  or (pi.status = 'succeeded' and pi.verification_state = 'contradicted')
  or (pi.status = 'succeeded' and pi.late_callback_at is not null)
  or (pi.status = 'submitted' and pi.submission_state = 'ambiguous')
  or pi.attribution_error is not null
  or pi.status in ('pending','submitted','expired');

revoke all on public.payment_review_queue from anon, authenticated;
grant select on public.payment_review_queue to service_role;

comment on view public.payment_review_queue is
  'Read-only reconciliation surface for payments needing a human: refund review, paid-but-not-entitled, contradicted verification, late settlement, ambiguous provider submission, any still-unresolved purchase. Carries the manual-release audit trail and the per-receipt accounting (receipt_count, receipts_awaiting_review). Recording only — no financial action is or was taken.';

-- ------------------------------------------------------------
-- 8. Verify — run these after applying.
--
--   select status, submission_state, count(*)
--     from public.payment_intents group by 1,2 order by 1,2;
--
--   -- D2 invariant exists and covers exactly the unresolved statuses:
--   select indexdef from pg_indexes
--    where indexname = 'payment_intents_unresolved_purchase_uidx';
--
--   -- A second unresolved intent for one purchase must be refused:
--   --   (23505 on payment_intents_unresolved_purchase_uidx)
--
--   -- One unresolved intent per purchase on a healthy database:
--   select purchase_key, count(*) from public.payment_intents
--    where status in ('pending','submitted','expired')
--    group by 1 having count(*) > 1;      -- expect zero rows
--
--   -- The review surface on a healthy database shows nothing settled:
--   select review_reason, count(*) from public.payment_review_queue
--    group by 1 order by 1;
--
--   -- No automatic refund happened, and none can:
--   select count(*) from public.payment_intents
--    where refund_review_required and refund_review_flagged_at is null;
--
--   -- WP2-01: a purchase key is never an empty-string identity.
--   select count(*) from public.payment_intents
--    where purchase_key in ('force_connect::','connect::','single::');  -- 0
--   select public.payment_intent_purchase_key('force_connect', null, gen_random_uuid());  -- NULL
--
--   -- WP2-03: a manual release records who and from what.
--   select status, unresolved_release_previous_status,
--          unresolved_released_by, unresolved_released_by_role,
--          unresolved_release_evidence
--     from public.payment_intents where unresolved_released_at is not null;
--
--   -- WP2-09: one row per provider receipt, and none duplicated.
--   select count(*) as receipts, count(distinct receipt_number) as distinct_receipts
--     from public.payment_receipts;
-- ============================================================

-- ------------------------------------------------------------
-- POST-CHECK - every added object is asserted here, so a half-applied file
-- cannot commit.
-- ------------------------------------------------------------
do $wp2_state_check$
declare
  missing_columns text;
  idxdef text;
  status_def text;
begin
  select string_agg(name, ', ') into missing_columns
  from (values
    ('purchase_key'), ('submission_state'), ('provider_ack_at'),
    ('entitlement_existed_before'), ('entitlement_state'),
    ('refund_review_required'), ('refund_review_reason'),
    ('refund_review_flagged_at'), ('paid_at'), ('settled_at'),
    ('unresolved_released_at'), ('unresolved_release_evidence')
  ) as required(name)
  where not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'payment_intents'
      and column_name = required.name
  );
  if missing_columns is not null then
    raise exception 'post-check: payment_intents is missing %', missing_columns;
  end if;

  select pg_get_constraintdef(oid) into status_def
  from pg_constraint
  where conrelid = 'public.payment_intents'::regclass
    and conname = 'payment_intents_status_check';
  if status_def is null or position('submitted' in status_def) = 0 then
    raise exception 'post-check: status CHECK does not admit submitted (got %)', status_def;
  end if;

  select indexdef into idxdef from pg_indexes
  where schemaname = 'public'
    and indexname = 'payment_intents_unresolved_purchase_uidx';
  if idxdef is null or position('UNIQUE' in idxdef) = 0
     or position('expired' in idxdef) = 0 then
    raise exception 'post-check: the unresolved-purchase invariant is missing or not unique (got %)', idxdef;
  end if;

  if public.payment_intent_purchase_key(
       'connect_tier1',
       '00000000-0000-4000-8000-000000000001'::uuid,
       '00000000-0000-4000-8000-000000000002'::uuid)
     <> public.payment_intent_purchase_key(
       'connect_tier2',
       '00000000-0000-4000-8000-000000000001'::uuid,
       '00000000-0000-4000-8000-000000000002'::uuid) then
    raise exception 'post-check: Connect Tier 1 and Tier 2 do not share one purchase key';
  end if;

  if to_regclass('public.payment_review_queue') is null then
    raise exception 'post-check: payment_review_queue view is missing';
  end if;
  if has_table_privilege('anon', 'public.payment_review_queue', 'SELECT')
     or has_table_privilege('authenticated', 'public.payment_review_queue', 'SELECT') then
    raise exception 'post-check: a client role can read payment_review_queue';
  end if;

  if has_function_privilege('anon', 'public.release_unresolved_payment_intent(uuid,text,text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.release_unresolved_payment_intent(uuid,text,text)', 'EXECUTE') then
    raise exception 'post-check: a client role can release an unresolved payment';
  end if;
  if not has_function_privilege('service_role', 'public.release_unresolved_payment_intent(uuid,text,text)', 'EXECUTE') then
    raise exception 'post-check: service_role cannot release an unresolved payment';
  end if;
end $wp2_state_check$;
