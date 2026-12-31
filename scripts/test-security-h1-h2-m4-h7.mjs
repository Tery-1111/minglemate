// Security fixes H1, H2, M4, H7.
//   node scripts/test-security-h1-h2-m4-h7.mjs

import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

const sql = readFileSync('supabase/sql/production/20261231270000_production_security_h1_h2_m4_h7.sql', 'utf8')
const notify = readFileSync('supabase/functions/send-notification/index.ts', 'utf8')
const setup = readFileSync('src/pages/ProfileSetup.jsx', 'utf8')
const photos = readFileSync('src/pages/Photos.jsx', 'utf8')
const upload = readFileSync('src/pages/PhotoUpload.jsx', 'utf8')

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`PASS  ${name}`) }
  else { failed += 1; console.log(`FAIL  ${name}\n      ${detail}`) }
}

check('ProfileSetup no longer writes campus_id', !/campus_id:\s*campus\.id/.test(setup))
check('client photo checks allow JPEG, PNG, and WebP up to 5 MB',
  /image\/jpeg/.test(photos) && /image\/png/.test(photos) && /image\/webp/.test(photos) && /5 \* 1024 \* 1024/.test(photos)
  && /image\/jpeg/.test(upload) && /image\/png/.test(upload) && /image\/webp/.test(upload) && /5 \* 1024 \* 1024/.test(upload))
check('send-notification ignores caller title and body',
  !/contents:\s*\{\s*en:\s*message/.test(notify) && !/heading \|\|/.test(notify) && /FIXED_NOTIFICATIONS/.test(notify))
check('send-notification fixed texts are present',
  notify.includes('Force Connect: someone connected with you.')
  && notify.includes('Your weekly matches are ready.')
  && notify.includes('You have a new match.')
  && notify.includes('You have a new message.')
  && notify.includes('New Match Alert'))

const db = new PGlite()
const USER = 'aaaaaaaa-0000-4000-8000-000000000001'
const OTHER = 'bbbbbbbb-0000-4000-8000-000000000002'
const CAMPUS = 'cccccccc-0000-4000-8000-000000000003'
const OLD = 'dddddddd-0000-4000-8000-000000000004'

await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth;
  create schema storage;
  create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
  create or replace function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  create table public.campuses (id uuid primary key, name text, email_domain text);
  create table public.users (id uuid primary key, email text, campus_id uuid);
  create table public.messages (
    id uuid primary key default gen_random_uuid(),
    sender_id uuid, recipient_id uuid, content text, sent_at timestamptz default now(), is_bot boolean default true
  );
  create table storage.buckets (id text primary key, file_size_limit bigint, allowed_mime_types text[]);
  insert into storage.buckets (id) values ('user-photos'), ('profile_photos');
  insert into public.campuses (id, name, email_domain) values ('${CAMPUS}', 'Test Campus', 'campus.edu');
  insert into auth.users (id, email, email_confirmed_at) values
    ('${USER}', 'new@campus.edu', null),
    ('${OTHER}', 'old@campus.edu', now()),
    ('${OLD}', 'keep@other.edu', now());
  insert into public.users (id, email, campus_id) values
    ('${USER}', 'new@campus.edu', null),
    ('${OTHER}', 'old@campus.edu', null),
    ('${OLD}', 'keep@other.edu', '${CAMPUS}');
  grant usage on schema public to authenticated;
  grant select, insert, update (campus_id) on public.users to authenticated;
  grant insert on public.messages to authenticated;
  alter table public.users enable row level security;
  create policy users_update_own on public.users for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);
`)

await db.exec(sql)
check('SQL applies', true)
await db.exec(sql)
check('SQL is re-runnable', true)

const unverified = await db.query(`select campus_id from public.users where id = $1`, [USER])
check('an unverified user with an empty campus is not backfilled', unverified.rows[0].campus_id == null, JSON.stringify(unverified.rows[0]))

const buckets = await db.query(`select id, file_size_limit, allowed_mime_types from storage.buckets order by id`)
check('both photo buckets are limited to 5 MB and JPEG, PNG, WebP',
  buckets.rows.length === 2
  && buckets.rows.every(r => Number(r.file_size_limit) === 5242880
    && r.allowed_mime_types.includes('image/jpeg')
    && r.allowed_mime_types.includes('image/png')
    && r.allowed_mime_types.includes('image/webp')
    && r.allowed_mime_types.length === 3),
  JSON.stringify(buckets.rows))

await db.query(`update auth.users set email_confirmed_at = now() where id = $1`, [USER])
const assigned = await db.query(`select campus_id from public.users where id = $1`, [USER])
check('verification sets campus from the email domain when campus is empty', assigned.rows[0].campus_id === CAMPUS, JSON.stringify(assigned.rows[0]))

const kept = await db.query(`select campus_id from public.users where id = $1`, [OLD])
check('an existing campus is not rewritten', kept.rows[0].campus_id === CAMPUS)

const backfilled = await db.query(`select campus_id from public.users where id = $1`, [OTHER])
check('a verified user with an empty campus is backfilled from the email domain', backfilled.rows[0].campus_id === CAMPUS, JSON.stringify(backfilled.rows[0]))

await db.exec('set role authenticated')
await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [USER])
let campusWrite = null
try { await db.query(`update public.users set campus_id = null where id = $1`, [USER]) } catch (e) { campusWrite = e }
await db.exec('reset role')
check('a client cannot update campus_id', campusWrite && /permission denied/i.test(campusWrite.message), campusWrite?.message)

for (let i = 0; i < 30; i++) {
  await db.query(`insert into public.messages (sender_id, recipient_id, content) values ($1, $2, 'bot')`, [USER, OTHER])
}
let limited = null
try {
  await db.query(`insert into public.messages (sender_id, recipient_id, content) values ($1, $2, 'bot')`, [USER, OTHER])
} catch (e) { limited = e }
check('the 31st message in an hour is rate limited', limited && /RATE_LIMITED/.test(limited.message), limited?.message)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
