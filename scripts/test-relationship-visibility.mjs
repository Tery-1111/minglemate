// Relationship visibility acceptance tests.
//   node scripts/test-relationship-visibility.mjs

import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

const sql = readFileSync('supabase/sql/production/20261231260000_production_relationship_visibility.sql', 'utf8')
const matchDetail = readFileSync('src/pages/MatchDetail.jsx', 'utf8')
const discover = readFileSync('src/pages/Discover.jsx', 'utf8')
const matches = readFileSync('src/pages/Matches.jsx', 'utf8')
const comparison = readFileSync('src/components/Section2Comparison.jsx', 'utf8')

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`PASS  ${name}`) }
  else { failed += 1; console.log(`FAIL  ${name}\n      ${detail}`) }
}

check('Discover cards request the facial photo only', /photo_type', 'facial'/.test(discover) && !/full_body/.test(discover))
check('Match cards request the facial photo only', /photo_type', 'facial'/.test(matches))
check('Opened match header does not load the full-body photo', !/full_body/.test(matchDetail))
check('Section 2 comparison is the screen that requests the full-body photo', /full_body/.test(comparison))

const db = new PGlite()
const VIEWER = 'aaaaaaaa-0000-4000-8000-000000000001'
const TARGET = 'bbbbbbbb-0000-4000-8000-000000000002'
const TIER1 = 'cccccccc-0000-4000-8000-000000000003'
const TIER2 = 'dddddddd-0000-4000-8000-000000000004'
const FIRST = 'eeeeeeee-0000-4000-8000-000000000005'
const FORCE = 'ffffffff-0000-4000-8000-000000000006'
const MOD = 'aaaaaaaa-0000-4000-8000-000000000011'
const SUPPORT = 'aaaaaaaa-0000-4000-8000-000000000012'
const OWNER = 'd0bf0e6b-c355-4daf-9fb4-982e49366a9f'
const OUTSIDER = 'aaaaaaaa-0000-4000-8000-000000000099'

await db.exec(`
  create role anon; create role authenticated; create role service_role;
  alter role service_role bypassrls;
  create schema auth;
  create schema storage;
  create or replace function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  create or replace function auth.role() returns text language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'authenticated')
  $$;
  create table auth.users (id uuid primary key, email_confirmed_at timestamptz);
  create table public.users (
    id uuid primary key, email text, full_name text, age integer, gender text,
    campus_id uuid, residence_type text, bio text, interests text[] default '{}',
    profile_prompts jsonb default '[]'::jsonb, profile_status text default 'active',
    status text default 'active', section1_complete boolean default true,
    section2_unlocked boolean, looking_for text, phone text, whatsapp_number text,
    share_phone boolean, share_whatsapp boolean, share_social_instagram boolean,
    share_social_x boolean, share_social_tiktok boolean, social_instagram text,
    social_x text, social_tiktok text, created_at timestamptz default now()
  );
  create table public.campuses (id uuid primary key, name text);
  create table public.photos (
    user_id uuid, photo_url text, photo_type text, display_order integer, hidden boolean default false
  );
  create table public.user_photos (
    user_id uuid, slot_key integer, photo_url text, hidden boolean default false
  );
  create table public.matches (
    id uuid primary key default gen_random_uuid(), user_a_id uuid, user_b_id uuid,
    status text, compatibility_score integer, created_at timestamptz default now()
  );
  create table public.match_history (
    user_id uuid, tier1_match_id uuid, tier2_match_id uuid, week_id text, delivered_at timestamptz
  );
  create table public.conversations (user_a_id uuid, user_b_id uuid, status text);
  create table public.user_blocks (blocker_id uuid, blocked_id uuid, created_at timestamptz default now());
  create table public.section2_responses (
    user_id uuid, question_number integer, answer_text text
  );
  create table public.user_responses (user_id uuid primary key, responses_array text[]);
  create table public.admin_users (user_id uuid primary key, role text);
  create table public.admin_audit_log (
    id uuid primary key default gen_random_uuid(), admin_id uuid, target_user_id uuid,
    category text, details jsonb, action text, target_type text, target_id text,
    before_state jsonb, after_state jsonb, reason text, result text, created_at timestamptz default now()
  );
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  create or replace function public.user_is_restricted(p_user_id uuid) returns boolean
    language sql stable as $$ select false $$;
  create or replace function public.is_section2_partner(a uuid, b uuid) returns boolean
  language sql stable security definer set search_path = public as $$
    select a is not null and b is not null and a <> b
      and (auth.role() is distinct from 'authenticated' or auth.uid() = a or auth.uid() = b)
      and not exists (select 1 from public.user_blocks ub where (ub.blocker_id = a and ub.blocked_id = b) or (ub.blocker_id = b and ub.blocked_id = a))
      and not exists (select 1 from public.conversations c where c.status = 'unmatched' and ((c.user_a_id = a and c.user_b_id = b) or (c.user_a_id = b and c.user_b_id = a)))
      and (
        exists (select 1 from public.match_history mh where (mh.user_id = a and (mh.tier1_match_id = b or mh.tier2_match_id = b)) or (mh.user_id = b and (mh.tier1_match_id = a or mh.tier2_match_id = a)))
        or exists (select 1 from public.matches m where m.status in ('active','matched') and ((m.user_a_id = a and m.user_b_id = b) or (m.user_a_id = b and m.user_b_id = a)))
      );
  $$;
  create or replace function public.admin_jwt_role() returns text language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), '')
  $$;
  create or replace function public.admin_current_role() returns text language sql stable security definer set search_path = public as $$
    select role from public.admin_users where user_id = auth.uid()
  $$;
  create or replace function public.admin_require_permission(p_permission text) returns void
  language plpgsql security definer set search_path = public as $$
  begin
    if not exists (select 1 from public.admin_users where user_id = auth.uid()) then
      raise exception 'Forbidden';
    end if;
  end $$;
  create or replace function public.admin_rate_limit(p_action text, p_limit integer) returns void
    language plpgsql as $$ begin null; end $$;
  create or replace function public.admin_write_audit(
    p_action text, p_target_type text, p_target_id text, p_target_user uuid,
    p_before jsonb, p_after jsonb, p_reason text, p_result text
  ) returns void language plpgsql security definer set search_path = public as $$
  begin
    insert into public.admin_audit_log (admin_id, target_user_id, category, action, reason, result)
    values (auth.uid(), p_target_user, p_action, p_action, p_reason, p_result);
  end $$;

  insert into auth.users (id, email_confirmed_at)
  select id, now() from (values
    ('${VIEWER}'::uuid), ('${TARGET}'::uuid), ('${TIER1}'::uuid), ('${TIER2}'::uuid),
    ('${FIRST}'::uuid), ('${FORCE}'::uuid), ('${MOD}'::uuid), ('${SUPPORT}'::uuid),     ('${OWNER}'::uuid), ('${OUTSIDER}'::uuid)
  ) as ids(id);
  insert into public.users (id, email, full_name, age, gender, campus_id, residence_type, bio, interests, profile_prompts) values
    ('${VIEWER}', 'v@example.com', 'Vera Njeri', 21, 'female', null, 'with_family', 'Viewer bio', array['Art','Film','Chess'], '[]'),
    ('${TARGET}', 't@example.com', 'Brian Otieno', 22, 'male', null, 'campus_hostel', 'Likes hiking', array['Coding','Reading','Music'], '[{"id":"green-flag","answer":"Kindness"}]'),
    ('${TIER1}', 't1@example.com', 'Tier One', 22, 'male', null, 'campus_hostel', 'Tier one bio', array['A','B','C'], '[]'),
    ('${TIER2}', 't2@example.com', 'Tier Two', 22, 'male', null, 'campus_hostel', 'Tier two bio', array['A','B','C'], '[]'),
    ('${FIRST}', 'f@example.com', 'First Connect', 22, 'male', null, 'campus_hostel', 'First bio', array['A','B','C'], '[]'),
    ('${FORCE}', 'fc@example.com', 'Force Connect', 22, 'male', null, 'campus_hostel', 'Force bio', array['A','B','C'], '[]'),
    ('${MOD}', 'm@example.com', 'Mod User', 30, 'female', null, 'other', 'mod', array['A','B','C'], '[]'),
    ('${SUPPORT}', 's@example.com', 'Support User', 30, 'female', null, 'other', 'support', array['A','B','C'], '[]'),
    ('${OWNER}', 'o@example.com', 'Owner User', 30, 'female', null, 'other', 'owner', array['A','B','C'], '[]'),
    ('${OUTSIDER}', 'x@example.com', 'Outsider Male', 23, 'male', null, 'campus_hostel', 'Outsider bio text here', array['A','B','C'], '[]');
  insert into public.photos (user_id, photo_url, photo_type, display_order) values
    ('${TARGET}', 'https://example.com/user-photos/${TARGET}/facial.jpg', 'facial', 1),
    ('${TARGET}', 'https://example.com/user-photos/${TARGET}/full_body.jpg', 'full_body', 2);
  insert into storage.objects (bucket_id, name) values
    ('user-photos', '${TARGET}/facial.jpg'),
    ('user-photos', '${TARGET}/full_body.jpg');
  insert into public.match_history (user_id, tier1_match_id, tier2_match_id, week_id) values
    ('${VIEWER}', '${TIER1}', '${TIER2}', '2026-W1');
  insert into public.matches (user_a_id, user_b_id, status) values
    ('${VIEWER}', '${FIRST}', 'matched'),
    ('${VIEWER}', '${FORCE}', 'matched');
  update public.users set section1_complete = false where id = '${OUTSIDER}';
  insert into public.admin_users (user_id, role) values
    ('${OWNER}', 'super_admin'), ('${MOD}', 'moderator'), ('${SUPPORT}', 'support');
  grant usage on schema public, storage to authenticated, service_role;
  grant select (id, full_name, age, gender, campus_id, residence_type, bio, interests, profile_prompts, profile_status, section1_complete, looking_for, created_at) on public.users to authenticated;
  grant update (bio, residence_type, looking_for, interests, profile_prompts) on public.users to authenticated;
  grant select on public.photos, public.user_photos, public.section2_responses, storage.objects to authenticated;
  alter table public.users enable row level security;
  alter table public.photos enable row level security;
  alter table public.section2_responses enable row level security;
  create policy users_own on public.users for select to authenticated using (auth.uid() = id);
  create policy users_update_own on public.users for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);
`)

// Existing violating bio must be flagged, not rewritten.
await db.query(`update public.users set bio = 'Call me on 0712345678' where id = $1`, [TARGET])

try {
  await db.exec(sql)
  check('SQL applies', true)
} catch (error) {
  check('SQL applies', false, error.message)
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(1)
}
await db.exec(sql)
check('SQL is re-runnable', true)

const kept = await db.query(`select bio, bio_flagged from public.users where id = $1`, [TARGET])
check('violating bio is kept and flagged', kept.rows[0].bio === 'Call me on 0712345678' && kept.rows[0].bio_flagged === true)

async function asUser(id, fn) {
  await db.exec('set role authenticated')
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [id])
  await db.query(`select set_config('request.jwt.claim.role', 'authenticated', false)`)
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: id, role: 'authenticated' })])
  try { return await fn() } finally { await db.exec('reset role') }
}

