// Generator for the production change records of the WP2 migrations.
//
//   node scripts/_gen-wp2-production-sql.mjs
//
// The production files must contain the SAME statements as the migrations (they
// are hand-applied through the SQL editor, which has no include mechanism), so
// they are generated from the migration body rather than retyped. This keeps
// them from drifting; scripts/verify-wp2-payment-schema.mjs then asserts the
// bodies still agree.
import { readFileSync, writeFileSync } from 'node:fs'

const ROOT = new URL('../', import.meta.url)
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8')
const write = (p, s) => writeFileSync(new URL(p, ROOT), s, 'utf8')

/**
 * Everything from `marker` to the end of the migration, including the dashed
 * rule that introduces it. The marker is explicit per file so a section cannot
 * be silently dropped from the production copy.
 */
function bodyOf(migration, marker) {
  const src = read(migration)
  const at = src.indexOf(marker)
  if (at < 0) throw new Error(`cannot find "${marker}" in ${migration}`)
  const rule = src.lastIndexOf('-- ----', at)
  return src.slice(rule < 0 ? at : rule).trimEnd()
}

const STATE_HEADER = `-- ============================================================
-- PRODUCTION CHANGE RECORD - WP2 PAYMENT RELIABILITY: STATE,
-- PURCHASE INVARIANT AND REVIEW RECORD
--
-- Target: project \`minglemate\`, ref mhdjnhiqahsllbczbzpk.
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

`

const STATE_CHECK = `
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
`

const RPC_HEADER = `-- ============================================================
-- PRODUCTION CHANGE RECORD - WP2 BUYER-ONLY PAYMENT STATUS
--
-- Target: project \`minglemate\`, ref mhdjnhiqahsllbczbzpk.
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

`

const RPC_CHECK = `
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
`

write(
  'supabase/sql/production/20261206120000_production_payment_reliability_state.sql',
  STATE_HEADER +
    bodyOf('supabase/migrations/20261206120000_payment_reliability_state.sql', '-- 1. Status vocabulary') +
    '\n' + STATE_CHECK
)
write(
  'supabase/sql/production/20261206130000_production_payment_status_rpc.sql',
  RPC_HEADER +
    bodyOf('supabase/migrations/20261206130000_payment_status_rpc.sql', 'create or replace function public.my_payment_status') +
    '\n' + RPC_CHECK
)

console.log('wrote the two production change records')
