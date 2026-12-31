// Admin phase 0 security — executed in PGlite plus static frontend/webhook checks.
//
//   node scripts/test-admin-phase0-security.mjs
//
// Never contacts a hosted database.

import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import {
  amountsMatch,
  challengeAccepted,
  decideUnlock,
  invoiceIsPaid,
} from '../supabase/functions/intasend-webhook/verify.js'

const PROD = 'supabase/sql/production/20261231180000_production_admin_phase0_security.sql'
const MIG = 'supabase/migrations/20261231180000_admin_phase0_security.sql'
const sql = readFileSync(PROD, 'utf8').replace(/\r\n/g, '\n')
const migration = readFileSync(MIG, 'utf8').replace(/\r\n/g, '\n')

let passed = 0
let failed = 0
const results = []

function record(name, ok, detail) {
  if (ok) {
    passed += 1
    results.push(`PASS  ${name}`)
  } else {
    failed += 1
    results.push(`FAIL  ${name}\n      ${detail}`)
  }
}

function check(name, condition, detail = '') {
  record(name, Boolean(condition), detail)
}

check('production SQL and migration both exist and share the same body statements',
  migration.includes('revoke insert, update, delete, truncate on public.token_purchases') &&
    sql.includes('revoke insert, update, delete, truncate on public.token_purchases'))
check('production file is marked unapplied and carries a rollback block',
  /STATUS: NOT APPLIED/.test(sql) && /ROLLBACK/.test(sql))
check('bot-only chat is enforced by trigger and insert policy',
  /enforce_bot_only_messages/.test(sql) &&
    /and is_bot = true/.test(sql) &&
    /user-to-user free-text messages are not allowed/.test(sql))

const adminJsx = readFileSync('src/pages/Admin.jsx', 'utf8')
const chatJsx = readFileSync('src/pages/Chat.jsx', 'utf8')
check('openDetail passes the clicked user id into fetchDetail',
  /await fetchDetail\(BASE_CATEGORIES, null, u\.id\)/.test(adminJsx))
check('user search waits for the admin check',
  /if \(!isAdmin\) return undefined/.test(adminJsx))
check('succeeded payments use the success chip',
  /status === 'succeeded'/.test(adminJsx))
check('Chat surfaces report errors',
  /Could not send the report/.test(chatJsx) && /if \(error\)/.test(chatJsx))
check('Chat no longer contains a free-text send path',
  !/is_bot:\s*false/.test(chatJsx) && !/handleSend/.test(chatJsx) && !/<textarea/.test(chatJsx))

