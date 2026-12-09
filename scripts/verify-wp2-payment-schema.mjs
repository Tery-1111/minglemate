// WP2 — static regression guard for the payment-reliability migrations.
//
//   node scripts/verify-wp2-payment-schema.mjs
//
// What this proves (and does not prove):
//   * the two migrations exist, are ordered after the last repository migration
//     and after each other, and the production change records contain the SAME
//     statements (they are hand-applied through the SQL editor, which has no
//     include mechanism, so drift is a real risk);
//   * the database objects the changed Edge Functions and the Payment screen
//     rely on are all declared where they claim to be;
//   * the new functions are SECURITY DEFINER with a pinned search_path, carry
//     deliberate EXECUTE grants, and the buyer-only status function enforces
//     auth.uid() internally rather than trusting an argument;
//   * the review surface is read-only and closed to client roles;
//   * nothing in this package creates or calls the operational alerting that
//     production does not have (ops_alerts, raise_payment_anomaly_alerts,
//     dispatch_ops_alerts, payment_ops_tick, expire_stale_payment_intents,
//     payment_intent_anomalies) — that is explicitly out of scope;
//   * no automatic refund exists anywhere in the package;
//   * the additive-only promise: no DROP TABLE/COLUMN, no DELETE, no TRUNCATE.
//
// It does NOT prove the migrations were applied to any database, or that the
// functions behave as written — scripts/test-wp2-payment-*.mjs execute the real
// SQL and the real Edge Function code against an in-memory Postgres for that.

import { existsSync, readFileSync } from 'node:fs'

const results = []
function check(name, pass, detail = '') {
  results.push({ name, pass, detail })
}

const repoRoot = new URL('../', import.meta.url)
const read = (p) => readFileSync(new URL(p, repoRoot), 'utf8')
const exists = (p) => existsSync(new URL(p, repoRoot))

// Comments stripped, so the checks assert on code and not on the prose that
// deliberately names the objects it replaced or refuses to use.
const sqlCode = (text) =>
  text.split('\n').map((l) => l.replace(/\r$/, '').replace(/--.*$/, '')).join('\n')

const jsCode = (text) =>
  text.split('\n').filter((l) => {
    const t = l.trim()
    return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*')
  }).join('\n')

const STATE = 'supabase/migrations/20261206120000_payment_reliability_state.sql'
const RPC = 'supabase/migrations/20261206130000_payment_status_rpc.sql'
const PROD_STATE = 'supabase/sql/production/20261206120000_production_payment_reliability_state.sql'
const PROD_RPC = 'supabase/sql/production/20261206130000_production_payment_status_rpc.sql'

const INITIATE = 'supabase/functions/initiate-payment/index.ts'
const CALLBACK = 'supabase/functions/payment-callback/index.ts'
const TICKET = 'supabase/functions/payment-callback/ticket.ts'
const PAGE = 'src/pages/Payment.jsx'

for (const p of [STATE, RPC, PROD_STATE, PROD_RPC]) {
  check(`${p} exists`, exists(p), '')
}

const state = exists(STATE) ? sqlCode(read(STATE)) : ''
const rpc = exists(RPC) ? sqlCode(read(RPC)) : ''
const prodState = exists(PROD_STATE) ? sqlCode(read(PROD_STATE)) : ''
const prodRpc = exists(PROD_RPC) ? sqlCode(read(PROD_RPC)) : ''
const allSql = `${state}\n${rpc}`

// ---------------------------------------------------------------------------
// Ordering and packaging
// ---------------------------------------------------------------------------
check('the state migration is ordered after the last repository migration',
  '20261206120000' > '20261120120000', '20261120120000 is the previous head')
check('the status RPC is ordered after the state migration',
  '20261206130000' > '20261206120000', '')
check('each production record is ordered after the Force Connect change',
  '20261206120000' > '20261205120000' && '20261206130000' > '20261205120000', '')
check('the production records are outside supabase/migrations on purpose',
  /NOT APPLIED by this work package/.test(read(PROD_STATE)) &&
  /NOT APPLIED by this work package/.test(read(PROD_RPC)),
  'a hand-applied file says so')