const discoverRows = await asUser(VIEWER, () => db.query(`select * from public.discover_candidates()`))
check('Discover returns the unmatched target', discoverRows.rows.some(r => r.id === TARGET))
check('Discover returns a first name and not a surname', discoverRows.rows.some(r => r.id === TARGET && r.first_name === 'Brian' && !('full_name' in r)))
check('Discover RPC returns no interests', discoverRows.rows.every(r => !('interests' in r)))

let bioDenied = null
let bioRows = null
try { bioRows = await asUser(VIEWER, () => db.query(`select bio from public.users where id = $1`, [TARGET])) } catch (e) { bioDenied = e }
check('Discover viewer cannot select bio from users', (bioDenied && /permission denied/i.test(bioDenied.message)) || bioRows?.rows?.length === 0, bioDenied?.message || JSON.stringify(bioRows?.rows))

let campusDenied = null
let campusRows = null
try { campusRows = await asUser(VIEWER, () => db.query(`select campus_id, residence_type from public.users where id = $1`, [TARGET])) } catch (e) { campusDenied = e }
check('Discover viewer cannot select campus or residence from users', (campusDenied && /permission denied/i.test(campusDenied.message)) || campusRows?.rows?.length === 0, campusDenied?.message || JSON.stringify(campusRows?.rows))

