// Admin phase 4 payments and reconciliation tests.
//   node scripts/test-admin-phase4-payments.mjs

import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

const sql = readFileSync('supabase/sql/production/20261231240000_production_admin_phase4_payments.sql', 'utf8')
const phase1 = readFileSync('supabase/sql/production/20261231200000_production_admin_phase1_rbac.sql', 'utf8')
const adminJsx = readFileSync('src/pages/Admin.jsx', 'utf8')

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`PASS  ${name}`) }
  else { failed += 1; console.log(`FAIL  ${name}\n      ${detail}`) }
}

check('payments UI searches, pages, and reconciles',
  /admin_payments_list/.test(adminJsx) && /admin_payment_review_list/.test(adminJsx) && /admin_reconcile_payment/.test(adminJsx))
check('payment RPCs never select callback_key',
  !/pi\.callback_key|callback_key,/.test(sql))

const db = new PGlite()
const OWNER = 'd0bf0e6b-c355-4daf-9fb4-982e49366a9f'
const SUPPORT = 'aaaaaaaa-0000-4000-8000-000000000041'
const BUYER = 'aaaaaaaa-0000-4000-8000-000000000042'
const INTENT = 'bbbbbbbb-0000-4000-8000-000000000042'

await db.exec(`
  create role anon; create role authenticated; create role service_role;
  alter role service_role bypassrls;
  create schema auth;
  create or replace function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  create table public.users (
    id uuid primary key, email text, full_name text, gender text default 'female', age integer default 21,
    campus_id uuid, bio text, profile_status text default 'active', status text default 'active',
    section1_complete boolean default true, section2_unlocked boolean default false,
    section2_free_expires_at timestamptz, interests text[],
    share_phone boolean, share_whatsapp boolean, share_social_instagram boolean,
    share_social_x boolean, share_social_tiktok boolean, phone text,
    whatsapp_number text, social_instagram text, social_x text, social_tiktok text,
    created_at timestamptz default now()
  );
  create table public.campuses (id uuid primary key default gen_random_uuid(), name text, email_domain text, is_active boolean default true, matching_enabled boolean default true);
  create table public.messages (id uuid primary key default gen_random_uuid(), sender_id uuid, recipient_id uuid, is_bot boolean default true);
  create table public.matches (id uuid primary key default gen_random_uuid(), user_a_id uuid, user_b_id uuid, status text, compatibility_score integer, created_at timestamptz default now());
  create table public.match_history (user_id uuid, tier1_match_id uuid, tier2_match_id uuid, week_id text, delivered_at timestamptz);
  create table public.conversations (user_a_id uuid, user_b_id uuid, status text);
  create table public.user_blocks (blocker_id uuid, blocked_id uuid);
  create table public.payment_intents (
    id uuid primary key default gen_random_uuid(), user_id uuid, purpose text, amount numeric, status text,
    created_at timestamptz default now(), mpesa_transaction_id text, checkout_request_id text,
    callback_key text, unlock_state text, entitlement_state text, refund_review_required boolean default false,
    refund_review_reason text, verification_state text, paid_at timestamptz, settled_at timestamptz
  );
  create table public.payment_receipts (
    id uuid primary key default gen_random_uuid(), payment_intent_id uuid, receipt_number text,
    classification text, review_required boolean default false, received_at timestamptz default now()
  );
  create view public.payment_review_queue as
    select id as intent_id, user_id as buyer_id, purpose, status, amount, mpesa_transaction_id,
           entitlement_state, refund_review_required, unlock_state, verification_state,
           'refund_review'::text as review_reason, 'critical'::text as review_urgency,
           created_at, 1 as receipt_count
    from public.payment_intents
    where refund_review_required;
  create table public.token_purchases (id uuid primary key default gen_random_uuid(), user_id uuid, amount integer, created_at timestamptz default now(), mpesa_transaction_id text);
  create table public.reports (id uuid primary key default gen_random_uuid(), reporter_id uuid, reported_id uuid, reason text, evidence text, status text default 'pending');
  create table public.photos (user_id uuid, photo_url text, photo_type text, display_order integer);
  create table public.user_responses (user_id uuid primary key, responses_array text[]);
  create table public.app_settings (id integer primary key, maintenance_message text not null default '', updated_at timestamptz default now(), updated_by uuid);
  insert into public.app_settings (id) values (1);
  create table public.admin_users (user_id uuid primary key, created_at timestamptz not null default now());
  create table public.admin_audit_log (
    id uuid primary key default gen_random_uuid(),
    admin_id uuid not null references public.admin_users(user_id) on delete cascade,
    target_user_id uuid, category text not null, details jsonb, created_at timestamptz not null default now()
  );
  create or replace function public.users_are_paired(a uuid, b uuid) returns boolean language sql as $$ select true $$;
  insert into public.users (id, email, full_name, section2_unlocked, section2_free_expires_at) values
    ('${OWNER}', 'owner@example.com', 'Owner', false, null),
    ('${SUPPORT}', 'support@example.com', 'Support', false, null),
    ('${BUYER}', 'buyer@example.com', 'Buyer', true, now() + interval '1 day');
  insert into public.admin_users (user_id) values ('${OWNER}'), ('${SUPPORT}');
  insert into public.payment_intents (id, user_id, purpose, amount, status, mpesa_transaction_id, callback_key, refund_review_required, refund_review_reason)
    values ('${INTENT}', '${BUYER}', 'section2_unlock', 200, 'succeeded', 'RCP9', 'secret-callback', true, 'already entitled');
  insert into public.payment_receipts (payment_intent_id, receipt_number, classification, review_required)
    values ('${INTENT}', 'RCP9', 'duplicate', true);
  grant usage on schema public to authenticated, service_role;
`)

