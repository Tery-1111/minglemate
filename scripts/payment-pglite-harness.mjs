// Shared harness for the payment reliability tests (WP2).
//
//   import { createPaymentDb, loadInitiatePayment, loadPaymentCallback } from './payment-pglite-harness.mjs'
//
// WHY THIS EXISTS
// The WP2 requirements are about what happens when a payment is initiated, its
// callback is delivered (possibly twice, late, or after a failure), and the
// entitlement is delivered (possibly not). Isolated decision helpers cannot
// prove any of that. So this harness:
//
//   * builds a REAL Postgres (PGlite) from the production payment_intents shape
//     and the WP2 migrations in supabase/migrations/ — the actual SQL, not a
//     mock of it;
//   * loads the REAL initiate-payment and payment-callback Edge Function
//     sources, mechanically transformed only to strip Deno/remote imports and
//     to receive an injected client, fetch and env — the same technique
//     scripts/test-b1-retry.mjs already uses for request-account-deletion;
//   * maps the narrow PostgREST query shapes those functions use onto SQL, so
//     a callback in a test really does UPDATE payment_intents with a
//     conditional WHERE, really does hit the unique indexes, and really does
//     run complete_force_connect / complete_connect_unlock.
//
// The transformation is asserted, so a future edit that renames the injection
// points makes the tests fail loudly instead of silently testing nothing.
//
// WHAT IT DOES NOT PROVE: that the function is deployed, that Daraja behaves
// as documented, or anything about the production database. Those need a
// deployment; the report says so.

import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PGlite } from '@electric-sql/pglite'

const REPO = new URL('../', import.meta.url)
const read = (p) => readFileSync(new URL(p, REPO), 'utf8')

export const IDM = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

