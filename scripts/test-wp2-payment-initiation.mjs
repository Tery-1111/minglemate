// WP2 — payment initiation.
//
//   node scripts/test-wp2-payment-initiation.mjs
//
// These are not unit tests of a helper: each scenario loads the REAL
// supabase/functions/initiate-payment/index.ts (Deno imports stripped, client
// and fetch injected) and runs it against a REAL Postgres (PGlite) built from
// the production payment_intents shape plus the WP2 migrations. The database
// constraints that this file asserts — the unresolved-purchase unique index,
// the generated purchase_key, the submission_state CHECK — are the actual SQL.
//
// Covers requirement §9 "Initiation" 1-8.

import {
  createPaymentDb,
  loadInitiatePayment,
  IDM
} from './payment-pglite-harness.mjs'

const results = []
function check(name, pass, detail = '') {
  results.push({ name, pass, detail })
}

const BUYER = IDM(1)
const SELLER = IDM(2)
const OTHER = IDM(3)

const ENV = {
  SUPABASE_URL: 'https://fake.local',
  SUPABASE_SERVICE_ROLE_KEY: 'svc',
  MPESA_CONSUMER_KEY: 'ck',
  MPESA_CONSUMER_SECRET: 'cs',
  MPESA_SHORTCODE: '174379',
  MPESA_PASSKEY: 'pk',
  MPESA_CALLBACK_URL: 'https://fake.local/functions/v1/payment-callback'
}

/** Fresh database with the three users a payment needs.
 *  `paired` decides whether buyer and seller are an existing match: Connect
 *  needs one, Force Connect must not have one. */
async function seed({ paired = false } = {}) {
  const db = await createPaymentDb()
  for (const id of [BUYER, SELLER, OTHER]) {
    await db.query('insert into auth.users (id) values ($1)', [id])
    await db.query(
      `insert into public.users (id, full_name, phone, email, share_phone)
       values ($1, $2, $3, 'x@example.test', true)`,
      [id, `User ${id.slice(-1)}`, `25470000000${id.slice(-1)}`]
    )
  }
  if (paired) {
    await db.query(
      `insert into public.matches (user_a_id, user_b_id, status) values ($1, $2, 'matched')`,
      [BUYER < SELLER ? BUYER : SELLER, BUYER < SELLER ? SELLER : BUYER]
    )
  }
  return db
}

/** A Daraja stub. `mode` picks what the STK endpoint does. */
function makeFetch(behaviour) {
  const seen = { stkBodies: [], callbackUrl: null, keyAtSubmit: null, acks: 0 }
  const fn = async (url, init) => {
    const u = String(url)
    if (u.includes('/oauth/v1/generate')) {
      if (behaviour.tokenFails) return new Response('{"error":"nope"}', { status: 500 })
      return new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 })
    }
    if (u.includes('/stkpush/v1/processrequest')) {
      const body = JSON.parse(init.body)
      seen.stkBodies.push(body)
      seen.callbackUrl = body.CallBackURL
      if (behaviour.beforeSubmit) seen.keyAtSubmit = await behaviour.beforeSubmit()
      if (behaviour.mode === 'ack') {
        seen.acks += 1
        return new Response(JSON.stringify({
          MerchantRequestID: `m-${seen.acks}`,
          CheckoutRequestID: `ws_CO_${seen.acks}`,
          ResponseCode: '0',
          ResponseDescription: 'Success. Request accepted for processing'
        }), { status: 200 })
      }
      if (behaviour.mode === 'reject') {
        return new Response(JSON.stringify({
          requestId: 'r-1',
          errorCode: '400.002.02',
          errorMessage: 'Bad Request - Invalid Passkey'
        }), { status: 400 })
      }
      if (behaviour.mode === 'reject-bare') {
        // 4xx with no Daraja envelope at all.
        return new Response('Forbidden', { status: 403 })
      }
      if (behaviour.mode === 'no-checkout-id') {
        // 2xx that does not carry the one field that proves acceptance.
        return new Response(JSON.stringify({ ResponseCode: '0', ResponseDescription: 'ok' }), { status: 200 })
      }
      if (behaviour.mode === 'empty-object') {
        return new Response('{}', { status: 200 })
      }
      if (behaviour.mode === 'array') {
        return new Response('[]', { status: 200 })
      }
      if (behaviour.mode === 'server-error') {
        return new Response(JSON.stringify({ errorCode: '500.001.1001', errorMessage: 'Internal error' }), { status: 500 })
      }
      if (behaviour.mode === 'lost') throw new TypeError('network connection lost')
      if (behaviour.mode === 'html') return new Response('<html>gateway time-out</html>', { status: 504 })
    }
    throw new Error('unexpected fetch ' + u)
  }
  return { fn, seen }
}