const otherPublic = await asUser(VIEWER, () => db.query(`select id, campus_id, residence_type, interests, full_name from public.profiles_public where id = $1`, [TARGET]))
check('Discover viewer cannot read another user through profiles_public', otherPublic.rows.length === 0, JSON.stringify(otherPublic.rows))

const otherCampus = await asUser(VIEWER, () => db.query(`select campus_id, residence_type, interests from public.users where id = $1`, [TARGET]))
check('Discover viewer cannot read another user campus, residence, or interests from users', otherCampus.rows.length === 0, JSON.stringify(otherCampus.rows))

const viewed = await asUser(VIEWER, () => db.query(`select public.get_profile_for_viewer($1) as p`, [TARGET]))
const profile = viewed.rows[0].p
const outsiderDiscover = await asUser(VIEWER, () => db.query(`select id from public.discover_candidates()`))
check('an active user outside the current Discover five is not a candidate', !outsiderDiscover.rows.some(r => r.id === OUTSIDER))
const outsiderProfile = await asUser(VIEWER, () => db.query(`select public.get_profile_for_viewer($1) as p`, [OUTSIDER]))
check('a non-connected user outside the current Discover five gets no first name or age', outsiderProfile.rows[0].p == null, JSON.stringify(outsiderProfile.rows[0].p))

