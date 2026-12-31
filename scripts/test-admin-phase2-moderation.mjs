// Admin phase 2 moderation tests.
//   node scripts/test-admin-phase2-moderation.mjs

import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

const sql = readFileSync('supabase/sql/production/20261231220000_production_admin_phase2_moderation.sql', 'utf8')
const phase1 = readFileSync('supabase/sql/production/20261231200000_production_admin_phase1_rbac.sql', 'utf8')
const adminJsx = readFileSync('src/pages/Admin.jsx', 'utf8')
const settings = readFileSync('src/pages/Settings.jsx', 'utf8')
const matcher = readFileSync('supabase/functions/match-generator/index.ts', 'utf8')

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`PASS  ${name}`) }
  else { failed += 1; console.log(`FAIL  ${name}\n      ${detail}`) }
}

check('admin UI has case queue and sanctions',
  /admin_reports_queue/.test(adminJsx) && /admin_sanction_user/.test(adminJsx) && /Reactivate/.test(adminJsx))
check('users filter includes suspended and restricted',
  /value="suspended"/.test(adminJsx) && /value="restricted"/.test(adminJsx))
check('appeals are available in Settings and by email',
  /submit_moderation_appeal/.test(settings) && /support@minglemate.app/.test(settings))
check('match-generator skips restricted users',
  /user_is_restricted/.test(matcher))
check('messages insert still requires is_bot = true',
  /is_bot = true/.test(sql) && /user_is_restricted/.test(sql))

const db = new PGlite()
const OWNER = 'd0bf0e6b-c355-4daf-9fb4-982e49366a9f'
const TARGET = 'aaaaaaaa-0000-4000-8000-000000000021'
const REPORTER = 'aaaaaaaa-0000-4000-8000-000000000022'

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
    section1_complete boolean default true, section2_unlocked boolean, interests text[],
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
  create table public.payment_intents (id uuid primary key default gen_random_uuid(), user_id uuid, purpose text, amount numeric, status text, created_at timestamptz default now(), mpesa_transaction_id text);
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
  insert into public.users (id, email, full_name, gender) values
    ('${OWNER}', 'owner@example.com', 'Owner', 'female'),
    ('${TARGET}', 't@example.com', 'Target', 'male'),
    ('${REPORTER}', 'r@example.com', 'Reporter', 'female');
  insert into public.admin_users (user_id) values ('${OWNER}');
  insert into public.reports (reporter_id, reported_id, reason, evidence) values ('${REPORTER}', '${TARGET}', 'spam', 'screenshot');
  grant usage on schema public to authenticated, service_role;
  grant select, insert on public.messages to authenticated;
  grant execute on function public.users_are_paired(uuid, uuid) to authenticated;
`)

await db.exec(phase1)
await db.exec(sql)
check('phase 2 SQL applies after phase 1', true)
const created = await db.query(`
  select column_name from information_schema.columns
  where table_schema = 'public' and table_name = 'reports' and column_name = 'created_at'
`)
check('phase 2 adds reports.created_at when the live table lacks it', created.rows.length === 1)
const stamped = await db.query(`select created_at from public.reports limit 1`)
check('existing reports receive a created_at value', stamped.rows[0]?.created_at != null)

await db.exec(sql)
check('phase 2 SQL is re-runnable', true)

async function asUser(userId, aal, fn) {
  await db.exec('set role authenticated')
  await db.query('select set_config($1,$2,false)', ['request.jwt.claim.sub', userId])
  await db.query('select set_config($1,$2,false)', ['request.jwt.claim.role', 'authenticated'])
  await db.query('select set_config($1,$2,false)', ['request.jwt.claims', JSON.stringify({ sub: userId, role: 'authenticated', aal })])
  try { return await fn() } finally { await db.exec('reset role') }
}

const queue = await asUser(OWNER, 'aal2', () => db.query(`select public.admin_reports_queue('all', 25, 0) as data`))
check('reports queue returns evidence and status',
  JSON.stringify(queue.rows[0].data).includes('screenshot'))

await asUser(OWNER, 'aal2', () => db.query(
  `select public.admin_sanction_user($1, 'restriction', 'cool down', now() + interval '2 days')`,
  [TARGET]
))
const restricted = await db.query(`select public.user_is_restricted($1) as r`, [TARGET])
check('restriction marks the user restricted', restricted.rows[0].r === true)

await asUser(OWNER, 'aal2', () => db.query(
  `select public.admin_sanction_user($1, 'suspension', 'abuse confirmed', null)`,
  [TARGET]
))
const status = await db.query(`select status from public.users where id = $1`, [TARGET])
check('suspension sets users.status', status.rows[0].status === 'suspended')

await asUser(OWNER, 'aal2', () => db.query(
  `select public.admin_reactivate_user($1, 'appeal accepted')`,
  [TARGET]
))
const after = await db.query(`select status, public.user_is_restricted(id) as r from public.users where id = $1`, [TARGET])
check('reactivate clears suspension and restriction',
  after.rows[0].status === 'active' && after.rows[0].r === false)

let expireError = null
try {
  await asUser(OWNER, 'aal2', () => db.query(
    `select public.admin_sanction_user($1, 'restriction', 'missing expiry', null)`,
    [TARGET]
  ))
} catch (error) { expireError = error }
check('restriction without expiry is refused', expireError && /expiry/.test(expireError.message), expireError?.message)

const SUPPORT = 'aaaaaaaa-0000-4000-8000-000000000023'
const MOD = 'aaaaaaaa-0000-4000-8000-000000000024'
await db.query(`insert into public.users (id, email, full_name) values ($1, 's@example.com', 'Support'), ($2, 'm@example.com', 'Mod')`, [SUPPORT, MOD])
await db.query(`insert into public.admin_users (user_id, role) values ($1, 'support'), ($2, 'moderator')`, [SUPPORT, MOD])

async function expectDenied(label, userId) {
  let error = null
  try {
    await asUser(userId, 'aal2', () => db.query(
      `select public.admin_sanction_user($1, 'suspension', 'not allowed', null)`,
      [TARGET]
    ))
  } catch (caught) { error = caught }
  check(label, error && /Forbidden|permission|MFA/i.test(error.message), error?.message || 'no error')
}
await expectDenied('support cannot sanction a user', SUPPORT)
await expectDenied('a normal user cannot sanction a user', REPORTER)

const auditBefore = await db.query(`select count(*)::int as n from public.admin_audit_log`)
let auditError = null
try { await db.query(`update public.admin_audit_log set category = 'tampered'`) } catch (error) { auditError = error }
check('moderation audit rows reject updates', auditError && /append-only/.test(auditError.message), auditError?.message)
const auditAfter = await db.query(`select count(*)::int as n from public.admin_audit_log`)
check('sanction writes an audit row', auditAfter.rows[0].n > 0 && auditBefore.rows[0].n === auditAfter.rows[0].n)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