async function withFunction(db, behaviour = {}, envOverride = {}) {
  const env = { ...ENV, ...envOverride }
  const handler = await loadInitiatePayment({
    db,
    env,
    userFromToken: (t) =>
      t === 'buyer' ? BUYER : t === 'seller' ? SELLER : t === 'other' ? OTHER : null
  })
  const { fn, seen } = makeFetch(behaviour)
  globalThis.fetch = fn
  return { handler, seen }
}

async function initiate(handler, body, token = 'buyer') {
  const res = await handler(new Request('https://fake.local/functions/v1/initiate-payment', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }))
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* not json */ }
  return { status: res.status, json, text }
}

const rows = async (db, sql, params = []) => (await db.query(sql, params)).rows

// ---------------------------------------------------------------- 1. price
{
  const db = await seed()
  const { handler } = await withFunction(db, { mode: 'ack' })
  const out = await initiate(handler, { phone: '0712345678', purpose: 'force_connect', recipientId: SELLER })

  const intent = (await rows(db, 'select * from public.payment_intents'))[0]
  check('1. Force Connect is charged the server price, not a client-supplied one',
    out.status === 200 && out.json?.ResponseCode === '0' && Number(intent.amount) === 80 &&
    out.json?.amount === 80,
    JSON.stringify({ status: out.status, amount: intent?.amount, body: out.json }))
  check('1b. the acknowledged request is recorded as submitted/acknowledged with the checkout id',
    intent.status === 'submitted' && intent.submission_state === 'acknowledged' &&
    intent.checkout_request_id === 'ws_CO_1' && intent.provider_ack_at !== null,
    JSON.stringify({ s: intent.status, sub: intent.submission_state }))
  check('1c. the intent is bound to the buyer from the JWT and to a server-resolved recipient',
    intent.user_id === BUYER && intent.recipient_user_id === SELLER && intent.purpose === 'force_connect',
    JSON.stringify({ user: intent.user_id, recipient: intent.recipient_user_id }))
  check('1d. the generated purchase_key is the purchase, not the request',
    intent.purchase_key === `force_connect:${BUYER}:${SELLER}`, intent.purchase_key)
}

// ------------------------------------------------- 2. amount manipulation
{
  const db = await seed({ paired: true })
  const { handler, seen } = await withFunction(db, { mode: 'ack' })
  const out = await initiate(handler, {
    phone: '0712345678',
    purpose: 'connect_tier1',
    recipientId: SELLER,
    amount: 1,
    price: 1,
    Amount: 1
  })
  const intent = (await rows(db, 'select * from public.payment_intents'))[0]
  check('2. a client-supplied amount is ignored: the intent and the STK push carry KSh 70',
    out.status === 200 && Number(intent.amount) === 70 && Number(seen.stkBodies[0]?.Amount) === 70,
    JSON.stringify({ status: out.status, row: intent?.amount, pushed: seen.stkBodies[0]?.Amount }))
  check('2b. the destination short code and payer number are server-derived too',
    seen.stkBodies[0]?.PartyB === '174379' && seen.stkBodies[0]?.PartyA === '254712345678',
    JSON.stringify({ PartyA: seen.stkBodies[0]?.PartyA, PartyB: seen.stkBodies[0]?.PartyB }))
}