// ---------------------------------------------------------------------------
// The schema: production's payment_intents (as captured 2026-12-08) plus the
// WP2 migrations, plus only the neighbours the payment paths touch.
// ---------------------------------------------------------------------------
const SCHEMA = `
  create role anon;
  create role authenticated;
  create role service_role;

  create schema if not exists auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;

  create table public.users (
    id uuid primary key references auth.users(id) on delete cascade,
    full_name text,
    phone text,
    whatsapp_number text,
    email text,
    share_phone boolean default true,
    share_whatsapp boolean default true,
    share_email boolean default true,
    share_social_instagram boolean default false,
    share_social_x boolean default false,
    share_social_tiktok boolean default false,
    social_instagram text,
    social_x text,
    social_tiktok text,
    section2_unlocked boolean default false
  );

  -- production capture 2026-12-08
  create table public.payment_intents (
    id uuid primary key default gen_random_uuid(),
    user_id uuid references auth.users(id) on delete set null,
    phone text not null,
    amount numeric not null,
    status text not null default 'pending'
      check (status in ('pending','succeeded','failed')),
    checkout_request_id text unique,
    mpesa_transaction_id text unique,
    created_at timestamptz not null default now(),
    callback_key text,
    purpose text not null default 'section2'
      check (purpose in ('section2','connect_tier1','connect_tier2','connect_qrashe','force_connect')),
    recipient_user_id uuid references public.users(id) on delete set null,
    expires_at timestamptz,
    ticket_state text,
    status_reason text,
    verification_requested_at timestamptz,
    verification_conversation_id text,
    verification_state text,
    verification_detail text,
    verified_at timestamptz,
    unlock_state text,
    unlock_applied_at timestamptz,
    unlock_error text,
    late_callback_at timestamptz
  );
  create index payment_intents_user_created_idx
    on public.payment_intents (user_id, created_at desc);

  create table public.connect_unlocks (
    id uuid primary key default gen_random_uuid(),
    buyer_id uuid not null references public.users(id) on delete cascade,
    seller_id uuid not null references public.users(id) on delete cascade,
    tier text not null check (tier in ('tier1','tier2','qrashe')),
    amount numeric not null,
    payment_intent_id uuid references public.payment_intents(id),
    phone text, whatsapp_number text, email text,
    social_instagram text, social_x text, social_tiktok text,
    created_at timestamptz not null default now(),
    unique (buyer_id, seller_id),
    check (buyer_id <> seller_id)
  );

  create table public.matches (
    id uuid primary key default gen_random_uuid(),
    user_a_id uuid not null references public.users(id) on delete cascade,
    user_b_id uuid not null references public.users(id) on delete cascade,
    status text not null default 'active',
    is_visible boolean default false,
    compatibility_score integer not null default 0,
    last_interaction_at timestamptz default now(),
    constraint matches_unique_pair unique (user_a_id, user_b_id),
    constraint matches_distinct_pair_check check (user_a_id <> user_b_id)
  );

  create table public.conversations (
    id uuid primary key default gen_random_uuid(),
    user_a_id uuid not null references public.users(id) on delete cascade,
    user_b_id uuid not null references public.users(id) on delete cascade,
    match_tier text check (match_tier in ('tier1','tier2','qrashe')),
    status text not null default 'active'
      check (status in ('active','locked','archived','unmatched')),
    locked_at timestamptz,
    created_at timestamptz not null default now(),
    unique (user_a_id, user_b_id)
  );

  create table public.messages (
    id uuid primary key default gen_random_uuid(),
    sender_id uuid references public.users(id) on delete cascade,
    recipient_id uuid references public.users(id) on delete cascade,
    content text,
    is_bot boolean default false,
    created_at timestamptz not null default now()
  );

  create table public.notifications (
    id uuid primary key default gen_random_uuid(),
    user_id uuid references public.users(id) on delete cascade,
    message text,
    created_at timestamptz not null default now()
  );

  create table public.token_purchases (
    id uuid primary key default gen_random_uuid(),
    user_id uuid references public.users(id) on delete cascade,
    mpesa_transaction_id text unique,
    amount numeric,
    created_at timestamptz not null default now()
  );

  create table public.processed_payment_callbacks (
    cache_key text primary key,
    created_at timestamptz not null default now()
  );

  -- The repository's existing operator registry (supabase/sql/superseded/
  -- admin_role.sql, folded into the chain). release_unresolved_payment_intent()
  -- checks membership here when a caller presents an end-user identity.
  create table public.admin_users (
    user_id uuid primary key references auth.users(id) on delete cascade
  );

  -- production: payment_intent_window + the expiry verdict, verbatim.
  create or replace function public.payment_intent_window()
  returns interval language sql immutable as $$ select interval '30 minutes' $$;

  alter table public.payment_intents
    alter column expires_at set default (now() + public.payment_intent_window());

  create or replace function public.payment_intent_expiry_state(
    p_intent_id uuid,
    p_at timestamptz default now()
  )
  returns text language sql stable set search_path = public
  as $$
    select case
             when r.id is null then 'no_intent'
             when r.expires_at is null then 'no_window'
             when coalesce(p_at, now()) >= r.expires_at then 'expired'
             else 'live'
           end
    from (select 1) d
    left join (select id, expires_at from public.payment_intents where id = p_intent_id) r on true
  $$;

  create or replace function public.users_are_paired(a uuid, b uuid)
  returns boolean language sql security definer set search_path = public
  as $$
    select a is not null and b is not null and a <> b and exists (
      select 1 from public.matches m
      where ((m.user_a_id = a and m.user_b_id = b) or (m.user_a_id = b and m.user_b_id = a))
    )
  $$;

  create or replace function public.complete_connect_unlock(intent_id uuid)
  returns void language plpgsql security definer set search_path = public
  as $$
  declare
    it public.payment_intents;
    buyer public.users;
    seller public.users;
    pair_a uuid;
    pair_b uuid;
    tier_name text;
    v_unlock_id uuid;
  begin
    select * into it from public.payment_intents where id = intent_id;
    if it is null or it.status <> 'succeeded'
       or it.purpose not in ('connect_tier1','connect_tier2','connect_qrashe')
       or it.recipient_user_id is null then
      return;
    end if;
    select * into buyer from public.users where id = it.user_id;
    select * into seller from public.users where id = it.recipient_user_id;
    if buyer is null or seller is null or buyer.id = seller.id then return; end if;
    if not public.users_are_paired(buyer.id, seller.id) then return; end if;

    tier_name := case it.purpose
      when 'connect_tier1' then 'tier1'
      when 'connect_tier2' then 'tier2'
      else 'qrashe'
    end;

    insert into public.connect_unlocks (
      buyer_id, seller_id, tier, amount, payment_intent_id,
      phone, whatsapp_number, email, social_instagram, social_x, social_tiktok
    )
    select buyer.id, seller.id, tier_name, it.amount, it.id,
      case when seller.share_phone then seller.phone end,
      case when seller.share_whatsapp then seller.whatsapp_number end,
      case when seller.share_email then seller.email end,
      case when seller.share_social_instagram then seller.social_instagram end,
      case when seller.share_social_x then seller.social_x end,
      case when seller.share_social_tiktok then seller.social_tiktok end
    on conflict (buyer_id, seller_id) do nothing
    returning id into v_unlock_id;

    if v_unlock_id is null then return; end if;

    pair_a := least(buyer.id, seller.id);
    pair_b := greatest(buyer.id, seller.id);
    insert into public.conversations (user_a_id, user_b_id, match_tier, status, locked_at)
    values (pair_a, pair_b, tier_name, 'locked', now())
    on conflict (user_a_id, user_b_id) do update
      set status = 'locked', locked_at = now(),
          match_tier = coalesce(public.conversations.match_tier, tier_name);
    insert into public.messages (sender_id, recipient_id, content, is_bot)
    values (buyer.id, seller.id, buyer.full_name || ' connected with you.', true);
  end;
  $$;

  -- production's complete_force_connect AFTER 20261205120000: it writes the
  -- buyer's connect_unlocks snapshot with payment_intent_id = the paying
  -- intent, which is the Force Connect attribution this work package reads.
  create or replace function public.complete_force_connect(intent_id uuid)
  returns void language plpgsql security definer set search_path = public
  as $$
  declare
    it public.payment_intents;
    buyer public.users;
    target public.users;
    pair_a uuid;
    pair_b uuid;
    affected_rows integer;
  begin
    select pi.* into it from public.payment_intents pi
     where pi.id = intent_id for update;

    if it.id is null or it.purpose <> 'force_connect'
       or it.recipient_user_id is null or it.status <> 'succeeded' then
      return;
    end if;

    select u.* into buyer from public.users u where u.id = it.user_id;
    select u.* into target from public.users u where u.id = it.recipient_user_id;
    if buyer.id is null or target.id is null or buyer.id = target.id then return; end if;

    pair_a := least(buyer.id, target.id);
    pair_b := greatest(buyer.id, target.id);

    insert into public.connect_unlocks (
      buyer_id, seller_id, tier, amount, payment_intent_id,
      phone, whatsapp_number, email, social_instagram, social_x, social_tiktok
    )
    select buyer.id, target.id, 'qrashe', it.amount, it.id,
      case when target.share_phone then target.phone end,
      case when target.share_whatsapp then target.whatsapp_number end,
      case when target.share_email then target.email end,
      case when target.share_social_instagram then target.social_instagram end,
      case when target.share_social_x then target.social_x end,
      case when target.share_social_tiktok then target.social_tiktok end
    on conflict (buyer_id, seller_id) do nothing;

    if exists (
      select 1 from public.conversations c
      where c.user_a_id = pair_a and c.user_b_id = pair_b
        and c.match_tier = 'qrashe' and c.status = 'active'
    ) then
      return;
    end if;

    update public.matches m
       set status = 'matched', is_visible = true, last_interaction_at = now()
     where (m.user_a_id = pair_a and m.user_b_id = pair_b)
        or (m.user_a_id = pair_b and m.user_b_id = pair_a);
    get diagnostics affected_rows = row_count;
    if affected_rows = 0 then
      insert into public.matches (user_a_id, user_b_id, status, is_visible, compatibility_score)
      values (pair_a, pair_b, 'matched', true, 0);
    end if;

    insert into public.conversations (user_a_id, user_b_id, match_tier, status, locked_at)
    values (pair_a, pair_b, 'qrashe', 'active', null)
    on conflict (user_a_id, user_b_id) do update
      set status = 'active', locked_at = null, match_tier = 'qrashe';
    insert into public.messages (sender_id, recipient_id, content, is_bot)
    values (buyer.id, target.id,
      '⚡ ' || buyer.full_name || ' sent you a Force Connect. You are now matched.', true);
    insert into public.notifications (user_id, message)
    values (target.id, '⚡ Force Connect: ' || buyer.full_name || ' connected with you.');
  end;
  $$;
`