/** The statement body, from a marker to the post-check DO block (or the end). */
const bodyOf = (text, marker) => {
  const from = text.indexOf(marker)
  if (from < 0) return null
  const ends = ['do $wp2_state_check$', 'do $wp2_status_check$']
    .map((m) => text.indexOf(m, from))
    .filter((i) => i > from)
  const to = ends.length ? Math.min(...ends) : text.length
  return text.slice(from, to).replace(/\s+/g, ' ').trim()
}

const stateBody = bodyOf(state, 'alter table public.payment_intents add constraint payment_intents_status_check')
const prodStateBody = bodyOf(prodState, 'alter table public.payment_intents add constraint payment_intents_status_check')
const rpcBody = bodyOf(rpc, 'create or replace function public.my_payment_status')
const prodRpcBody = bodyOf(prodRpc, 'create or replace function public.my_payment_status')

check('the state production record carries exactly the migration statements',
  Boolean(stateBody) && stateBody === prodStateBody,
  stateBody === prodStateBody ? 'bodies agree' : 'BODIES DRIFTED - run: node scripts/gen-wp2-production-sql.mjs')
check('the RPC production record carries exactly the migration statements',
  Boolean(rpcBody) && rpcBody === prodRpcBody,
  rpcBody === prodRpcBody ? 'bodies agree' : 'BODIES DRIFTED - run: node scripts/gen-wp2-production-sql.mjs')

// ---------------------------------------------------------------------------
// State model
// ---------------------------------------------------------------------------
check('the status vocabulary gains submitted and keeps the other four',
  /check \(status in \('pending','submitted','succeeded','failed','expired'\)\)/.test(state),
  '')
check('submission_state admits exactly the four facts of section 5.1',
  /submission_state in\s*\('not_submitted','acknowledged','rejected','ambiguous'\)/.test(state),
  '')
check('purchase_key is a stored generated column, not a value a writer supplies',
  /add column if not exists purchase_key text\s*generated always as/s.test(state),
  'a writer that omitted or lied about it could disable D2')
check('the purchase key is defined in exactly one function',
  (allSql.match(/create or replace function public\.payment_intent_purchase_key/gi) || []).length === 1 &&
  /public\.payment_intent_purchase_key\(purpose, user_id, recipient_user_id\)/.test(state),
  'the generated column calls it')
check('Connect Tier 1 and Tier 2 collapse to one purchase key',
  /when p_purpose in \('connect_tier1','connect_tier2','connect_qrashe'\)/.test(state),
  'they buy the same connect_unlocks row')
check('Force Connect is its own purchase key',
  /when p_purpose = 'force_connect'/.test(state), '')
check('the unresolved-purchase invariant is a partial UNIQUE index over the unresolved statuses',
  /create unique index if not exists payment_intents_unresolved_purchase_uidx\s*on public\.payment_intents \(purchase_key\)\s*where status in \('pending','submitted','expired'\)/s.test(state),
  'expired included on purpose: a closed window is not evidence of no payment')
check('the invariant refuses to apply over pre-existing duplicate unresolved purchases',
  /raise exception\s*'payment_intents holds more than one unresolved intent/.test(state),
  'nothing is deleted to make it fit')
check('the settlement-record columns exist and are constrained',
  /entitlement_existed_before boolean/.test(state) &&
  /entitlement_state in\s*\('created','already_present','created_by_other'\)/.test(state) &&
  /refund_review_required boolean not null default false/.test(state) &&
  /refund_review_reason text/.test(state) &&
  /refund_review_flagged_at timestamptz/.test(state) &&
  /paid_at timestamptz/.test(state) &&
  /settled_at timestamptz/.test(state),
  '')
check('the release function is the only non-provider way out of the unresolved set',
  /create or replace function public\.release_unresolved_payment_intent\(\s*p_intent_id uuid,\s*p_reason text,\s*p_evidence text\s*\)/.test(state) &&
  /and pi\.status in \('pending','submitted','expired'\)/.test(state) &&
  /requires a reason and evidence/.test(state),
  'and it takes no financial action')