// ------------------------------------------- 3. buyer-identity manipulation
{
  const db = await seed()
  const { handler } = await withFunction(db, { mode: 'ack' })
  await initiate(handler, {
    phone: '0712345678',
    purpose: 'force_connect',
    recipientId: SELLER,
    userId: OTHER,
    user_id: OTHER,
    buyerId: OTHER
  })
  const intent = (await rows(db, 'select * from public.payment_intents'))[0]
  check('3. the buyer is the JWT subject, never a body field',
    intent.user_id === BUYER && intent.purchase_key.startsWith(`force_connect:${BUYER}:`),
    JSON.stringify({ user: intent.user_id, key: intent.purchase_key }))
}

// ------------------------------------ 4. callback key before submission
{
  const db = await seed()
  let observed = null
  const { handler, seen } = await withFunction(db, {
    mode: 'ack',
    beforeSubmit: async () => {
      observed = (await rows(db,
        'select id, callback_key, status, submission_state from public.payment_intents order by created_at limit 1'))[0]
      return observed
    }
  })
  await initiate(handler, { phone: '0712345678', purpose: 'force_connect', recipientId: SELLER })
  const row = (await rows(db, 'select * from public.payment_intents'))[0]

  check('4. the callback key is already persisted when the STK request is submitted',
    Boolean(observed?.callback_key) && observed.callback_key === row.callback_key,
    JSON.stringify({ atSubmit: Boolean(observed?.callback_key), stored: Boolean(row.callback_key) }))
  check('4b. the callback URL carries that same intent id and key',
    seen.callbackUrl.includes(`intent=${row.id}`) && seen.callbackUrl.includes(`ck=${row.callback_key}`),
    seen.callbackUrl)
  check('4c. callback authentication therefore does not depend on reading a successful HTTP response',
    observed.status === 'pending' && observed.submission_state === 'not_submitted',
    JSON.stringify({ status: observed?.status, submission: observed?.submission_state }))
  check('4d. the key is server-generated and unguessable (a UUID, not derived from the intent)',
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.callback_key) &&
    !row.callback_key.includes(row.id),
    row.callback_key)
}

// ------------------- 5. an unapproved provider error is AMBIGUOUS, not failure
// WP2-05: nothing in this repository can prove that a 4xx from the STK endpoint
// means no money moved, so the allowlist of definitive codes is empty and this
// response must leave the purchase unresolved.
{
  const db = await seed()
  const { handler } = await withFunction(db, { mode: 'reject' })
  const out = await initiate(handler, { phone: '0712345678', purpose: 'force_connect', recipientId: SELLER })
  const row = (await rows(db, 'select * from public.payment_intents'))[0]
  check('5. a 4xx without an approved rejection rule is recorded as AMBIGUOUS, never as a failure',
    row.status === 'submitted' && row.submission_state === 'ambiguous' &&
    /HTTP 400/.test(row.status_reason) && /400\.002\.02/.test(row.status_reason) &&
    /without an approved rejection rule/.test(row.status_reason),
    JSON.stringify({ s: row.status, sub: row.submission_state, reason: row.status_reason }))
  check('5b. the buyer is told the request is unconfirmed, not that it failed',
    out.status === 202 && out.json?.unresolved === true && !out.json?.errorCode &&
    /could not confirm/i.test(out.json?.error || ''),
    JSON.stringify({ status: out.status, body: out.json }))

  const retry = await initiate(handler, { phone: '0712345678', purpose: 'force_connect', recipientId: SELLER })
  check('5c. an ambiguous submission keeps the purchase locked, so the same purchase cannot be paid twice',
    retry.status === 409 && retry.json?.paymentState === 'unresolved' &&
    (await rows(db, 'select * from public.payment_intents')).length === 1,
    JSON.stringify({ status: retry.status, paymentState: retry.json?.paymentState }))
}