export const WP2_MIGRATIONS = [
  'supabase/migrations/20261206120000_payment_reliability_state.sql',
  'supabase/migrations/20261206130000_payment_status_rpc.sql'
]

export async function createPaymentDb() {
  const db = new PGlite()
  await db.exec(SCHEMA)
  for (const m of WP2_MIGRATIONS) {
    await db.exec(read(m))
  }
  return db
}

// ---------------------------------------------------------------------------
// PostgREST query shapes -> SQL. Only what the two functions actually use.
// ---------------------------------------------------------------------------
const sqlLiteral = (v) => {
  if (v === null || v === undefined) return 'null'
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  // A plain object is a jsonb column value (provider_meta, detail): serialise it
  // the way PostgREST would, instead of stringifying it as [object Object].
  if (typeof v === 'object') {
    return `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`
  }
  return `'${String(v).replace(/'/g, "''")}'`
}

function translateOr(expr) {
  // PostgREST filter strings, e.g.
  //   "and(user_a_id.eq.X,user_b_id.eq.Y),and(user_a_id.eq.Y,user_b_id.eq.X)"
  // Parsed by balanced-paren descent rather than by regex: a greedy match
  // silently swallows the second group and compares a uuid against an
  // expression, which is exactly the kind of harness bug that would make a
  // test pass for the wrong reason.
  const parseGroup = (s) => {
    const open = s.indexOf('(')
    const head = s.slice(0, open).trim()
    const inner = s.slice(open + 1, matchParen(s, open))
    const op = head === 'and' ? ' and ' : head === 'or' ? ' or ' : null
    if (!op) throw new Error(`unsupported or() group: ${head}`)
    return `(${splitTopLevel(inner).map(parseTerm).join(op)})`
  }
  const parseTerm = (s) => {
    const t = s.trim()
    if (/^(and|or)\(/.test(t)) return parseGroup(t)
    const cmp = t.match(/^([a-z0-9_]+)\.(eq|neq|gt|gte|lt|lte)\.(.*)$/i)
    if (cmp) {
      const [, col, op, val] = cmp
      const sqlOp = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' }[op]
      return `(${col} ${sqlOp} ${sqlLiteral(val)})`
    }
    throw new Error(`unsupported or() term: ${t}`)
  }
  // PostgREST's or=(...) is an OR list at the top level, and an `and(a,b)`
  // group is one element of that list. Parsing the whole string as a single
  // group silently drops every element after the first, which is exactly the
  // kind of harness bug that makes a test pass for the wrong reason.
  const parts = splitTopLevel(expr)
  if (parts.length > 1) return `(${parts.map(parseTerm).join(' or ')})`
  return parseTerm(expr)
}

/** Index of the ')' matching the '(' at `open`. */
function matchParen(s, open) {
  let depth = 0
  for (let i = open; i < s.length; i++) {
    if (s[i] === '(') depth++
    else if (s[i] === ')') {
      depth--
      if (depth === 0) return i
    }
  }
  throw new Error(`unbalanced or() expression: ${s}`)
}

function splitTopLevel(s) {
  const out = []
  let depth = 0
  let cur = ''
  for (const ch of s) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) {
      out.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim()) out.push(cur)
  return out
}

