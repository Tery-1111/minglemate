// Campus stays server-side for client inserts and updates.
//   node scripts/test-campus-server-side.mjs

import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

const prior = readFileSync('supabase/sql/production/20261231270000_production_security_h1_h2_m4_h7.sql', 'utf8')
const sql = readFileSync('supabase/sql/production/20261231290000_production_campus_server_side.sql', 'utf8')

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`PASS  ${name}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? `\n      ${detail}` : ''}`) }
}

const db = new PGlite()
const USER = 'aaaaaaaa-0000-4000-8000-000000000001'
const NEW = 'bbbbbbbb-0000-4000-8000-000000000002'
const CAMPUS = 'cccccccc-0000-4000-8000-000000000003'
const OTHER_CAMPUS = 'dddddddd-0000-4000-8000-000000000004'

await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth;
  create schema storage;
  create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
  create table public.campuses (id uuid primary key, name text, email_domain text);
  create table public.users (id uuid primary key, email text, campus_id uuid);
  create table public.messages (
    id uuid primary key default gen_random_uuid(),
    sender_id uuid, recipient_id uuid, content text, sent_at timestamptz default now()
  );
  create table storage.buckets (id text primary key, file_size_limit bigint, allowed_mime_types text[]);
  insert into storage.buckets (id) values ('user-photos'), ('profile_photos');
  insert into public.campuses (id, name, email_domain) values
    ('${CAMPUS}', 'Test Campus', 'campus.edu'),
    ('${OTHER_CAMPUS}', 'Other Campus', 'other.edu');
  insert into auth.users (id, email, email_confirmed_at) values
    ('${USER}', 'student@campus.edu', now()),
    ('${NEW}', 'new@campus.edu', now());
  insert into public.users (id, email, campus_id) values
    ('${USER}', 'student@campus.edu', '${CAMPUS}');
  grant usage on schema public to authenticated;
  grant select, insert, update on public.users to authenticated;
`)

await db.exec(prior)
await db.exec(sql)
await db.exec(sql)
check('campus server-side SQL applies and re-applies', true)

await db.exec('set role authenticated')
await db.query(`update public.users set campus_id = $1 where id = $2`, [OTHER_CAMPUS, USER])
await db.exec('reset role')
const kept = await db.query(`select campus_id from public.users where id = $1`, [USER])
check('a client campus update is ignored and the stored campus stays', kept.rows[0].campus_id === CAMPUS, JSON.stringify(kept.rows[0]))

await db.exec('set role authenticated')
await db.query(`insert into public.users (id, email, campus_id) values ($1, 'new@campus.edu', $2)`, [NEW, OTHER_CAMPUS])
await db.exec('reset role')
const inserted = await db.query(`select campus_id from public.users where id = $1`, [NEW])
check('a client insert gets campus from the verified email, not the submitted campus', inserted.rows[0].campus_id === CAMPUS, JSON.stringify(inserted.rows[0]))

await db.query(`update public.users set campus_id = $1 where id = $2`, [OTHER_CAMPUS, USER])
const serverWrite = await db.query(`select campus_id from public.users where id = $1`, [USER])
check('a server-side campus update is not rewritten by the client trigger', serverWrite.rows[0].campus_id === OTHER_CAMPUS, JSON.stringify(serverWrite.rows[0]))

await db.close()
console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
