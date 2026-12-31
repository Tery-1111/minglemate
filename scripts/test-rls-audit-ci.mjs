// CI-runnable RLS audit. Reuses supabase/sql/audit_rls.sql as a read-only
// checklist and applies the existing RLS closure migration in PGlite.
//
//   node scripts/test-rls-audit-ci.mjs
//
// scripts/verify-rls-closure.mjs still needs a local Supabase stack and is
// not run here. This script checks the same four tables' closure rules
// without hosted credentials.

import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

const audit = readFileSync('supabase/sql/audit_rls.sql', 'utf8')
const closure = readFileSync('supabase/migrations/20261015120000_rls_closure_precondition_tables.sql', 'utf8')
const ci = readFileSync('.github/workflows/ci.yml', 'utf8')

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`PASS  ${name}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? `\n      ${detail}` : ''}`) }
}

const auditCode = audit.replace(/--[^\n]*/g, '')
check('audit_rls.sql is read-only', !/\b(insert|update|delete|drop|alter|truncate|grant|revoke)\b/i.test(auditCode))
check('CI runs the RLS audit script', /test:rls-audit/.test(ci))
check('CI runs relationship visibility tests', /test:relationship-visibility/.test(ci))
check('CI runs admin phase 0 security tests', /test:admin-phase0/.test(ci))
check('CI runs users update hardening tests', /test:users-update/.test(ci))

const db = new PGlite()
await db.exec(`
  create role anon;
  create role authenticated;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create table public.photos (id uuid primary key, user_id uuid, photo_url text);
  create table public.notifications (id uuid primary key, user_id uuid);
  create table public.token_purchases (id uuid primary key, user_id uuid);
  create table public.campuses (id uuid primary key, name text);
  create policy "System can insert notifications" on public.notifications for insert with check (true);
  alter table public.notifications disable row level security;
`)

try {
  await db.exec(closure)
  check('RLS closure migration applies', true)
} catch (error) {
  check('RLS closure migration applies', false, error.message)
}

const rls = await db.query(`
  select tablename, rowsecurity
  from pg_tables
  where schemaname = 'public'
    and tablename in ('photos', 'notifications', 'token_purchases', 'campuses')
  order by tablename
`)
check('audit query: the four precondition tables have RLS enabled',
  rls.rows.length === 4 && rls.rows.every((row) => row.rowsecurity === true),
  JSON.stringify(rls.rows))

const policies = await db.query(`
  select tablename, policyname
  from pg_policies
  where schemaname = 'public'
    and tablename in ('photos', 'notifications', 'token_purchases', 'campuses')
  order by tablename, policyname
`)
const names = policies.rows.map((row) => `${row.tablename}:${row.policyname}`)
check('photos keep authenticated read and owner writes',
  names.includes('photos:photos_select_authenticated')
  && names.includes('photos:photos_insert_own')
  && names.includes('photos:photos_update_own')
  && names.includes('photos:photos_delete_own'))
check('notifications are readable only by the owner policy',
  names.includes('notifications:notifications_select_own')
  && !names.includes('notifications:System can insert notifications'))
check('token_purchases have no client policy',
  !policies.rows.some((row) => row.tablename === 'token_purchases'))
check('campuses are readable by authenticated users',
  names.includes('campuses:campuses_select_authenticated'))

await db.exec(`
  create table public.messages (id uuid primary key, sender_id uuid, recipient_id uuid, content text);
  alter table public.messages enable row level security;
  create policy "Users can read own messages" on public.messages
    for select to authenticated
    using (auth.uid() = sender_id or auth.uid() = recipient_id);
  grant select on public.messages to authenticated;
  insert into public.messages (id, sender_id, recipient_id, content) values
    ('11111111-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002', 'hello');
`)
await db.exec(`set role authenticated`)
await db.query(`select set_config('request.jwt.claim.sub', 'cccccccc-0000-4000-8000-000000000003', false)`)
const outsider = await db.query(`select id from public.messages`)
check('an outsider cannot read another user message', outsider.rows.length === 0, JSON.stringify(outsider.rows))
await db.query(`select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-4000-8000-000000000001', false)`)
const participant = await db.query(`select id from public.messages`)
check('a participant can read their own message', participant.rows.length === 1, JSON.stringify(participant.rows))
await db.exec('reset role')

await db.exec(`
  create table public.users (id uuid primary key, full_name text);
  alter table public.users enable row level security;
  create policy "Users can read own profile" on public.users
    for select to authenticated using (auth.uid() = id);
  grant select on public.users to authenticated;
  insert into public.users (id, full_name) values
    ('aaaaaaaa-0000-4000-8000-000000000001', 'Owner'),
    ('bbbbbbbb-0000-4000-8000-000000000002', 'Other');
  create schema storage;
  create table storage.objects (id uuid primary key, bucket_id text, name text);
  alter table storage.objects enable row level security;
  create policy "user_photos_owner_select" on storage.objects
    for select to authenticated
    using (bucket_id = 'user-photos' and split_part(name, '/', 1) = auth.uid()::text);
  create policy "user_photos_owner_delete" on storage.objects
    for delete to authenticated
    using (bucket_id = 'user-photos' and split_part(name, '/', 1) = auth.uid()::text);
  grant usage on schema storage to authenticated;
  grant select, delete on storage.objects to authenticated;
  insert into storage.objects (id, bucket_id, name) values
    ('11111111-0000-4000-8000-000000000011', 'user-photos', 'aaaaaaaa-0000-4000-8000-000000000001/facial.jpg'),
    ('11111111-0000-4000-8000-000000000012', 'user-photos', 'bbbbbbbb-0000-4000-8000-000000000002/facial.jpg');
`)
await db.exec('set role authenticated')
await db.query(`select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-4000-8000-000000000001', false)`)
const otherProfile = await db.query(`select id from public.users where id = 'bbbbbbbb-0000-4000-8000-000000000002'`)
check('a user cannot read another users row', otherProfile.rows.length === 0, JSON.stringify(otherProfile.rows))
await db.query(`delete from storage.objects where name like 'bbbbbbbb%'`)
await db.exec('reset role')
const remaining = await db.query(`select name from storage.objects order by name`)
check('a user cannot delete another users storage folder', remaining.rows.length === 2, JSON.stringify(remaining.rows))

await db.exec('set role authenticated')
await db.query(`select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-4000-8000-000000000001', false)`)
await db.query(`delete from storage.objects where name like 'aaaaaaaa%'`)
await db.exec('reset role')
const afterOwnDelete = await db.query(`select name from storage.objects`)
check('a user can delete only their own storage folder', afterOwnDelete.rows.length === 1 && afterOwnDelete.rows[0].name.startsWith('bbbbbbbb'), JSON.stringify(afterOwnDelete.rows))

let anonError = null
try {
  await db.exec('set role anon')
  await db.query(`select name from storage.objects`)
} catch (error) { anonError = error }
await db.exec('reset role')
check('a signed-out caller cannot read storage objects', Boolean(anonError), anonError ? '' : 'anon read succeeded')

await db.close()
console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