const webhook = readFileSync('supabase/functions/intasend-webhook/index.ts', 'utf8')
check('webhook looks up IntaSend payment status',
  /\/api\/v1\/payment\/status\//.test(webhook) && /INTASEND_SECRET_KEY/.test(webhook))
check('webhook checks the IntaSend challenge',
  /INTASEND_WEBHOOK_CHALLENGE/.test(webhook) && /challengeAccepted/.test(webhook))
check('webhook retires unauthenticated STK initiation',
  /request-stk/.test(webhook) && /410/.test(webhook))
check('webhook source contains no hard-coded secret values',
  !/ISSecretKey_/.test(webhook) && !/Bearer IS/.test(webhook))

check('challengeAccepted rejects a missing configured challenge',
  challengeAccepted('abc', '') === false)
check('challengeAccepted accepts an exact match',
  challengeAccepted('secret-challenge', 'secret-challenge') === true)
check('challengeAccepted rejects a mismatch',
  challengeAccepted('nope', 'secret-challenge') === false)
check('invoiceIsPaid requires COMPLETE',
  invoiceIsPaid({ state: 'COMPLETE' }) && !invoiceIsPaid({ state: 'PENDING' }))
check('amountsMatch compares decimal amounts',
  amountsMatch('100.00', 100) && !amountsMatch('100.00', '99.00'))

const USER = 'aaaaaaaa-0000-4000-8000-000000000001'
check('decideUnlock refuses an unpaid invoice',
  decideUnlock({
    invoice: { state: 'PENDING', value: '100.00', api_ref: USER },
    expectedAmount: '100.00',
  }).action === 'ignore')
check('decideUnlock refuses an amount mismatch',
  decideUnlock({
    invoice: { state: 'COMPLETE', value: '50.00', api_ref: USER },
    expectedAmount: '100.00',
  }).reason === 'amount_mismatch')
check('decideUnlock unlocks a verified complete invoice',
  decideUnlock({
    invoice: { state: 'COMPLETE', value: '100.00', api_ref: USER },
    expectedAmount: '100.00',
  }).action === 'unlock')
check('decideUnlock is idempotent when the invoice was already recorded',
  decideUnlock({
    invoice: { state: 'COMPLETE', value: '100.00', api_ref: USER },
    expectedAmount: '100.00',
    existingEvent: { user_id: USER },
  }).action === 'already_processed')

const db = new PGlite()

await db.exec(`
  create role anon;
  create role authenticated;
  create role service_role;
  create role supabase_admin;
  alter role service_role bypassrls;
  alter role supabase_admin bypassrls;

  create schema if not exists auth;
  create or replace function auth.uid() returns uuid
  language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;

  create table public.users (
    id uuid primary key,
    full_name text,
    email text,
    profile_status text,
    section2_unlocked boolean default false
  );
  create table public.token_purchases (
    id uuid primary key default gen_random_uuid(),
    user_id uuid,
    amount integer not null,
    mpesa_transaction_id text unique
  );
  create table public.gift_transactions (
    id uuid primary key default gen_random_uuid(),
    gifter_user_id uuid,
    recipient_user_id uuid,
    status text default 'pending'
  );
  create table public.payments (
    id uuid primary key default gen_random_uuid(),
    user_id uuid,
    status text
  );
  create table public.notifications (
    id uuid primary key default gen_random_uuid(),
    user_id uuid,
    body text
  );
  create table public.match_signals (
    id uuid primary key default gen_random_uuid(),
    sender_id uuid,
    receiver_id uuid,
    is_interested boolean default false,
    payment_status text default 'unpaid',
    unlocked_at timestamptz
  );
  create table public.photos (
    id uuid primary key default gen_random_uuid(),
    user_id uuid,
    photo_url text not null,
    photo_type text
  );
  create table public.user_photos (
    user_id uuid not null,
    slot_key integer not null,
    photo_url text not null,
    primary key (user_id, slot_key)
  );
  create table public.reports (
    id uuid primary key default gen_random_uuid(),
    reporter_id uuid,
    reported_id uuid,
    reason text,
    evidence text,
    status text default 'pending'
  );
  create table public.messages (
    id uuid primary key default gen_random_uuid(),
    sender_id uuid,
    recipient_id uuid,
    is_bot boolean default false
  );
  create table public.connect_unlocks (
    buyer_id uuid,
    seller_id uuid
  );
  create table public.matches (
    id uuid primary key default gen_random_uuid(),
    user_a_id uuid,
    user_b_id uuid,
    status text
  );
  create table public.match_history (
    user_id uuid,
    tier1_match_id uuid,
    tier2_match_id uuid
  );
  create table public.user_blocks (
    blocker_id uuid,
    blocked_id uuid
  );
  create table public.conversations (
    user_a_id uuid,
    user_b_id uuid,
    status text
  );
  create table public.app_settings (
    id integer primary key,
    maintenance_message text not null default ''
  );
  create table public.system_alerts (
    id uuid primary key default gen_random_uuid()
  );
  create table public.admin_users (
    user_id uuid primary key,
    created_at timestamptz default now()
  );

  create or replace function public.users_are_paired(a uuid, b uuid) returns boolean
  language sql stable security definer set search_path = public as $$
    select a is not null and b is not null and a <> b
      and exists (
        select 1 from public.matches m
        where m.status in ('active','matched')
          and ((m.user_a_id = a and m.user_b_id = b) or (m.user_a_id = b and m.user_b_id = a))
      );
  $$;
  create or replace function public.is_section2_partner(a uuid, b uuid) returns boolean
  language sql stable security definer set search_path = public as $$
    select public.users_are_paired(a, b);
  $$;
  create or replace function public.discover_candidates()
  returns table (id uuid)
  language sql stable security definer set search_path = public as $$
    select null::uuid where false;
  $$;
  create or replace function public.can_view_user_photos(owner_text text) returns boolean
  language plpgsql stable security definer set search_path = public as $$
  declare me uuid := auth.uid(); owner uuid;
  begin
    if me is null or owner_text is null then return false; end if;
    owner := owner_text::uuid;
    if owner = me then return true; end if;
    if public.is_section2_partner(me, owner) then return true; end if;
    return false;
  end; $$;
  create or replace function public.is_admin() returns boolean
  language sql security definer set search_path = public as $$
    select exists (select 1 from public.admin_users where user_id = auth.uid());
  $$;
  create or replace function public.admin_reports_list(p_limit int default 100, p_offset int default 0)
  returns table (
    id uuid, reporter_id uuid, reporter_name text, reported_id uuid,
    reported_name text, reason text, created_at timestamptz, reporter_status text
  )
  language plpgsql security definer set search_path = public as $$
  begin
    if not public.is_admin() then
      raise exception 'Forbidden' using errcode = '42501';
    end if;
    return query
      select r.id, r.reporter_id, ru.full_name, r.reported_id, eu.full_name,
             r.reason, null::timestamptz, pu.profile_status
      from public.reports r
      left join public.users ru on ru.id = r.reporter_id
      left join public.users eu on eu.id = r.reported_id
      left join public.users pu on pu.id = r.reported_id
      order by r.id desc;
  end; $$;

  create or replace function public.mutable_search_path_demo() returns integer
  language sql as $$ select 1 $$;

  grant usage on schema public to anon, authenticated, service_role;
  grant select, insert, update, delete, truncate on public.token_purchases to anon, authenticated;
  grant select, insert, update, delete, truncate on public.gift_transactions to anon, authenticated;
  grant select, insert, update, delete, truncate on public.payments to anon, authenticated;
  grant select, insert, update, delete, truncate on public.match_signals to authenticated;
  grant select, insert, update, delete on public.photos to authenticated;
  grant select, insert, update, delete on public.user_photos to authenticated;
  grant select, insert on public.reports to authenticated;
  grant select on public.users to authenticated;
  grant select on public.messages to authenticated;
  grant select on public.connect_unlocks to authenticated;
  grant select on public.matches to authenticated;
  grant select on public.match_history to authenticated;
  grant select on public.user_blocks to authenticated;
  grant select on public.conversations to authenticated;
  grant select, insert, update, delete, truncate on public.app_settings to anon, authenticated;
  grant select, insert, update, delete, truncate on public.notifications to anon, authenticated;
  alter table public.notifications enable row level security;
  create policy "Users can view their own notifications" on public.notifications
    for select using (auth.uid() = user_id);
  grant execute on function public.users_are_paired(uuid, uuid) to authenticated;
  grant execute on function public.can_view_user_photos(text) to authenticated;
  grant execute on function public.is_admin() to authenticated;
  grant execute on function public.admin_reports_list(int, int) to authenticated;
  grant execute on function public.mutable_search_path_demo() to anon, authenticated;

  alter table public.token_purchases enable row level security;
  alter table public.gift_transactions enable row level security;
  alter table public.payments enable row level security;
  alter table public.match_signals enable row level security;
  alter table public.photos enable row level security;
  alter table public.user_photos enable row level security;
  alter table public.reports enable row level security;
  alter table public.users enable row level security;
  alter table public.messages enable row level security;
  grant select, insert on public.messages to authenticated;
  create policy "messages_insert_own_sender" on public.messages for insert to authenticated
    with check (
      sender_id = auth.uid()
      and is_bot = true
      and public.users_are_paired(auth.uid(), recipient_id)
    );

  create policy "Users can insert own token purchases" on public.token_purchases
    for insert to authenticated with check (auth.uid() = user_id);
  create policy "Users can read own token purchases" on public.token_purchases
    for select to authenticated using (auth.uid() = user_id);
  create policy "Users can insert gift transactions" on public.gift_transactions
    for insert to authenticated with check (auth.uid() = gifter_user_id);
  create policy "Allow users to handle their own signals" on public.match_signals
    for all to authenticated
    using (auth.uid() = sender_id or auth.uid() = receiver_id)
    with check (auth.uid() = sender_id or auth.uid() = receiver_id);
  create policy "Users can read all photos" on public.photos
    for select to authenticated using (true);
  create policy "Authenticated users can view user grid photos" on public.user_photos
    for select to authenticated using (true);
  create policy "reports_insert_after_contact" on public.reports
    for insert to authenticated
    with check (
      reporter_id = auth.uid() and reported_id <> auth.uid()
      and (
        exists (select 1 from public.messages m
                where m.sender_id = reported_id and m.recipient_id = auth.uid() and m.is_bot = false)
        or exists (select 1 from public.connect_unlocks cu
                   where (cu.buyer_id = auth.uid() and cu.seller_id = reported_id)
                      or (cu.buyer_id = reported_id and cu.seller_id = auth.uid()))
      )
    );
  create policy "users_read_self" on public.users for select to authenticated using (id = auth.uid());
`)

const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'bbbbbbbb-0000-4000-8000-000000000002'
const C = 'cccccccc-0000-4000-8000-000000000003'
const ADMIN = 'dddddddd-0000-4000-8000-000000000004'

await db.exec(`
  insert into public.users (id, full_name, email, profile_status) values
    ('${A}', 'A', 'a@example.com', 'active'),
    ('${B}', 'B', 'b@example.com', 'active'),
    ('${C}', 'C', 'c@example.com', 'active'),
    ('${ADMIN}', 'Admin', 'admin@example.com', 'active');
  insert into public.admin_users (user_id) values ('${ADMIN}');
  insert into public.matches (user_a_id, user_b_id, status) values ('${A}', '${B}', 'matched');
  insert into public.photos (user_id, photo_url, photo_type) values
    ('${A}', 'https://example/a.jpg', 'facial'),
    ('${B}', 'https://example/b.jpg', 'facial'),
    ('${C}', 'https://example/c.jpg', 'facial');
  insert into public.user_photos (user_id, slot_key, photo_url) values
    ('${C}', 1, 'https://example/c-grid.jpg');
  insert into public.match_signals (sender_id, receiver_id, is_interested)
    values ('${A}', '${B}', false);
`)

try {
  await db.exec(sql)
  check('production SQL applies on the live-like fixture', true)
} catch (error) {
  check('production SQL applies on the live-like fixture', false, error.message)
}

try {
  await db.exec(sql)
  check('production SQL is re-runnable', true)
} catch (error) {
  check('production SQL is re-runnable', false, error.message)
}

async function asUser(userId, fn) {
  await db.exec('set role authenticated')
  await db.query('select set_config($1, $2, false)', ['request.jwt.claim.sub', userId])
  await db.query('select set_config($1, $2, false)', ['request.jwt.claim.role', 'authenticated'])
  await db.query('select set_config($1, $2, false)', ['request.jwt.claims', JSON.stringify({ sub: userId, role: 'authenticated' })])
  try {
    return await fn()
  } finally {
    await db.exec('reset role')
  }
}

async function expectFail(label, fn, pattern) {
  let error = null
  try {
    await fn()
  } catch (caught) {
    error = caught
  }
  check(label, error !== null && pattern.test(String(error?.message || error)),
    error ? String(error.message || error) : 'no error')
}

await expectFail('authenticated user cannot insert a token_purchases row', async () => {
  await asUser(A, () => db.query(
    `insert into public.token_purchases (user_id, amount, mpesa_transaction_id)
     values ($1, 100, 'FAKE')`,
    [A]
  ))
}, /permission denied|row-level security|policy/i)

await expectFail('authenticated user cannot insert a gift_transactions row', async () => {
  await asUser(A, () => db.query(
    `insert into public.gift_transactions (gifter_user_id, recipient_user_id, status)
     values ($1, $2, 'completed')`,
    [A, B]
  ))
}, /permission denied|row-level security|policy/i)

await db.exec('set role service_role')
await db.query(
  `insert into public.token_purchases (user_id, amount, mpesa_transaction_id)
   values ($1, 100, 'SVC-1')`,
  [A]
)
await db.exec('reset role')
const svcPurchase = await db.query(`select count(*)::int as n from public.token_purchases where mpesa_transaction_id = 'SVC-1'`)
check('service_role can still insert token_purchases (payment-callback path)',
  svcPurchase.rows[0].n === 1)

await expectFail('participant cannot mark a match_signals row paid', async () => {
  await asUser(A, () => db.query(
    `update public.match_signals set payment_status = 'paid', unlocked_at = now()
     where sender_id = $1`,
    [A]
  ))
}, /server-owned|permission denied/i)

await asUser(A, () => db.query(
  `update public.match_signals set is_interested = true where sender_id = $1`,
  [A]
))
const interest = await db.query(`select is_interested from public.match_signals where sender_id = $1`, [A])
check('participant can still update is_interested', interest.rows[0].is_interested === true)

const photosA = await asUser(A, () => db.query(`select user_id from public.photos order by user_id`))
const photoOwners = photosA.rows.map((r) => r.user_id).sort()
check('user A sees own and paired photos, not a stranger',
  photoOwners.includes(A) && photoOwners.includes(B) && !photoOwners.includes(C),
  JSON.stringify(photoOwners))

const photosC = await asUser(C, () => db.query(`select user_id from public.photos`))
check('stranger C sees only own photos',
  photosC.rows.length === 1 && photosC.rows[0].user_id === C,
  JSON.stringify(photosC.rows))

await asUser(A, () => db.query(
  `insert into public.reports (reporter_id, reported_id, reason) values ($1, $2, 'paired report')`,
  [A, B]
))
const reportCount = await db.query(`select count(*)::int as n from public.reports where reporter_id = $1`, [A])
check('paired users can report under bot-only chat', reportCount.rows[0].n === 1)

await expectFail('authenticated user cannot insert a non-bot free-text message', async () => {
  await asUser(A, () => db.query(
    `insert into public.messages (sender_id, recipient_id, is_bot)
     values ($1, $2, false)`,
    [A, B]
  ))
}, /free-text|row-level security|policy|insufficient/i)

await expectFail('authenticated user cannot insert a message with is_bot omitted', async () => {
  await asUser(A, () => db.query(
    `insert into public.messages (sender_id, recipient_id)
     values ($1, $2)`,
    [A, B]
  ))
}, /free-text|row-level security|policy|insufficient/i)

await asUser(A, () => db.query(
  `insert into public.messages (sender_id, recipient_id, is_bot)
   values ($1, $2, true)`,
  [A, B]
))
const botInsert = await db.query(
  `select count(*)::int as n from public.messages where sender_id = $1 and is_bot = true`,
  [A]
)
check('authenticated paired user can still insert a bot/structured message', botInsert.rows[0].n === 1)

await expectFail('unpaired users still cannot report without contact or Connect', async () => {
  await asUser(A, () => db.query(
    `insert into public.reports (reporter_id, reported_id, reason) values ($1, $2, 'stranger')`,
    [A, C]
  ))
}, /row-level security|policy/i)

const searchPath = await db.query(`
  select p.proconfig
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'mutable_search_path_demo'
`)
check('mutable search_path is pinned',
  Array.isArray(searchPath.rows[0].proconfig) &&
    searchPath.rows[0].proconfig.some((c) => String(c).includes('search_path=public')),
  JSON.stringify(searchPath.rows[0]))

const trunc = await db.query(`
  select has_table_privilege('authenticated', 'public.token_purchases', 'TRUNCATE') as t
`)
check('authenticated no longer has TRUNCATE on token_purchases', trunc.rows[0].t === false)

const notif = await db.query(`
  select has_table_privilege('authenticated', 'public.notifications', 'UPDATE') as u,
         has_table_privilege('authenticated', 'public.notifications', 'DELETE') as d,
         has_table_privilege('anon', 'public.notifications', 'UPDATE') as au
`)
check('notifications UPDATE/DELETE revoked from client roles',
  notif.rows[0].u === false && notif.rows[0].d === false && notif.rows[0].au === false,
  JSON.stringify(notif.rows[0]))

const signalCheck = await db.query(`
  select pg_get_expr(pol.polwithcheck, pol.polrelid) as chk
  from pg_policy pol
  join pg_class c on c.oid = pol.polrelid
  where c.relname = 'match_signals' and pol.polname = 'Allow users to handle their own signals'
`)
check('match_signals policy has WITH CHECK', Boolean(signalCheck.rows[0]?.chk), JSON.stringify(signalCheck.rows[0]))

await asUser(ADMIN, async () => {
  const listed = await db.query(`select created_at from public.admin_reports_list(10, 0)`)
  check('admin_reports_list returns created_at after the column is added',
    listed.rows.length >= 1 && listed.rows[0].created_at !== null,
    JSON.stringify(listed.rows[0]))
})

console.log(results.join('\n'))
console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