check('Discover viewer RPC returns only first name and age',
  profile && profile.first_name === 'Brian' && profile.age === 22 && profile.interests == null && profile.bio == null && profile.profile_prompts == null && profile.campus == null && profile.campus_id == null && profile.residence_type == null,
  JSON.stringify(profile))

const facial = await asUser(VIEWER, () => db.query(`select photo_type from public.photos where user_id = $1`, [TARGET]))
check('Discover viewer can read the facial photo row', facial.rows.some(r => r.photo_type === 'facial'))
check('Discover viewer cannot read the full-body photo row', !facial.rows.some(r => r.photo_type === 'full_body'), JSON.stringify(facial.rows))

const bodyRpc = await asUser(VIEWER, () => db.query(`select public.can_view_user_photo($1, 'full_body') as ok`, [TARGET]))
check('Discover viewer full-body RPC is denied', bodyRpc.rows[0].ok === false)

const storageBody = await asUser(VIEWER, () => db.query(`select public.can_read_profile_photo_object($1) as ok`, [`${TARGET}/full_body.jpg`]))
check('Discover viewer cannot fetch the full-body image via storage check', storageBody.rows[0].ok === false)
const storageFace = await asUser(VIEWER, () => db.query(`select public.can_read_profile_photo_object($1) as ok`, [`${TARGET}/facial.jpg`]))
check('Discover viewer can fetch the facial image via storage check', storageFace.rows[0].ok === true)

async function connectedCanSee(partnerId, label) {
  const row = await asUser(VIEWER, () => db.query(`select public.get_profile_for_viewer($1) as p`, [partnerId]))
  const p = row.rows[0].p
  check(`${label} receives bio, prompts, interests, campus, and residence`,
    p?.relationship === 'connected' && typeof p.bio === 'string' && Array.isArray(p.profile_prompts) && Array.isArray(p.interests) && p.residence_type === 'campus_hostel',
    JSON.stringify(p))
  const photos = await asUser(VIEWER, () => db.query(`select photo_type from public.photos where user_id = $1 order by photo_type`, [partnerId]))
  // Partners in this fixture have no photo rows except TARGET. Check the helper instead.
  const allowed = await asUser(VIEWER, () => db.query(`select public.can_view_user_photo($1, 'full_body') as ok`, [partnerId]))
  check(`${label} can read the full-body photo`, allowed.rows[0].ok === true)
}

await connectedCanSee(TIER1, 'Tier 1')
await connectedCanSee(TIER2, 'Tier 2')
await connectedCanSee(FIRST, 'First Connect')
await connectedCanSee(FORCE, 'Force Connect')

// Give TARGET a clean bio and a Tier-less discover relationship already tested.
// Section 2: viewer has 20, partner has 19.
for (let n = 1; n <= 20; n++) {
  await db.query(`insert into public.section2_responses (user_id, question_number, answer_text) values ($1, $2, 'a')`, [VIEWER, n])
}
for (let n = 1; n <= 19; n++) {
  await db.query(`insert into public.section2_responses (user_id, question_number, answer_text) values ($1, $2, 'b')`, [TIER1, n])
}
const partial = await asUser(VIEWER, () => db.query(`select question_number from public.section2_responses where user_id = $1`, [TIER1]))
check('Section 2 answers stay hidden until both have 20', partial.rows.length === 0, JSON.stringify(partial.rows))
await db.query(`insert into public.section2_responses (user_id, question_number, answer_text) values ($1, 20, 'b')`, [TIER1])
const complete = await asUser(VIEWER, () => db.query(`select question_number from public.section2_responses where user_id = $1`, [TIER1]))
check('Section 2 answers open when both have 20', complete.rows.length === 20, String(complete.rows.length))

await db.query(`insert into public.user_blocks (blocker_id, blocked_id) values ($1, $2)`, [VIEWER, TIER1])
const blockerList = await asUser(VIEWER, () => db.query(`select blocked_id, first_name from public.my_blocked_users()`))
check('the blocker sees the blocked person first name only',
  blockerList.rows.length === 1 && blockerList.rows[0].blocked_id === TIER1 && blockerList.rows[0].first_name === 'Tier' && !('full_name' in blockerList.rows[0]),
  JSON.stringify(blockerList.rows))
