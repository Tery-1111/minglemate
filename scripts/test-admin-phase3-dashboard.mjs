// Admin phase 3 dashboard tests.
//   node scripts/test-admin-phase3-dashboard.mjs

import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

const sql = readFileSync('supabase/sql/production/20261231230000_production_admin_phase3_dashboard.sql', 'utf8')
const phase1 = readFileSync('supabase/sql/production/20261231200000_production_admin_phase1_rbac.sql', 'utf8')
const adminJsx = readFileSync('src/pages/Admin.jsx', 'utf8')

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`PASS  ${name}`) }
  else { failed += 1; console.log(`FAIL  ${name}\n      ${detail}`) }
}

check('dashboard is the landing tab',
  /useState\('dashboard'\)/.test(adminJsx) && /admin_dashboard_metrics/.test(adminJsx))
check('dashboard shows registrations and health',
  /Registrations \(30 days\)/.test(adminJsx) && /System health/.test(adminJsx))
check('dashboard SQL never selects callback_key',
  !/callback_key/.test(sql))

const db = new PGlite()
const OWNER = 'd0bf0e6b-c355-4daf-9fb4-982e49366a9f'
const ACTIVE = 'aaaaaaaa-0000-4000-8000-000000000031'
const STALE = 'aaaaaaaa-0000-4000-8000-000000000032'

await db.exec(`
  create role anon; create role authenticated; create role service_role;
  alter role service_role bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, last_sign_in_at timestamptz);
  create or replace function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  create table public.users (
    id uuid primary key, email text, full_name text, gender text default 'female', age integer default 21,
    campus_id uuid, bio text, profile_status text default 'active', status text default 'active',
    section1_complete boolean default true, section2_unlocked boolean, section2_free_expires_at timestamptz,
    interests text[], share_phone boolean, share_whatsapp boolean, share_social_instagram boolean,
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
  create table public.reports (id uuid primary key default gen_random_uuid(), reporter_id uuid, reported_id uuid, reason text, evidence text, status text default 'open', created_at timestamptz default now());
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
  create table public.system_alerts (
    id uuid primary key default gen_random_uuid(), alert_type text, message text, severity text,
    created_at timestamptz default now(), resolved boolean default false
  );
  create view public.platform_health_metrics as
    select 3::bigint as new_signups_weekly, 1::bigint as total_matches, 0::bigint as active_safety_alerts, 0::float as avg_msgs_per_match;
  create or replace function public.users_are_paired(a uuid, b uuid) returns boolean language sql as $$ select true $$;
  insert into public.users (id, email, full_name, profile_status, status, section2_unlocked, section2_free_expires_at, created_at) values
    ('${OWNER}', 'owner@example.com', 'Owner', 'active', 'active', false, null, now()),
    ('${ACTIVE}', 'a@example.com', 'Active', 'active', 'active', true, now() + interval '2 days', now()),
    ('${STALE}', 's@example.com', 'Stale', 'active', 'active', false, null, now() - interval '40 days');
  insert into auth.users (id, last_sign_in_at) values
    ('${OWNER}', now()),
    ('${ACTIVE}', now()),
    ('${STALE}', now() - interval '40 days');
  insert into public.admin_users (user_id) values ('${OWNER}');
  insert into public.payment_intents (user_id, purpose, amount, status, mpesa_transaction_id)
    values ('${ACTIVE}', 'section2_unlock', 200, 'succeeded', 'RCP1');
  insert into public.token_purchases (user_id, amount, mpesa_transaction_id)
    values ('${ACTIVE}', 200, 'RCP1'), ('${ACTIVE}', 50, 'LEGACY1');
  insert into public.reports (reporter_id, reported_id, reason, status) values ('${OWNER}', '${STALE}', 'spam', 'open');
  insert into public.system_alerts (alert_type, message, severity, resolved) values ('match', 'late', 'warning', false);
  grant usage on schema public to authenticated, service_role;
`)

await db.exec(phase1)
await db.exec(sql)
check('phase 3 SQL applies after phase 1', true)
await db.exec(sql)
check('phase 3 SQL is re-runnable', true)

async function asUser(userId, aal, fn) {
  await db.exec('set role authenticated')
  await db.query('select set_config($1,$2,false)', ['request.jwt.claim.sub', userId])
  await db.query('select set_config($1,$2,false)', ['request.jwt.claim.role', 'authenticated'])
  await db.query('select set_config($1,$2,false)', ['request.jwt.claims', JSON.stringify({ sub: userId, role: 'authenticated', aal })])
  try { return await fn() } finally { await db.exec('reset role') }
}

const dash = await asUser(OWNER, 'aal2', () => db.query(`select public.admin_dashboard_metrics() as data`))
const data = dash.rows[0].data
check('active count uses 30-day sign-in', data.users.active === 2, JSON.stringify(data.users))
check('inactive count includes stale active profiles', data.users.inactive === 1, JSON.stringify(data.users))
check('deduped revenue drops the repeated receipt', Number(data.revenue.dedupedTotal) === 250, JSON.stringify(data.revenue))
check('open reports and distinct reported users are counted',
  data.reports.open === 1 && data.reports.distinctReported === 1, JSON.stringify(data.reports))
check('registrations series covers 30 days', (data.registrations || []).length === 30, String((data.registrations || []).length))
check('health includes unresolved alerts', (data.health.openAlerts || []).length === 1)

let denied = null
try {
  await asUser(ACTIVE, 'aal2', () => db.query(`select public.admin_dashboard_metrics()`))
} catch (error) { denied = error }
check('non-admin cannot read dashboard metrics', denied && /permission|admin|aal|forbidden/i.test(denied.message), denied?.message)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