class Query {
  constructor(db, table) {
    this.db = db
    this.table = table
    this.action = null
    this.ops = []
    this.countOnly = false
  }

  select(columns = '*', options = {}) {
    if (this.action === null) this.action = 'select'
    this.columns = columns
    if (options && options.head && options.count) this.countOnly = true
    return this
  }
  insert(row) { this.action = 'insert'; this.row = row; return this }
  update(patch) { this.action = 'update'; this.patch = patch; return this }
  eq(col, val) { this.ops.push(`(${col} = ${sqlLiteral(val)})`); return this }
  neq(col, val) { this.ops.push(`(${col} <> ${sqlLiteral(val)})`); return this }
  gte(col, val) { this.ops.push(`(${col} >= ${sqlLiteral(val)})`); return this }
  lte(col, val) { this.ops.push(`(${col} <= ${sqlLiteral(val)})`); return this }
  in(col, vals) {
    this.ops.push(`(${col} in (${(vals || []).map(sqlLiteral).join(', ')}))`)
    return this
  }
  or(expr) { this.ops.push(translateOr(expr)); return this }
  order(col, opts = {}) { this.orderBy = `${col} ${opts.ascending === false ? 'desc' : 'asc'}`; return this }
  limit(n) { this.limitN = n; return this }

  where() {
    return this.ops.length ? ` where ${this.ops.join(' and ')}` : ''
  }

