// Source and database checks for audit items M1, M2, M3, L1, L3.
//   node scripts/test-security-audit-items.mjs

import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

const files = {
  notify: readFileSync('supabase/functions/send-notification/index.ts', 'utf8'),
  pay: readFileSync('supabase/functions/initiate-payment/index.ts', 'utf8'),
  match: readFileSync('supabase/functions/match-generator/index.ts', 'utf8'),
  deletion: readFileSync('supabase/functions/request-account-deletion/index.ts', 'utf8'),
  admin: readFileSync('supabase/functions/check-admin/index.ts', 'utf8'),
  webhook: readFileSync('supabase/functions/intasend-webhook/index.ts', 'utf8'),
  signup: readFileSync('src/pages/Signup.jsx', 'utf8'),
  settings: readFileSync('src/pages/Settings.jsx', 'utf8'),
  photos: readFileSync('src/pages/Photos.jsx', 'utf8'),
  photoUpload: readFileSync('src/pages/PhotoUpload.jsx', 'utf8'),
  terms: readFileSync('src/lib/terms.js', 'utf8'),
  sql: readFileSync('supabase/sql/production/20261231280000_production_terms_acceptance.sql', 'utf8'),
  dependabot: readFileSync('.github/dependabot.yml', 'utf8'),
}

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`PASS  ${name}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? `\n      ${detail}` : ''}`) }
}

const origins = [
  'https://minglemate.vercel.app',
  'https://minglemate-ax7f.vercel.app',
  'http://localhost:5173',
  'http://localhost:3000',
]
for (const [name, src] of Object.entries({
  'send-notification': files.notify,
  'initiate-payment': files.pay,
  'match-generator': files.match,
  'request-account-deletion': files.deletion,
  'check-admin': files.admin,
  'intasend-webhook': files.webhook,
})) {
  check(`${name} lists the four allow-listed origins`, origins.every((origin) => src.includes(`'${origin}'`)))
  check(`${name} does not fall back to the first origin`, !src.includes('ALLOWED_ORIGINS[0]'))
  check(`${name} does not allow every origin`, !src.includes("'Access-Control-Allow-Origin': '*'"))
  check(`${name} rejects an unknown Origin`, /Origin not allowed/.test(src) && /status: 403/.test(src))
}

check('send-notification catch does not return error.message',
  !/error: error\.message/.test(files.notify) && /Something went wrong/.test(files.notify))
check('initiate-payment catch does not return the raw error',
  !/error instanceof Error \? error\.message/.test(files.pay))
check('match-generator does not return database error messages',
  !/json\(req, \{ error: usersError\.message \}/.test(files.match)
  && !/json\(req, \{ error: responsesError\.message \}/.test(files.match))
check('photo upload pages do not show storage error text',
  !/setError\(err\.message/.test(files.photos) && !/setError\(uploadError\.message\)/.test(files.photoUpload))

check('signup sends terms acceptance metadata',
  /terms_accepted: true/.test(files.signup) && /TERMS_VERSION/.test(files.signup))
check('terms version matches the SQL constant',
  files.terms.includes("TERMS_VERSION = 'unversioned'") && files.sql.includes("version = 'unversioned'"))
check('production SQL does not backfill existing users',
  !/update public\.users[\s\S]*terms_accepted_at/i.test(files.sql))

check('Settings signs out of all devices with the global scope',
  /Sign out of all devices/.test(files.settings) && /signOut\(\{ scope: 'global' \}\)/.test(files.settings))
check('Settings still has the existing Log out action',
  /await supabase\.auth\.signOut\(\)/.test(files.settings))

check('Dependabot covers npm and github-actions weekly',
  /package-ecosystem: npm/.test(files.dependabot)
  && /package-ecosystem: github-actions/.test(files.dependabot)
  && (files.dependabot.match(/interval: weekly/g) || []).length === 2)

const db = new PGlite()
await db.exec(`
  create role anon; create role authenticated;
  create schema auth;
  create table auth.users (
    id uuid primary key,
    email text,
    raw_user_meta_data jsonb
  );
  create table public.users (
    id uuid primary key,
    email text,
    section2_unlocked boolean,
    section2_free_expires_at timestamptz,
    terms_accepted_at timestamptz,
    terms_version text
  );
  create function public.set_entitlement_context(text, text, text, text)
  returns void language sql as $$ select $$;
`)

const existing = 'aaaaaaaa-0000-4000-8000-000000000001'
await db.query(
  `insert into public.users (id, email, terms_accepted_at, terms_version) values ($1, 'old@example.com', null, null)`,
  [existing],
)

try {
  await db.exec(files.sql)
  await db.exec(files.sql)
  check('terms SQL applies and re-applies', true)
} catch (error) {
  check('terms SQL applies and re-applies', false, error.message)
}

await db.exec(`
  drop trigger if exists on_auth_user_created on auth.users;
  create trigger on_auth_user_created
    after insert on auth.users
    for each row execute function public.handle_new_user();
`)

const accepted = 'bbbbbbbb-0000-4000-8000-000000000002'
const skipped = 'cccccccc-0000-4000-8000-000000000003'
await db.query(
  `insert into auth.users (id, email, raw_user_meta_data) values ($1, 'new@example.com', $2::jsonb)`,
  [accepted, JSON.stringify({ terms_accepted: true, terms_version: 'unversioned' })],
)
await db.query(
  `insert into auth.users (id, email, raw_user_meta_data) values ($1, 'google@example.com', '{}'::jsonb)`,
  [skipped],
)
await db.query(
  `insert into auth.users (id, email, raw_user_meta_data) values ($1, 'old@example.com', $2::jsonb)`,
  [existing, JSON.stringify({ terms_accepted: true, terms_version: 'unversioned' })],
)

const rows = await db.query(`select id, terms_accepted_at, terms_version from public.users order by email`)
const byId = Object.fromEntries(rows.rows.map((row) => [row.id, row]))
check('email signup with acceptance stores timestamp and version',
  byId[accepted]?.terms_accepted_at && byId[accepted]?.terms_version === 'unversioned',
  JSON.stringify(byId[accepted]))
check('signup without acceptance metadata stays unrecorded',
  byId[skipped]?.terms_accepted_at == null && byId[skipped]?.terms_version == null,
  JSON.stringify(byId[skipped]))
check('existing user is not backfilled as accepted',
  byId[existing]?.terms_accepted_at == null && byId[existing]?.terms_version == null,
  JSON.stringify(byId[existing]))

await db.close()
console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
