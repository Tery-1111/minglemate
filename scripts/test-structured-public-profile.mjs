// Other users cannot read bio or prompt answers.
//   node scripts/test-structured-public-profile.mjs

import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

const sql = readFileSync('supabase/sql/production/20261231190000_production_structured_public_profile.sql', 'utf8')
const matchDetail = readFileSync('src/pages/MatchDetail.jsx', 'utf8')
const profileSetup = readFileSync('src/pages/ProfileSetup.jsx', 'utf8')

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`PASS  ${name}`) }
  else { failed += 1; console.log(`FAIL  ${name}\n      ${detail}`) }
}

check('MatchDetail does not select bio', !/age, bio, interests/.test(matchDetail))
check('ProfileSetup again requires and writes the onboarding bio', /bio: form\.bio\.trim\(\)/.test(profileSetup) && /name="bio"/.test(profileSetup) && /at least 50 characters/.test(profileSetup))

const db = new PGlite()
const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'bbbbbbbb-0000-4000-8000-000000000002'

await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth;
  create table auth.users (id uuid primary key, email_confirmed_at timestamptz);
  create or replace function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  create table public.users (
    id uuid primary key, full_name text, age integer, gender text, bio text,
    interests text[] default '{}', campus_id uuid, residence_type text, looking_for text,
    profile_prompts jsonb default '[]'::jsonb, profile_status text default 'active',
    section1_complete boolean default true, phone text, whatsapp_number text,
    created_at timestamptz default now()
  );
  create table public.photos (user_id uuid, photo_type text, photo_url text);
  create table public.reports (id uuid primary key default gen_random_uuid(), reason text);
  create view public.profiles_public as
    select id, full_name, age, gender, bio, interests, campus_id, residence_type,
           profile_status, section1_complete, created_at
    from public.users;
  grant usage on schema public to authenticated;
  grant select (id, full_name, age, gender, bio, interests, campus_id, residence_type, looking_for, profile_prompts, profile_status, section1_complete, created_at) on public.users to authenticated;
  grant update (full_name, bio, looking_for) on public.users to authenticated;
  grant select on public.profiles_public to authenticated;
  grant select, insert on public.reports to authenticated;
  alter table public.users enable row level security;
  create policy "Allow public read access for active profiles" on public.users
    for select to public
    using ((profile_status = 'active') or (auth.uid() = id));
  create policy users_update_own on public.users for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);
  insert into auth.users values ('${A}', now()), ('${B}', now());
  insert into public.users (id, full_name, age, gender, bio, interests, residence_type, phone, whatsapp_number, profile_prompts)
  values
    ('${A}', 'Alice Njeri', 21, 'female', 'Private bio text', array['Coding','Reading','Music'], 'campus_hostel', '0700000001', '0700000001', '[{"id":"green-flag","answer":"secret"}]'),
    ('${B}', 'Brian Otieno', 22, 'male', 'Other bio', array['Art','Film','Chess'], 'with_family', '0700000002', '0700000002', '[]');
`)

try {
  await db.exec(sql)
  check('SQL applies', true)
} catch (error) {
  check('SQL applies', false, error.message)
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(1)
}

const kept = await db.query(`select bio from public.users where id = $1`, [A])
check('existing bio is kept', kept.rows[0].bio === 'Private bio text')

const cols = await db.query(`select column_name from information_schema.columns where table_name = 'profiles_public'`)
check('profiles_public no longer exposes bio', !cols.rows.some(r => r.column_name === 'bio'))
check('profiles_public keeps structured residence_type', cols.rows.some(r => r.column_name === 'residence_type'))

async function asUser(id, fn) {
  await db.exec('set role authenticated')
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [id])
  await db.query(`select set_config('request.jwt.claim.role', 'authenticated', false)`)
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: id, role: 'authenticated' })])
  try { return await fn() } finally { await db.exec('reset role') }
}

let bioErr = null
try { await asUser(B, () => db.query(`select bio from public.users where id = $1`, [A])) } catch (e) { bioErr = e }
check('another user cannot select bio', bioErr && /permission denied/i.test(bioErr.message), bioErr?.message)

let promptErr = null
try { await asUser(B, () => db.query(`select profile_prompts from public.users where id = $1`, [A])) } catch (e) { promptErr = e }
check('another user cannot select profile_prompts', promptErr && /permission denied/i.test(promptErr.message), promptErr?.message)

const visible = await asUser(B, () => db.query(`select full_name from public.users where id = $1`, [A]))
check('another user can still read a non-private active profile column', visible.rows[0]?.full_name === 'Alice Njeri')

let writeErr = null
try { await asUser(A, () => db.query(`update public.users set bio = 'new public bio' where id = $1`, [A])) } catch (e) { writeErr = e }
check('client cannot write a new bio', writeErr && /permission denied|private/i.test(writeErr.message), writeErr?.message)

let nameErr = null
try { await asUser(A, () => db.query(`update public.users set full_name = 'Alice @x' where id = $1`, [A])) } catch (e) { nameErr = e }
check('name with a handle is rejected', nameErr && /full_name/i.test(nameErr.message), nameErr?.message)

let reportErr = null
try { await asUser(B, () => db.query(`select reason from public.reports`)) } catch (e) { reportErr = e }
check('users cannot read report text', reportErr && /permission denied/i.test(reportErr.message), reportErr?.message)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