  async run() {
    try {
      if (this.action === 'insert') {
        const cols = Object.keys(this.row)
        const sql = `insert into ${this.table} (${cols.join(', ')}) values (${cols
          .map((c) => sqlLiteral(this.row[c]))
          .join(', ')}) returning *`
        const res = await this.db.query(sql)
        return { data: res.rows, error: null }
      }
      if (this.action === 'update') {
        const cols = Object.keys(this.patch).filter((c) => this.patch[c] !== undefined)
        const sets = cols.map((c) => `${c} = ${sqlLiteral(this.patch[c])}`).join(', ')
        const sql = `update ${this.table} set ${sets}${this.where()} returning *`
        const res = await this.db.query(sql)
        return { data: res.rows, error: null }
      }
      if (this.countOnly) {
        const res = await this.db.query(`select count(*)::int as n from ${this.table}${this.where()}`)
        return { data: null, count: res.rows[0].n, error: null }
      }
      // Fault injection for the tri-state entitlement tests (WP2-06): the only
      // place the harness pretends a database read fails, so that
      // "unknown" can be exercised without breaking writes.
      // A third argument carries the rendered filters, so a test can target one
      // specific read (the by-id lookup, the lost-race re-read) instead of
      // every read of a table. Hooks that ignore it are unaffected.
      const fault = typeof globalThis.__readFault === 'function'
        ? globalThis.__readFault(this.table, this.columns, this.ops.join(' '))
        : null
      if (fault) {
        return { data: null, error: { message: fault, code: 'XX000', status: 500 } }
      }
      let sql = `select ${this.columns || '*'} from ${this.table}${this.where()}`
      if (this.orderBy) sql += ` order by ${this.orderBy}`
      if (this.limitN) sql += ` limit ${this.limitN}`
      const res = await this.db.query(sql)
      return { data: res.rows, error: null }
    } catch (e) {
      return {
        data: null,
        error: { message: e.message, code: e.code ?? null, status: 400, details: null, hint: null }
      }
    }
  }

  // PostgREST terminators.
  async maybeSingle() {
    const r = await this.run()
    if (r.error) return r
    if (r.countOnly) return { data: r.count, error: null }
    if (!r.data) return { data: null, error: null }
    if (r.data.length > 1) {
      return { data: null, error: { message: 'multiple rows returned', code: 'PGRST116', status: 406 } }
    }
    return { data: r.data[0] ?? null, error: null }
  }
  async single() {
    const r = await this.maybeSingle()
    if (r.error) return r
    if (r.data === null) {
      return { data: null, error: { message: 'no rows returned', code: 'PGRST116', status: 406 } }
    }
    return r
  }
  then(resolve, reject) { return this.run().then(resolve, reject) }
}