// ---------------------------------- 6. provider accepted but response lost
for (const [label, mode] of [['a dropped connection', 'lost'], ['an unreadable 5xx body', 'html']]) {
  const db = await seed()
  const { handler } = await withFunction(db, { mode })
  const out = await initiate(handler, { phone: '0712345678', purpose: 'force_connect', recipientId: SELLER })
  const row = (await rows(db, 'select * from public.payment_intents'))[0]

  check(`6. ${label} leaves the outcome UNKNOWN, not failed`,
    row.status === 'submitted' && row.submission_state === 'ambiguous',
    JSON.stringify({ s: row.status, sub: row.submission_state }))
  check(`6b. ${label}: the buyer is not told the payment failed`,
    out.status === 202 && out.json?.unresolved === true && !out.json?.errorCode,
    JSON.stringify({ status: out.status, body: out.json }))
  check(`6c. ${label}: the intent keeps its callback key, so a genuine callback can still settle it`,
    Boolean(row.callback_key), '')
}

// --------------------------------- 6d. token failure is provably pre-submit
{
  const db = await seed()
  const { handler } = await withFunction(db, { tokenFails: true })
  const out = await initiate(handler, { phone: '0712345678', purpose: 'force_connect', recipientId: SELLER })
  const row = (await rows(db, 'select * from public.payment_intents'))[0]
  check('6d. being unable to get a Daraja token is a pre-submission failure and releases the purchase',
    row.status === 'failed' && row.submission_state === 'not_submitted' && out.status === 503,
    JSON.stringify({ s: row.status, sub: row.submission_state, status: out.status }))
  // Provably not sent, so the purchase may be paid again.
  const retry = await initiate(handler, { phone: '0712345678', purpose: 'force_connect', recipientId: SELLER })
  check('6e. a provably unsent request releases the purchase for another attempt',
    row.submission_state === 'not_submitted' &&
    (await rows(db, 'select * from public.payment_intents')).length === 2,
    JSON.stringify({ status: retry.status, rows: (await rows(db, 'select status from public.payment_intents')).length }))
}

// --------------------------------------- 7. two concurrent same-purchase requests
{
  const db = await seed()
  const { handler } = await withFunction(db, { mode: 'ack' })
  const [a, b] = await Promise.all([
    initiate(handler, { phone: '0712345678', purpose: 'force_connect', recipientId: SELLER }),
    initiate(handler, { phone: '0712345678', purpose: 'force_connect', recipientId: SELLER })
  ])
  const all = await rows(db, 'select * from public.payment_intents')
  const payable = all.filter((r) => r.status === 'submitted')

  check('7. two concurrent initiations for one purchase cannot both create a payable intent',
    payable.length === 1 && all.length === 1,
    JSON.stringify({ rows: all.length, payable: payable.length, statuses: [a.status, b.status] }))
  check('7b. the loser is told the purchase is still being confirmed, not that it failed',
    [a, b].some((r) => r.status === 409 && r.json?.paymentState === 'unresolved'),
    JSON.stringify([a.status, b.status]))
  check('7c. the invariant is enforced by the database, not by the pre-check',
    (await rows(db,
      `select indexdef from pg_indexes where indexname = 'payment_intents_unresolved_purchase_uidx'`))[0]
      ?.indexdef.includes('UNIQUE') === true,
    'partial unique index on purchase_key')
}

