// Admin phase 5 content and settings tests.
//   node scripts/test-admin-phase5-content.mjs

import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

const sql = readFileSync('supabase/sql/production/20261231250000_production_admin_phase5_content.sql', 'utf8')
const phase1 = readFileSync('supabase/sql/production/20261231200000_production_admin_phase1_rbac.sql', 'utf8')
const adminJsx = readFileSync('src/pages/Admin.jsx', 'utf8')
const section1 = readFileSync('src/pages/Section1.jsx', 'utf8')
const app = readFileSync('src/App.jsx', 'utf8')

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`PASS  ${name}`) }
  else { failed += 1; console.log(`FAIL  ${name}\n      ${detail}`) }
}

check('settings UI has maintenance limit, templates, and hide action',
  /maxLength=\{280\}/.test(adminJsx) && /admin_set_announcement/.test(adminJsx) && /admin_hide_reported_content/.test(adminJsx))
check('section 1 loads the published bank with static fallback',
  /loadQuestionnaire\('section1'\)/.test(section1) && /CAMPUS_QUESTIONS/.test(section1))
check('announcement banner uses predefined copy and has no reply box',
  /ANNOUNCEMENT_COPY/.test(app) && !/announcementReply|reply to announcement/i.test(app))
check('seed keeps 50 section 1 questions',
  (sql.match(/'section1', 1,/g) || []).length === 50)

const db = new PGlite()
const OWNER = 'd0bf0e6b-c355-4daf-9fb4-982e49366a9f'
const TARGET = 'aaaaaaaa-0000-4000-8000-000000000051'
const USER = 'aaaaaaaa-0000-4000-8000-000000000052'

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
  create table public.user_photos (user_id uuid, slot_key text, photo_url text);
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
  create or replace function public.is_section2_partner(a uuid, b uuid) returns boolean language sql as $$ select false $$;
  create or replace function public.discover_candidates() returns table(id uuid) language sql as $$ select null::uuid where false $$;
  insert into public.users (id, email, full_name) values
    ('${OWNER}', 'owner@example.com', 'Owner'),
    ('${TARGET}', 't@example.com', 'Target'),
    ('${USER}', 'u@example.com', 'User');
  insert into public.admin_users (user_id) values ('${OWNER}');
  insert into public.photos (user_id, photo_url, photo_type, display_order) values ('${TARGET}', 'https://example.com/p.jpg', 'profile', 1);
  grant usage on schema public to authenticated, service_role;
`)

await db.exec(phase1)
await db.exec(sql)
check('phase 5 SQL applies after phase 1', true)
await db.exec(sql)
check('phase 5 SQL is re-runnable', true)

async function asUser(userId, aal, fn) {
  await db.exec('set role authenticated')
  await db.query('select set_config($1,$2,false)', ['request.jwt.claim.sub', userId])
  await db.query('select set_config($1,$2,false)', ['request.jwt.claim.role', 'authenticated'])
  await db.query('select set_config($1,$2,false)', ['request.jwt.claims', JSON.stringify({ sub: userId, role: 'authenticated', aal })])
  try { return await fn() } finally { await db.exec('reset role') }
}

const bank = await db.query(`select public.public_questionnaire('section1') as data`)
check('published section 1 bank has 50 questions', bank.rows[0].data.length === 50, String(bank.rows[0].data.length))
const section2 = await db.query(`select public.public_questionnaire('section2') as data`)
check('published section 2 bank has 20 questions', section2.rows[0].data.length === 20)

let badTemplate = null
try {
  await asUser(OWNER, 'aal2', () => db.query(`select public.admin_set_announcement('free text blast', true)`))
} catch (error) { badTemplate = error }
check('unknown announcement templates are refused', badTemplate && /template/i.test(badTemplate.message), badTemplate?.message)

await asUser(OWNER, 'aal2', () => db.query(`select public.admin_set_announcement('safety_reminder', true)`))
const announcement = await db.query(`select public.public_active_announcement() as data`)
check('active announcement returns a template key only',
  announcement.rows[0].data.template_key === 'safety_reminder')

let longMaintenance = null
try {
  await asUser(OWNER, 'aal2', () => db.query(`select public.admin_set_maintenance_message($1)`, ['x'.repeat(281)]))
} catch (error) { longMaintenance = error }
check('maintenance message longer than 280 is refused', longMaintenance && /280/.test(longMaintenance.message), longMaintenance?.message)

await asUser(OWNER, 'aal2', () => db.query(`select public.admin_hide_reported_content($1, 'reported photo')`, [TARGET]))
const hidden = await db.query(`select hidden from public.photos where user_id = $1`, [TARGET])
check('hide marks reported photos hidden', hidden.rows[0].hidden === true)

const viewer = await asUser(USER, 'aal2', () => db.query(`select public.can_view_user_photos($1) as ok`, [TARGET]))
check('other users cannot view hidden photos', viewer.rows[0].ok === false)

let userDenied = null
try {
  await asUser(USER, 'aal2', () => db.query(`select public.admin_set_feature_flag('matching_enabled', false, 'nope')`))
} catch (error) { userDenied = error }
check('non-admin cannot change feature flags', userDenied && /forbidden|permission/i.test(userDenied.message), userDenied?.message)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