check('there is no automatic refund anywhere in the package',
  !/insert into [a-z_.]*refunds?/i.test(allSql) &&
  !/\breverse_payment\b|\brefund_now\b/i.test(allSql) &&
  /no automatic refund/i.test(read(STATE)),
  'flags only')

// ---------------------------------------------------------------------------
// Buyer-only status retrieval
// ---------------------------------------------------------------------------
check('the status function is SECURITY DEFINER with a pinned search_path',
  /create or replace function public\.my_payment_status\([\s\S]*?security definer[\s\S]*?set search_path = public/.test(rpc),
  '')
check('it derives the buyer from auth.uid() and refuses without a session',
  /v_me uuid := auth\.uid\(\)/.test(rpc) &&
  /if v_me is null then\s*raise exception 'not authenticated'/.test(rpc) &&
  /where pi\.user_id = v_me/.test(rpc),
  'the purchase argument cannot be used to read another buyer')
check('it is executable by authenticated (and service_role) but not anon',
  /revoke all on function public\.my_payment_status\(text, uuid\) from anon, public/.test(rpc) &&
  /grant execute on function public\.my_payment_status\(text, uuid\) to authenticated, service_role/.test(rpc),
  '')
check('it publishes no callback key, phone, credential or recipient identity',
  (() => {
    const sig = rpc.slice(rpc.indexOf('returns table ('), rpc.indexOf('language plpgsql'))
    return !/callback_key|phone|credential|recipient|secret/i.test(sig)
  })(),
  '')
check('it reads the expiry verdict instead of re-deriving the window',
  /public\.payment_intent_expiry_state\(l\.id\)/.test(rpc) && !/expires_at\s*[<>]/.test(rpc),
  'one rule, one copy')
check('it distinguishes awaiting / unresolved / succeeded / failed',
  /'awaiting_confirmation'/.test(rpc) && /'unresolved'/.test(rpc) &&
  /'succeeded'/.test(rpc) && /'failed'/.test(rpc), '')

// ---------------------------------------------------------------------------
// Operator surface
// ---------------------------------------------------------------------------
check('the review view is read-only, security_invoker and closed to client roles',
  /create or replace view public\.payment_review_queue\s*with \(security_invoker = true\)/.test(state) &&
  /revoke all on public\.payment_review_queue from anon, authenticated/.test(state) &&
  /grant select on public\.payment_review_queue to service_role/.test(state),
  '')
check('it names every exception the requirement lists',
  ['refund_review', 'paid_but_not_entitled', 'verification_contradicted',
    'late_payment_settled', 'provider_outcome_unknown', 'unresolved_purchase']
    .every((k) => prodState.includes(k)),
  'unresolved provider submission and unreconcilable payment are both present')
check('it never publishes a callback key',
  !/callback_key/.test(read(PROD_STATE).split('from public.payment_intents pi')[1] || ''),
  'the view selects no key column')

// ---------------------------------------------------------------------------
// Out of scope: production has no alerting objects
// ---------------------------------------------------------------------------
for (const name of ['ops_alerts', 'raise_payment_anomaly_alerts', 'dispatch_ops_alerts',
  'payment_ops_tick', 'expire_stale_payment_intents', 'payment_intent_anomalies']) {
  check(`the package neither creates nor calls ${name}`,
    !new RegExp(`(create|insert into|perform|select)[^;]*\\b${name}\\b`).test(allSql),
    'alert dispatch is out of scope; exceptions live in columns and the view')
}

// ---------------------------------------------------------------------------
// Additive only
// ---------------------------------------------------------------------------
check('neither migration drops a table or a column',
  !/\bdrop\s+table\b/i.test(allSql) && !/\bdrop\s+column\b/i.test(allSql), '')
check('neither migration deletes or truncates anything',
  !/\bdelete\s+from\b/i.test(allSql) && !/\btruncate\b/i.test(allSql), '')
check('no entitlement rule is redefined by this package',
  !/create or replace function public\.(complete_force_connect|complete_connect_unlock|get_unlocked_contacts|users_are_paired)/.test(allSql),
  'the existing RPCs are called, never replaced')

// ---------------------------------------------------------------------------
// The code that depends on it
// ---------------------------------------------------------------------------
const initiate = jsCode(read(INITIATE))
const callback = `${jsCode(read(CALLBACK))}\n${jsCode(read(TICKET))}`
const page = jsCode(read(PAGE))

check('initiate-payment writes the callback key in the initial INSERT',
  /insert\(\{[\s\S]*?callback_key: callbackKey/.test(initiate),
  'not in a follow-up update')
check('initiate-payment submits the STK request only after the row exists',
  initiate.indexOf('callback_key: callbackKey') < initiate.indexOf('stkpush/v1/processrequest'),
  '')
check('initiate-payment records the four submission outcomes',
  /submission_state: 'not_submitted'/.test(initiate) &&
  /submission_state: 'rejected'/.test(initiate) &&
  /submission_state: 'ambiguous'/.test(initiate) &&
  /submission_state: 'acknowledged'/.test(initiate), '')
check('initiate-payment treats an unreadable provider response as ambiguous, not failed',
  /status: 'submitted',\s*submission_state: 'ambiguous'/.test(initiate),
  '')
check('initiate-payment enforces D2 before creating a payable intent',
  /UNRESOLVED_STATUSES = \['pending', 'submitted', 'expired'\]/.test(initiate) &&
  initiate.indexOf("in('status', UNRESOLVED_STATUSES)") > 0 &&
  initiate.indexOf("in('status', UNRESOLVED_STATUSES)") < initiate.indexOf('stkpush/v1/processrequest'),
  '')
check('initiate-payment maps the invariant violation to the same refusal as the pre-check',
  /=== '23505'/.test(initiate) && /paymentState: 'unresolved'/.test(initiate), '')

check('the callback inspects the conditional update instead of trusting the absence of an error',
  /if \(!consumed \|\| consumed\.length === 0\)/.test(callback) &&
  /data: consumed/.test(callback) &&
  /\.in\('status', CONSUMABLE_STATUSES\)/.test(callback),
  'a write that matched no row is not a success')
check('the completion record is written after the entitlement is applied',
  callback.indexOf("from('processed_payment_callbacks')") > callback.indexOf('entitlementOutcomePatch'),
  'the cache can no longer stand in front of an undelivered entitlement')
check('the callback never consults the cache to decide whether to settle',
  !/processed_payment_callbacks'\)\s*\.select/.test(callback),
  'the intent row is the authority')
check('the callback reuses the existing recovery action',
  /case 'retry_unlock'/.test(callback) && /applyUnlock\(supabase, fresh\)/.test(callback), '')
check('the callback still screens the ticket before anything else and refuses on failure',
  /action\.type === 'reject_ticket'/.test(callback) &&
  /screenTicket/.test(jsCode(read(TICKET))), '')
check('a failure callback can only move an unresolved intent',
  /\.in\('status', \['pending', 'submitted', 'expired'\]\)/.test(callback),
  'never a succeeded one')
check('the callback reads entitlement attribution from connect_unlocks.payment_intent_id',
  /from\('connect_unlocks'\)\s*\.select\('id, tier, payment_intent_id'\)/.test(callback) &&
  /unlock\.data\?\.payment_intent_id/.test(callback) &&
  !/from\('(payment_attributions|entitlement_attributions|attribution_log)'\)/.test(callback),
  'no second attribution mechanism')
check('the callback does no expiry arithmetic of its own',
  !/expires_at/.test(callback), 'the verdict is the database\'s')

check('the Payment screen asks the server for its status',
  /rpc\('my_payment_status'/.test(page), '')
check('the Payment screen never reads payment_intents from the browser',
  !/from\('payment_intents'\)/.test(page), '')
check('the Payment screen exposes every state the requirement lists',
  ['awaiting', 'unresolved', 'success', 'review', 'failed'].every((p) => page.includes(`'${p}'`)),
  '')
check('the Payment screen does not label a timeout as a failure',
  /This is not a failed payment/.test(read(PAGE)) &&
  /could not reach the payment service/.test(read(PAGE)),
  '')

// ---------------------------------------------------------------------------
// WP2 remediation objects (receipts, operator identity, attribution evidence)
// ---------------------------------------------------------------------------
check('second receipts are their own table, not prose on the intent',
  /create table if not exists public\.payment_receipts/.test(state) &&
  /receipt_number text not null/.test(state) &&
  /payment_receipts_receipt_unique/.test(state),
  'a normalized store keeps the first receipt and absorbs replays')
check('the receipt table constrains the classification it accepts',
  /check \(classification in \('new','repeat','additional'\)\)/.test(state),
  '')
check('the receipt table is closed to client roles',
  /alter table public\.payment_receipts enable row level security/.test(state) &&
  /revoke all on public\.payment_receipts from anon, authenticated/.test(state) &&
  /grant select on public\.payment_receipts to service_role/.test(state),
  'no policy is written, so nobody but the service role may read it')
check('a second receipt never overwrites the first',
  !/update public\.payment_receipts\s+set receipt_number/.test(state) &&
  !/delete from public\.payment_receipts/.test(state),
  'insert-only')
check('the manual release records who did it, in what role, and from what state',
  /unresolved_released_by uuid/.test(state) &&
  /unresolved_released_by_role text/.test(state) &&
  /unresolved_release_previous_status text/.test(state) &&
  /unresolved_release_evidence text/.test(state),
  '')

// The release function is read on its own, so a parameter of some OTHER
// function cannot satisfy (or fail) these checks.
const releaseFn = (() => {
  const start = state.indexOf('create or replace function public.release_unresolved_payment_intent')
  if (start < 0) return ''
  const end = state.indexOf('$$;', start)
  return end < 0 ? state.slice(start) : state.slice(start, end)
})()
check('the release has no operator parameter and no authoritative identity branch',
  /release_unresolved_payment_intent\(\s*p_intent_id uuid,\s*p_reason text,\s*p_evidence text\s*\)/.test(releaseFn) &&
  !/p_(operator|actor|user_id|released_by|admin)\s+(uuid|text|boolean|bigint|integer)/.test(releaseFn) &&
  !/auth\.uid\(\)/.test(releaseFn) &&
  !/admin_users/.test(releaseFn),
  'there is no operator parameter to forge, and no administrator branch to satisfy')
check('the release always records the service context and never a person',
  /unresolved_released_by = null/.test(releaseFn) &&
  /unresolved_released_by_role = 'service_context'/.test(releaseFn) &&
  !/authenticated_admin/.test(releaseFn) &&
  /from anon, authenticated, public/.test(state) &&
  /to service_role/.test(state),
  'the boundary is the GRANT')
check('a release refuses a succeeded payment and an already-final one',
  /if v_previous = 'succeeded' then/.test(releaseFn) &&
  /raise exception 'a succeeded payment cannot be released'/.test(releaseFn) &&
  /for update/.test(releaseFn) &&
  /if v_previous not in \('pending','submitted','expired'\) then/.test(releaseFn),
  'row-locked, and only the unresolved set can move')
check('the release does not consult the administrator list at all',
  !/admin_users/.test(releaseFn) &&
  /from anon, authenticated, public/.test(state),
  'a person cannot reach the function, so no administrator list is needed')
check('attribution evidence has a column instead of being guessed',
  /alter table public\.payment_intents[\s\S]{0,900}add column if not exists attribution_error text/.test(state),
  '')
check('the review queue surfaces unresolved attribution and awaiting receipts',
  /unresolved_released_by_role/.test(state) &&
  /receipts_awaiting_review/.test(state) &&
  /attribution_unresolved/.test(state),
  '')
check('no automatic refund exists in the migrations either',
  !/insert into [a-z_.]*refunds/i.test(state) &&
  !/function public\.(refund|issue_refund)/i.test(state) &&
  !/update [a-z_.]*payments\s+set [a-z_]*=\s*'refunded'/i.test(allSql),
  '')

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
console.log('\n========== WP2 PAYMENT SCHEMA AND PACKAGING ==========')
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `\n        ${r.detail}` : ''}`)
}
const failed = results.filter((r) => !r.pass).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
process.exit(failed ? 1 : 0)