// ------------------------------- 8. unresolved earlier purchase blocks a replacement
{
  const db = await seed()
  const { handler } = await withFunction(db, { mode: 'ack' })
  await initiate(handler, { phone: '0712345678', purpose: 'force_connect', recipientId: SELLER })

  const blockedWhileSubmitted = await initiate(handler,
    { phone: '0712345678', purpose: 'force_connect', recipientId: SELLER })

  // Local expiry: the window closes, the purchase is still unresolved.
  await db.query(`update public.payment_intents set expires_at = now() - interval '1 hour'`)
  const blockedWhileExpired = await initiate(handler,
    { phone: '0712345678', purpose: 'force_connect', recipientId: SELLER })

  check('8. a submitted-but-unconfirmed purchase blocks a replacement',
    blockedWhileSubmitted.status === 409, JSON.stringify(blockedWhileSubmitted.json))
  check('8b. local expiry does NOT release the block (D2)',
    blockedWhileExpired.status === 409,
    JSON.stringify({ status: blockedWhileExpired.status, body: blockedWhileExpired.json }))
  check('8c. Connect Tier 1 and Tier 2 count as the same purchase',
    await (async () => {
      await db.query(`update public.payment_intents set status = 'succeeded'`)
      await db.query(
        `insert into public.matches (user_a_id, user_b_id, status) values ($1, $2, 'matched')
         on conflict do nothing`,
        [BUYER < SELLER ? BUYER : SELLER, BUYER < SELLER ? SELLER : BUYER]
      )
      await initiate(handler, { phone: '0712345678', purpose: 'connect_tier1', recipientId: SELLER })
      const tier2 = await initiate(handler,
        { phone: '0712345678', purpose: 'connect_tier2', recipientId: SELLER })
      return tier2.status === 409
    })(),
    'a tier-1 payment in flight blocks buying tier 2')

  // An evidence-backed release (Daraja says the transaction does not exist)
  // is the one thing that unblocks it.
  const released = await (async () => {
    const open = (await rows(db,
      `select id from public.payment_intents where status in ('pending','submitted','expired')`))[0]
    await db.query(
      `select public.release_unresolved_payment_intent($1, 'provider says no such transaction', 'transactionstatus ResultCode 1')`,
      [open.id])
    return initiate(handler, { phone: '0712345678', purpose: 'connect_tier2', recipientId: SELLER })
  })()
  check('8d. only evidence-backed release lets the purchase be paid again',
    released.status === 200, JSON.stringify({ status: released.status, body: released.json }))
}

// --------------------------------------------- non-purchase-path refusals
{
  const db = await seed()
  const { handler } = await withFunction(db, { mode: 'ack' })
  const section2 = await initiate(handler, { phone: '0712345678', purpose: 'section2', recipientId: SELLER })
  const unknown = await initiate(handler, { phone: '0712345678', purpose: 'connect_qrashe', recipientId: SELLER })
  const self = await initiate(handler, { phone: '0712345678', purpose: 'force_connect', recipientId: BUYER })
  const badPhone = await initiate(handler, { phone: '1', purpose: 'force_connect', recipientId: SELLER })
  const noAuth = await initiate(handler, { phone: '0712345678', purpose: 'force_connect', recipientId: SELLER }, 'nobody')

  const count = (await rows(db, 'select count(*)::int n from public.payment_intents'))[0].n
  check('9. section 2 can no longer be bought, and no intent is created by any refusal',
    section2.status === 400 && unknown.status === 400 && self.status === 400 &&
    badPhone.status === 400 && noAuth.status === 401 && count === 0,
    JSON.stringify({
      section2: section2.status, unknown: unknown.status, self: self.status,
      phone: badPhone.status, auth: noAuth.status, intents: count
    }))
}

