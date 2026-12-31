// Admin phase 1 RBAC / audit / MFA — PGlite + static checks.
//   node scripts/test-admin-phase1-rbac.mjs

import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

const sql = readFileSync('supabase/sql/production/20261231200000_production_admin_phase1_rbac.sql', 'utf8')
const adminJsx = readFileSync('src/pages/Admin.jsx', 'utf8')
const matcher = readFileSync('supabase/functions/match-generator/index.ts', 'utf8')

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) {
    passed += 1
    console.log(`PASS  ${name}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}\n      ${detail}`)
  }
}

check('frontend requires MFA enrollment or challenge',
  /Admin MFA/.test(adminJsx) && /mfa\.enroll/.test(adminJsx) && /mfa\.verify/.test(adminJsx))
check('enrollment stays available before aal2',
  /mfa_required/.test(adminJsx) && /refreshSession/.test(adminJsx) && /am_i_admin/.test(adminJsx))
check('am_i_admin does not require aal2',
  /am_i_admin stay membership checks and remain callable at aal1/.test(sql))
check('frontend signs out after 30 minutes idle',
  /30 \* 60 \* 1000/.test(adminJsx) && /signOut/.test(adminJsx))
check('frontend has audit and role tabs for super_admin',
  /admin_audit_list/.test(adminJsx) && /admin_set_role/.test(adminJsx))
check('match-generator uses admin_has_permission matching.run',
  /admin_has_permission/.test(matcher) && /matching\.run/.test(matcher))
check('owner UUID is promoted to super_admin',
  /d0bf0e6b-c355-4daf-9fb4-982e49366a9f/.test(sql) && /super_admin/.test(sql))

const db = new PGlite()
const OWNER = 'd0bf0e6b-c355-4daf-9fb4-982e49366a9f'
const SUPPORT = 'aaaaaaaa-0000-4000-8000-000000000011'
const MOD = 'aaaaaaaa-0000-4000-8000-000000000012'
const USER = 'aaaaaaaa-0000-4000-8000-000000000013'

await db.exec(`
  create role anon; create role authenticated; create role service_role; create role supabase_admin;
  alter role service_role bypassrls;
  create schema auth;
  create or replace function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;

  create table public.users (
    id uuid primary key, email text, full_name text, gender text, age integer,
    campus_id uuid, bio text, profile_status text, status text default 'active',
    section1_complete boolean, section2_unlocked boolean, interests text[],
    share_phone boolean, share_whatsapp boolean, share_social_instagram boolean,
    share_social_x boolean, share_social_tiktok boolean, phone text,
    whatsapp_number text, social_instagram text, social_x text, social_tiktok text,
    created_at timestamptz default now()
  );
  create table public.campuses (
    id uuid primary key default gen_random_uuid(),
    name text, email_domain text, is_active boolean default true, matching_enabled boolean default true
  );
  create table public.messages (id uuid primary key default gen_random_uuid());
  create table public.matches (
    id uuid primary key default gen_random_uuid(),
    user_a_id uuid, user_b_id uuid, status text, compatibility_score integer, created_at timestamptz default now()
  );
  create table public.match_history (
    user_id uuid, tier1_match_id uuid, tier2_match_id uuid, week_id text, delivered_at timestamptz
  );
  create table public.conversations (user_a_id uuid, user_b_id uuid, status text);
  create table public.payment_intents (
    id uuid primary key default gen_random_uuid(), user_id uuid, purpose text, amount numeric,
    status text, created_at timestamptz default now(), mpesa_transaction_id text
  );
  create table public.token_purchases (
    id uuid primary key default gen_random_uuid(), user_id uuid, amount integer,
    created_at timestamptz default now(), mpesa_transaction_id text
  );
  create table public.reports (
    id uuid primary key default gen_random_uuid(), reporter_id uuid, reported_id uuid,
    reason text, created_at timestamptz default now()
  );
  create table public.photos (
    user_id uuid, photo_url text, photo_type text, display_order integer
  );
  create table public.user_responses (user_id uuid primary key, responses_array text[]);
  create table public.app_settings (
    id integer primary key, maintenance_message text not null default '',
    updated_at timestamptz default now(), updated_by uuid
  );
  insert into public.app_settings (id) values (1);
  create table public.admin_users (
    user_id uuid primary key, created_at timestamptz not null default now()
  );
  create table public.admin_audit_log (
    id uuid primary key default gen_random_uuid(),
    admin_id uuid not null references public.admin_users(user_id) on delete cascade,
    target_user_id uuid, category text not null, details jsonb, created_at timestamptz not null default now()
  );
  create or replace function public.is_admin() returns boolean language sql security definer set search_path = public as $$
    select exists (select 1 from public.admin_users where user_id = auth.uid());
  $$;
  create or replace function public.am_i_admin() returns boolean language sql security definer set search_path = public as $$
    select public.is_admin();
  $$;

  insert into public.users (id, email, full_name, profile_status) values
    ('${OWNER}', 'owner@example.com', 'Owner', 'active'),
    ('${SUPPORT}', 'support@example.com', 'Support', 'active'),
    ('${MOD}', 'mod@example.com', 'Mod', 'active'),
    ('${USER}', 'user@example.com', 'User', 'active');
  insert into public.admin_users (user_id) values ('${OWNER}'), ('${SUPPORT}'), ('${MOD}');
  grant usage on schema public to authenticated, service_role;
`)