export function createFakeClient(db, { userFromToken } = {}) {
  return {
    from(table) {
      return new Query(db, table)
    },
    async rpc(fn, args = {}) {
      const cols = Object.keys(args)
      const sql = cols.length
        ? `select public.${fn}(${cols.map((c) => `${c} => ${sqlLiteral(args[c])}`).join(', ')}) as result`
        : `select public.${fn}() as result`
      try {
        const res = await db.query(sql)
        return { data: res.rows[0]?.result ?? null, error: null }
      } catch (e) {
        return {
          data: null,
          error: { message: e.message, code: e.code ?? null, status: 400 }
        }
      }
    },
    auth: {
      async getUser(token) {
        const id = userFromToken ? userFromToken(token) : null
        if (!id) return { data: { user: null }, error: { message: 'invalid token' } }
        return { data: { user: { id } }, error: null }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Loading the REAL edge functions.
// ---------------------------------------------------------------------------
function stripRemoteImports(src) {
  return src.replace(/^import .*?from 'https:\/\/[^']+'\s*$/gm, '')
}

function makeDeno(env) {
  return {
    env: {
      get: (k) => (Object.prototype.hasOwnProperty.call(env, k) ? env[k] : undefined)
    }
  }
}

const TMP = mkdtempSync(join(tmpdir(), 'wp2-'))
writeFileSync(join(TMP, 'package.json'), '{"type":"module"}', 'utf8')
writeFileSync(
  join(TMP, 'ticket.ts'),
  read('supabase/functions/payment-callback/ticket.ts'),
  'utf8'
)
// initiate-payment imports its pure classifier the same way payment-callback
// imports ./ticket.ts, so the transformed copy needs it beside it.
writeFileSync(
  join(TMP, 'stk.ts'),
  read('supabase/functions/initiate-payment/stk.ts'),
  'utf8'
)
writeFileSync(
  join(TMP, 'readBody.ts'),
  read('supabase/functions/_shared/readBody.ts'),
  'utf8'
)
writeFileSync(
  join(TMP, 'securityEvent.ts'),
  'export async function logDenial() {}\n',
  'utf8'
)
writeFileSync(
  join(TMP, 'sentry.ts'),
  'export async function reportException() {}\n',
  'utf8'
)

/**
 * initiate-payment: the Deno serve() entrypoint becomes a captured handler,
 * and createClient() returns the injected PGlite-backed client.
 */
export async function loadInitiatePayment({ db, env, userFromToken }) {
  const src = read('supabase/functions/initiate-payment/index.ts')
  if (!/^import \{ serve \} from 'https:\/\/deno\.land/m.test(src)) {
    throw new Error('initiate-payment entry point changed — update the harness')
  }
  const body = stripRemoteImports(src)
    .replace("from '../_shared/readBody.ts'", "from './readBody.ts'")
    .replace("from '../_shared/securityEvent.ts'", "from './securityEvent.ts'")
    .replace("from '../_shared/sentry.ts'", "from './sentry.ts'")
  const file = join(TMP, 'initiate-payment.ts')
  writeFileSync(
    file,
    `let __handler = null
const serve = (h) => { __handler = h }
const createClient = () => globalThis.__client
${body}
export const handler = __handler
`,
    'utf8'
  )

  globalThis.Deno = makeDeno(env)
  globalThis.__client = createFakeClient(db, { userFromToken })
  const mod = await import(pathToFileURL(file).href + `?v=${Math.random()}`)
  if (typeof mod.handler !== 'function') {
    throw new Error('initiate-payment did not register a serve() handler')
  }
  return mod.handler
}

/** payment-callback: same treatment; its ticket import resolves to the real file. */
export async function loadPaymentCallback({ db, env }) {
  const src = read('supabase/functions/payment-callback/index.ts')
  if (!/from '\.\/ticket\.ts'/.test(src)) {
    throw new Error('payment-callback no longer imports ./ticket.ts — update the harness')
  }
  const body = stripRemoteImports(src)
    .replace("from '../_shared/readBody.ts'", "from './readBody.ts'")
    .replace("from '../_shared/securityEvent.ts'", "from './securityEvent.ts'")
    .replace("from '../_shared/sentry.ts'", "from './sentry.ts'")
  const file = join(TMP, 'payment-callback.ts')
  writeFileSync(
    file,
    `let __handler = null
const serve = (h) => { __handler = h }
const createClient = () => globalThis.__client
${body}
export const handler = __handler
`,
    'utf8'
  )

  globalThis.Deno = makeDeno(env)
  globalThis.__client = createFakeClient(db, {})
  const mod = await import(pathToFileURL(file).href + `?v=${Math.random()}`)
  if (typeof mod.handler !== 'function') {
    throw new Error('payment-callback did not register a serve() handler')
  }
  return mod.handler
}