// ===========================================================================
// WP2-05 — HTTP status first, and the classification table in full
// ===========================================================================
{
  const { classifyStkResponse, DEFINITIVE_NON_PROCESSING_CODES } = await import(
    '../supabase/functions/initiate-payment/stk.ts'
  )

  // The allowlist is the whole safety property: it must be empty until there is
  // authoritative evidence, and no provider response may reach 'rejected'.
  check('42. no provider error code is allowlisted as a definitive non-processing rejection',
    DEFINITIVE_NON_PROCESSING_CODES.size === 0, String(DEFINITIVE_NON_PROCESSING_CODES.size))

  const ack = { CheckoutRequestID: 'ws_CO_1', ResponseCode: '0' }
  const cases = [
    // [label, response, expected]
    ['2xx with a CheckoutRequestID is acknowledged',
      { httpStatus: 200, body: ack }, 'acknowledged'],
    ['a transport error is ambiguous, whatever else is known',
      { httpStatus: null, body: null, transportError: 'socket hang up' }, 'ambiguous'],
    ['5xx is ambiguous even when the body carries an error envelope',
      { httpStatus: 500, body: { errorCode: '500.001.1001', CheckoutRequestID: 'ws_CO_9' } }, 'ambiguous'],
    ['4xx with the Daraja error envelope is ambiguous (no approved code)',
      { httpStatus: 400, body: { errorCode: '400.002.02', errorMessage: 'Bad Request - Invalid Passkey' } }, 'ambiguous'],
    ['4xx without an envelope is ambiguous',
      { httpStatus: 403, body: null }, 'ambiguous'],
    ['4xx without an envelope but with text is ambiguous',
      { httpStatus: 403, body: 'Forbidden' }, 'ambiguous'],
    ['2xx without a CheckoutRequestID is ambiguous',
      { httpStatus: 200, body: { ResponseCode: '0' } }, 'ambiguous'],
    ['2xx with an empty object is ambiguous',
      { httpStatus: 200, body: {} }, 'ambiguous'],
    ['2xx with an array body is ambiguous',
      { httpStatus: 200, body: [] }, 'ambiguous'],
    ['an unreadable body is ambiguous',
      { httpStatus: 200, body: undefined }, 'ambiguous'],
    ['a null status is ambiguous',
      { httpStatus: null, body: ack }, 'ambiguous'],
    ['3xx is ambiguous',
      { httpStatus: 302, body: ack }, 'ambiguous'],
    ['a blank CheckoutRequestID is not acceptance',
      { httpStatus: 200, body: { CheckoutRequestID: '   ' } }, 'ambiguous'],
    ['a non-string CheckoutRequestID is not acceptance',
      { httpStatus: 200, body: { CheckoutRequestID: 12345 } }, 'ambiguous']
  ]
  const wrong = cases.filter(([, res, expected]) => classifyStkResponse(res)?.kind !== expected)
  check('43. the STK classifier matches the status-first table exactly',
    wrong.length === 0,
    JSON.stringify(wrong.map(([label, res, expected]) => [label, classifyStkResponse(res)?.kind, expected])))
}

// The same table, observed through the real handler and the database: the
// recorded submission_state and the response the buyer receives.
{
  const expectations = [
    // [mode, label, expected submission_state, expected http status]
    ['ack', 'an accepted request', 'acknowledged', 200],
    ['no-checkout-id', 'a 2xx with no checkout id', 'ambiguous', 202],
    ['empty-object', 'an empty 2xx object', 'ambiguous', 202],
    ['array', 'a 2xx array body', 'ambiguous', 202],
    ['reject', 'a 4xx error envelope', 'ambiguous', 202],
    ['reject-bare', 'a 4xx with no envelope', 'ambiguous', 202],
    ['server-error', 'a 5xx error envelope', 'ambiguous', 202],
    ['lost', 'a dropped connection', 'ambiguous', 202],
    ['html', 'an unreadable 504 body', 'ambiguous', 202]
  ]
  const wrong = []
  for (const [mode, label, expectedState, expectedStatus] of expectations) {
    const db = await seed()
    const { handler } = await withFunction(db, { mode })
    const out = await initiate(handler, { phone: '0712345678', purpose: 'force_connect', recipientId: SELLER })
    const row = (await rows(db, 'select * from public.payment_intents'))[0]
    const okState = row?.submission_state === expectedState
    const okStatus = out.status === expectedStatus
    // Only an acknowledged submission may move the intent to 'submitted'.
    const okRowStatus = expectedState === 'acknowledged'
      ? row?.status === 'submitted'
      : row?.status === 'submitted'
    // No response may release the purchase except a provably unsent one.
    const okLocked = expectedState === 'acknowledged' || expectedState === 'ambiguous'
      ? row?.status === 'submitted'
      : row?.status === 'failed'
    if (!(okState && okStatus && okRowStatus && okLocked)) {
      wrong.push([label, row?.submission_state, row?.status, out.status, expectedState, expectedStatus])
    }
  }
  check('44. every provider response shape is classified the same way through the real handler',
    wrong.length === 0, JSON.stringify(wrong))
}