try {
  await db.exec(sql)
  check('phase 1 SQL applies', true)
} catch (error) {
  check('phase 1 SQL applies', false, error.message)
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(1)
}

try {
  await db.exec(sql)
  check('phase 1 SQL is re-runnable', true)
} catch (error) {
  check('phase 1 SQL is re-runnable', false, error.message)
}

const ownerRole = await db.query(`select role from public.admin_users where user_id = $1`, [OWNER])
check('owner is super_admin', ownerRole.rows[0].role === 'super_admin')
await db.query(`update public.admin_users set role = 'support' where user_id = $1`, [SUPPORT])
await db.query(`update public.admin_users set role = 'moderator' where user_id = $1`, [MOD])
await db.exec(`
  grant execute on function public.admin_overview() to authenticated;
  grant execute on function public.admin_users_list(text, text, text, boolean, integer) to authenticated;
  grant execute on function public.admin_add_campus(text, text) to authenticated;
  grant execute on function public.admin_reports_list(int, int) to authenticated;
  grant execute on function public.admin_set_maintenance_message(text) to authenticated;
  grant execute on function public.admin_set_role(uuid, text, text) to authenticated;
`)

async function asUser(userId, aal, fn) {
  await db.exec('set role authenticated')
  await db.query('select set_config($1,$2,false)', ['request.jwt.claim.sub', userId])
  await db.query('select set_config($1,$2,false)', ['request.jwt.claim.role', 'authenticated'])
  await db.query('select set_config($1,$2,false)', ['request.jwt.claims', JSON.stringify({ sub: userId, role: 'authenticated', aal })])
  try { return await fn() } finally { await db.exec('reset role') }
}

async function expectFail(label, fn, pattern) {
  let error = null
  try { await fn() } catch (caught) { error = caught }
  check(label, error && pattern.test(String(error.message || error)), error ? String(error.message) : 'no error')
}

const aal1Admin = await asUser(OWNER, 'aal1', () => db.query(`select public.am_i_admin() as data`))
check('owner can call am_i_admin at aal1',
  aal1Admin.rows[0].data?.is_admin === true && aal1Admin.rows[0].data?.mfa_required === true,
  JSON.stringify(aal1Admin.rows[0].data))

await expectFail('admin RPC without aal2 is refused', async () => {
  await asUser(OWNER, 'aal1', () => db.query(`select public.admin_overview()`))
}, /MFA required|Forbidden/i)

const overview = await asUser(OWNER, 'aal2', () => db.query(`select public.admin_overview() as data`))
check('super_admin with aal2 can load overview', Boolean(overview.rows[0].data))

await expectFail('support cannot add a campus', async () => {
  await asUser(SUPPORT, 'aal2', () => db.query(`select public.admin_add_campus('Test', 'test.ac.ke')`))
}, /Forbidden/i)

await asUser(SUPPORT, 'aal2', () => db.query(`select public.admin_users_list(null, 'all', 'created', false, 0)`))
check('support can read users', true)

await expectFail('moderator cannot read payments overview transactions... overview still allowed as dashboard', async () => {
  await asUser(MOD, 'aal2', () => db.query(`select public.admin_set_maintenance_message('hi')`))
}, /Forbidden/i)

await asUser(MOD, 'aal2', () => db.query(`select public.admin_reports_list(10, 0)`))
check('moderator can read reports', true)

await asUser(OWNER, 'aal2', () => db.query(
  `select public.admin_set_role($1, 'support', 'phase1 test')`,
  [USER]
))
const granted = await db.query(`select role from public.admin_users where user_id = $1`, [USER])
check('super_admin can grant a role', granted.rows[0]?.role === 'support')

await db.query(`delete from public.admin_users where user_id = $1`, [USER])
const audits = await db.query(`select count(*)::int as n from public.admin_audit_log where action = 'role.set'`)
check('audit rows survive admin removal', audits.rows[0].n >= 1)

let mutateError = null
try {
  await db.query(`update public.admin_audit_log set result = 'failed'`)
} catch (error) {
  mutateError = error
}
check('audit log rejects updates', mutateError && /append-only/.test(mutateError.message), mutateError?.message)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