const blockedList = await asUser(TIER1, () => db.query(`select blocked_id, first_name from public.my_blocked_users()`))
check('the blocked person gets nothing from the blocker list', blockedList.rows.length === 0, JSON.stringify(blockedList.rows))
const blockedProfile = await asUser(VIEWER, () => db.query(`select public.get_profile_for_viewer($1) as p`, [TIER1]))
check('block hides the connection profile, including campus and residence', blockedProfile.rows[0].p == null)

const shortBio = await db.query(`select public.onboarding_missing_row(u) as missing from public.users u where u.id = $1`, [VIEWER])
check('onboarding requires a trimmed bio of at least 50 characters', (shortBio.rows[0].missing || []).includes('bio'), JSON.stringify(shortBio.rows[0].missing))
await db.query(`update public.users set bio = $1, phone = '0712345678', whatsapp_number = '0712345678', campus_id = null where id = $2`, ['A'.repeat(50), VIEWER])
const longBio = await db.query(`select public.onboarding_missing_row(u) as missing from public.users u where u.id = $1`, [VIEWER])
check('a 50 character bio satisfies the restored onboarding rule', !(longBio.rows[0].missing || []).includes('bio'), JSON.stringify(longBio.rows[0].missing))

await db.query(`update public.users set profile_status = 'active', bio = 'short' where id = $1`, [SUPPORT])
const activeStatus = await asUser(SUPPORT, () => db.query(`select public.onboarding_status() as s`))
check('an already active profile is not sent back to onboarding for a short bio', !(activeStatus.rows[0].s.missing || []).includes('bio'), JSON.stringify(activeStatus.rows[0].s))
const blockedBody = await asUser(TIER1, () => db.query(`select public.can_view_user_photo($1, 'full_body') as ok`, [VIEWER]))
check('block revokes full-body access the other way', blockedBody.rows[0].ok === false)
const blockedDiscover = await asUser(VIEWER, () => db.query(`select id from public.discover_candidates()`))
check('block removes the person from Discover', !blockedDiscover.rows.some(r => r.id === TIER1))
const blockedAnswers = await asUser(VIEWER, () => db.query(`select question_number from public.section2_responses where user_id = $1`, [TIER1]))
check('block revokes Section 2 answers', blockedAnswers.rows.length === 0)

async function adminDetail(id, categories, reason) {
  return asUser(id, () => db.query(
    `select public.admin_user_detail($1, $2, $3) as d`,
    [TARGET, categories, reason]
  ))
}
const modDetail = await adminDetail(MOD, ['profile', 'status'], null)
check('moderator detail omits bio', modDetail.rows[0].d.profile.bio == null, JSON.stringify(modDetail.rows[0].d.profile))
let modBioErr = null
try { await adminDetail(MOD, ['profile', 'bio'], 'review case') } catch (e) { modBioErr = e }
check('moderator cannot request bio', modBioErr && /Forbidden/i.test(modBioErr.message), modBioErr?.message)
let supportBioErr = null
try { await adminDetail(SUPPORT, ['profile', 'bio'], 'review case') } catch (e) { supportBioErr = e }
check('support cannot request bio', supportBioErr && /Forbidden/i.test(supportBioErr.message), supportBioErr?.message)
const ownerDetail = await adminDetail(OWNER, ['profile', 'bio'], 'review flagged bio')
check('super admin receives bio with a reason', ownerDetail.rows[0].d.profile.bio === 'Call me on 0712345678', JSON.stringify(ownerDetail.rows[0].d.profile))
const audit = await db.query(`select action, reason from public.admin_audit_log where action = 'user.detail.bio'`)
check('super admin bio read writes an audit row', audit.rows.some(r => r.reason === 'review flagged bio'))

const badBios = [
  'Call 0712345678',
  'Reach me at +254712345678',
  'My number is 07 12 345 678',
  'email me at brian@example.com',
  'see https://example.com',
  'find me at cool.site.com',
  'I am @brian',
  'whatsapp me',
  'my ig is here',
  'snap me later',
  'tiktok tonight',
  'telegram only',
]
for (const bio of badBios) {
  let err = null
  try {
    await asUser(VIEWER, () => db.query(`update public.users set bio = $1 where id = $2`, [bio, VIEWER]))
  } catch (e) { err = e }
  check(`bio rejected: ${bio}`, err && /bio failed validation/i.test(err.message), err?.message)
}
let goodErr = null
try {
  await asUser(VIEWER, () => db.query(`update public.users set bio = $1 where id = $2`, ['I like long walks and quiet libraries.', VIEWER]))
} catch (e) { goodErr = e }
check('ordinary bio is accepted', !goodErr, goodErr?.message)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