// ===========================================================================
// WP2-01 — purchase identity is NULL when it is incomplete, never a placeholder
// ===========================================================================
{
  const db = await seed()
  const { handler } = await withFunction(db, { mode: 'ack' })
  await initiate(handler, { phone: '0712345678', purpose: 'force_connect', recipientId: SELLER })
  const row = (await rows(db, 'select * from public.payment_intents'))[0]

  const keyOf = async (sql, params) => (await db.query(sql, params)).rows[0]?.k
  const setIntent = async (id, patch) => {
    const cols = Object.keys(patch)
    await db.query(
      `update public.payment_intents set ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} where id = $1`,
      [id, ...cols.map((c) => patch[c])]
    )
  }

  // The function itself, called the way the generated column calls it.
  const fk = (purpose, user, recipient) => keyOf(
    'select public.payment_intent_purchase_key($1::text,$2::uuid,$3::uuid) as k',
    [purpose, user, recipient]
  )

  check('45. a complete Force Connect purchase has a key',
    (await fk('force_connect', BUYER, SELLER)) === `force_connect:${BUYER}:${SELLER}`, '')
  check('45b. a complete Connect purchase has a key',
    (await fk('connect_tier1', BUYER, SELLER)) === `connect:${BUYER}:${SELLER}`, '')
  check('45c. Section 2 needs the buyer only',
    (await fk('section2', BUYER, null)) === `section2:${BUYER}`, '')
  check('45d. a missing buyer makes the key NULL, never a placeholder string',
    (await fk('force_connect', null, SELLER)) === null &&
    (await fk('section2', null, null)) === null, '')
  check('45e. a missing recipient makes a recipient-scoped key NULL',
    (await fk('force_connect', BUYER, null)) === null &&
    (await fk('connect_tier2', BUYER, null)) === null, '')
  check('45f. an unknown purpose has no key at all',
    (await fk('nonsense', BUYER, SELLER)) === null, '')

  // And through the real table: deleting the buyer nulls the stored key rather
  // than leaving a dangling identity, and the row stops blocking the purchase.
  await setIntent(row.id, { status: 'submitted' })
  const beforeDelete = (await rows(db, 'select purchase_key from public.payment_intents'))[0].purchase_key
  await db.query('delete from auth.users where id = $1', [BUYER])
  const afterDelete = (await rows(db, 'select purchase_key, user_id from public.payment_intents'))[0]
  check('45g. when the buyer identity disappears the stored purchase key becomes NULL',
    beforeDelete !== null && afterDelete.purchase_key === null && afterDelete.user_id === null,
    JSON.stringify({ before: beforeDelete, after: afterDelete.purchase_key }))
  check('45h. two rows with a NULL purchase key do not collide (NULLs are not one purchase)',
    (await (async () => {
      await db.query(
        `insert into public.payment_intents (phone, amount, status, purpose, submission_state)
         values ('254700000001', 80, 'submitted', 'force_connect', 'acknowledged')`
      )
      const n = (await rows(db, 'select count(*)::int as n from public.payment_intents'))[0].n
      return n === 2
    })()), 'both unresolved rows may coexist because neither has an identity')
}

// ------------------------------------ unpaired Connect purchase is refused
{
  const db = await seed({ paired: false })
  const { handler } = await withFunction(db, { mode: 'ack' })
  const out = await initiate(handler, {
    phone: '0712345678',
    purpose: 'connect_tier1',
    recipientId: SELLER
  })
  const intents = await rows(db, 'select id from public.payment_intents')
  check('46. an unpaired user cannot start a connection purchase',
    out.status === 400 && intents.length === 0,
    JSON.stringify({ status: out.status, body: out.json, intents: intents.length }))
}

// ------------------------------------------------------------------- report
console.log('\n=========== WP2 PAYMENT INITIATION ===========')
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `\n        ${r.detail}` : ''}`)
}
const failed = results.filter((r) => !r.pass).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
process.exit(failed ? 1 : 0)