await db.exec(phase1)
await db.query(`update public.admin_users set role = 'support' where user_id = $1`, [SUPPORT])
await db.exec(sql)
check('phase 4 SQL applies after phase 1', true)
await db.exec(sql)
check('phase 4 SQL is re-runnable', true)

async function asUser(userId, aal, fn) {
  await db.exec('set role authenticated')
  await db.query('select set_config($1,$2,false)', ['request.jwt.claim.sub', userId])
  await db.query('select set_config($1,$2,false)', ['request.jwt.claim.role', 'authenticated'])
  await db.query('select set_config($1,$2,false)', ['request.jwt.claims', JSON.stringify({ sub: userId, role: 'authenticated', aal })])
  try { return await fn() } finally { await db.exec('reset role') }
}

const listed = await asUser(SUPPORT, 'aal2', () => db.query(
  `select public.admin_payments_list('Buyer', 'succeeded', 25, 0) as data`
))
const payload = JSON.stringify(listed.rows[0].data)
check('support can search succeeded payments', payload.includes('RCP9'), payload)
check('payment list omits callback_key', !payload.includes('secret-callback') && !payload.includes('callback_key'), payload)

const review = await asUser(SUPPORT, 'aal2', () => db.query(`select public.admin_payment_review_list(25, 0) as data`))
check('review queue lists refund review rows', JSON.stringify(review.rows[0].data).includes('refund_review'))

const receipts = await asUser(OWNER, 'aal2', () => db.query(`select public.admin_payment_receipts_list(null, 25, 0) as data`))
check('receipts list returns receipt numbers', JSON.stringify(receipts.rows[0].data).includes('RCP9'))

const entitlement = await asUser(OWNER, 'aal2', () => db.query(`select public.admin_entitlement_history($1) as data`, [BUYER]))
check('entitlement history includes trial expiry',
  JSON.stringify(entitlement.rows[0].data).includes('section2_free_expires_at'))

let supportDenied = null
try {
  await asUser(SUPPORT, 'aal2', () => db.query(
    `select public.admin_reconcile_payment($1, 'clear_refund_review', 'checked receipt')`,
    [INTENT]
  ))
} catch (error) { supportDenied = error }
check('support cannot reconcile', supportDenied && /forbidden|permission/i.test(supportDenied.message), supportDenied?.message)

await asUser(OWNER, 'aal2', () => db.query(
  `select public.admin_reconcile_payment($1, 'clear_refund_review', 'checked receipt')`,
  [INTENT]
))
const after = await db.query(`select refund_review_required from public.payment_intents where id = $1`, [INTENT])
check('super_admin reconcile clears refund review', after.rows[0].refund_review_required === false)
const audit = await db.query(`select action, reason from public.admin_audit_log where action = 'payment.reconcile'`)
check('reconcile writes an audit row', audit.rows[0]?.reason === 'checked receipt')

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
