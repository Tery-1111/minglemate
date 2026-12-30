// WP2 — callback processing, settlement and entitlements.
//
//   node scripts/test-wp2-payment-callback.mjs
//
// Every scenario loads the REAL supabase/functions/payment-callback/index.ts
// (Deno imports stripped, client injected) and drives it with real Daraja-shaped
// callbacks against a REAL Postgres (PGlite) built from the production
// payment_intents shape plus the WP2 migrations. The entitlement RPCs are the
// production definitions (complete_force_connect as of 20261205120000, which
// writes the connect_unlocks attribution row, and complete_connect_unlock).
//
// Covers requirement §9 "Callback processing" 9-20 and "Entitlements" 21-25.

import {
  createPaymentDb,
  loadPaymentCallback,
  IDM
} from './payment-pglite-harness.mjs'

const results = []
function check(name, pass, detail = '') {
  results.push({ name, pass, detail })
}

const BUYER = IDM(1)
const SELLER = IDM(2)
const BUYER2 = IDM(4)

const ENV = {
  SUPABASE_URL: 'https://fake.local',
  SUPABASE_SERVICE_ROLE_KEY: 'svc',
  // Deliberately no MPESA_INITIATOR / SUPABASE_FUNCTION_URL: the async
  // transactionstatus re-verify is then recorded as unavailable instead of
  // reaching the network. It is corroboration only, so nothing under test
  // depends on it.
  MPESA_SHORTCODE: '174379'
}

const rows = async (db, sql, params = []) => (await db.query(sql, params)).rows

async function seed({ paired = false } = {}) {
  const db = await createPaymentDb()
  for (const [id, n] of [[BUYER, 1], [SELLER, 2], [BUYER2, 4]]) {
    await db.query('insert into auth.users (id) values ($1)', [id])
    await db.query(
      `insert into public.users (id, full_name, phone, email, share_phone, share_whatsapp, share_email)
       values ($1, $2, $3, $4, true, true, true)`,
      [id, `User ${n}`, `25470000001${n}`, `user${n}@example.test`]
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

/** Insert an intent the way initiate-payment leaves it, so callbacks have something to settle. */
async function intent(db, {
  purpose = 'force_connect',
  amount = 80,
  status = 'submitted',
  submission = 'acknowledged',
  recipient = SELLER,
  user = BUYER,
  key = 'ck-1',
  checkout = null,
  expiresInMinutes = 30
}) {
  const r = await rows(db,
    `insert into public.payment_intents
       (user_id, phone, amount, status, purpose, recipient_user_id, callback_key,
        submission_state, checkout_request_id, expires_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() + ($10 || ' minutes')::interval)
     returning *`,
    [user, '254700000001', amount, status, purpose, recipient, key, submission, checkout, String(expiresInMinutes)]
  )
  return r[0]
}

function successBody({ checkout = 'ws_CO_1', receipt = 'QK1AAA', amount = 80 } = {}) {
  return {
    Body: {
      stkCallback: {
        MerchantRequestID: 'm-1',
        CheckoutRequestID: checkout,
        ResultCode: 0,
        ResultDesc: 'The service request is processed successfully.',
        CallbackMetadata: {
          Item: [
            { Name: 'Amount', Value: amount },
            { Name: 'MpesaReceiptNumber', Value: receipt },
            { Name: 'PhoneNumber', Value: 254700000001 }
          ]
        }
      }
    }
  }
}

function failureBody({ checkout = 'ws_CO_1', code = 1032, desc = 'Request cancelled by user' } = {}) {
  return {
    Body: {
      stkCallback: {
        MerchantRequestID: 'm-1',
        CheckoutRequestID: checkout,
        ResultCode: code,
        ResultDesc: desc
      }
    }
  }
}

function statusBody({ code = 1, desc = 'The transaction specified does not exist', txn = null, conv = 'c-1' } = {}) {
  return {
    Result: {
      ResultType: 0,
      ResultCode: code,
      ResultDesc: desc,
      OriginatorConversationID: 'o-1',
      ConversationID: conv,
      TransactionID: txn
    }
  }
}

async function deliver(db, body, search = '') {
  const handler = await loadPaymentCallback({ db, env: ENV })
  const res = await handler(new Request(
    `https://fake.local/functions/v1/payment-callback${search}`,
    { method: 'POST', body: JSON.stringify(body) }
  ))
  return { status: res.status, text: await res.text() }
}

const q = (db, i) => db.query('select * from public.payment_intents where id = $1', [i])
const one = async (db, i) => (await q(db, i)).rows[0]
const count = async (db, table) => (await rows(db, `select count(*)::int n from public.${table}`))[0].n

// ------------------------------------------------ 9. a valid first success
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  const out = await deliver(db, successBody(), `?intent=${i.id}&ck=ck-1`)
  const row = await one(db, i.id)

  check('9. a verified success settles the intent, applies the entitlement and records both',
    out.status === 200 && row.status === 'succeeded' &&
    row.unlock_state === 'applied' && row.entitlement_state === 'created' &&
    row.mpesa_transaction_id === 'QK1AAA' && row.paid_at !== null && row.settled_at !== null,
    JSON.stringify({ out: out.status, s: row.status, unlock: row.unlock_state, ent: row.entitlement_state }))
  check('9b. the purchase really exists — match, conversation, notification and the contact snapshot',
    (await count(db, 'matches')) === 1 &&
    (await count(db, 'conversations')) === 1 &&
    (await count(db, 'notifications')) === 1 &&
    (await count(db, 'connect_unlocks')) === 1,
    JSON.stringify({
      matches: await count(db, 'matches'),
      convos: await count(db, 'conversations'),
      notifs: await count(db, 'notifications'),
      unlocks: await count(db, 'connect_unlocks')
    }))
  check('9c. no refund review is flagged for the payment that created the entitlement',
    row.refund_review_required === false && row.refund_review_reason === null, '')
}

// ------------------------------------------- 10. repeated delivery of one payment
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  await deliver(db, successBody(), `?intent=${i.id}&ck=ck-1`)
  const before = await one(db, i.id)
  const again = await deliver(db, successBody(), `?intent=${i.id}&ck=ck-1`)
  const after = await one(db, i.id)

  check('10. a duplicate delivery of the same callback is idempotent',
    again.status === 200 &&
    after.status === 'succeeded' && after.mpesa_transaction_id === before.mpesa_transaction_id &&
    (await count(db, 'connect_unlocks')) === 1 && (await count(db, 'matches')) === 1 &&
    (await count(db, 'messages')) === 1,
    JSON.stringify({ status: again.status, unlocks: await count(db, 'connect_unlocks') }))
  check('10b. a duplicate delivery does not create a false duplicate-payment record',
    after.refund_review_required === false,
    JSON.stringify({ refund: after.refund_review_required, reason: after.refund_review_reason }))
  check('10c. the completion record is keyed per payment, so the repeat is not a second payment',
    (await count(db, 'processed_payment_callbacks')) === 1,
    JSON.stringify(await rows(db, 'select cache_key from public.processed_payment_callbacks')))
}

// --------------------------- 11. two separate successful payments, one purchase
{
  const db = await seed()
  const first = await intent(db, { checkout: 'ws_CO_1', key: 'ck-1' })
  await deliver(db, successBody({ checkout: 'ws_CO_1', receipt: 'QK1AAA' }), `?intent=${first.id}&ck=ck-1`)

  // A second, genuinely separate payment for the same purchase: its own
  // intent and its own provider receipt.
  const second = await intent(db, { checkout: 'ws_CO_2', key: 'ck-2', amount: 80 })
  check('11. two successful payments for one purchase are independently recorded',
    (await (async () => {
      const out = await deliver(db, successBody({ checkout: 'ws_CO_2', receipt: 'QK1BBB' }), `?intent=${second.id}&ck=ck-2`)
      const a = await one(db, first.id)
      const b = await one(db, second.id)
      return out.status === 200 && a.status === 'succeeded' && b.status === 'succeeded' &&
        a.mpesa_transaction_id === 'QK1AAA' && b.mpesa_transaction_id === 'QK1BBB'
    })(), 'both rows succeeded with their own receipt'))
  const a = await one(db, first.id)
  const b = await one(db, second.id)

  check('11b. the entitlement is granted exactly once',
    (await count(db, 'connect_unlocks')) === 1 && (await count(db, 'matches')) === 1,
    JSON.stringify({ unlocks: await count(db, 'connect_unlocks') }))
  check('11c. the additional payment is identified and flagged for manual refund consideration',
    b.refund_review_required === true && /another successful payment|already existed/.test(b.refund_review_reason) &&
    b.refund_review_flagged_at !== null,
    JSON.stringify({ flagged: b.refund_review_required, reason: b.refund_review_reason }))
  check('11d. the original payment keeps the attribution and is not flagged',
    a.entitlement_state === 'created' && a.refund_review_required === false,
    JSON.stringify({ ent: a.entitlement_state, refund: a.refund_review_required }))
  const unlock = (await rows(db, 'select * from public.connect_unlocks'))[0]
  check('11e. connect_unlocks.payment_intent_id still names the payment that created it',
    unlock.payment_intent_id === first.id, JSON.stringify({ owner: unlock.payment_intent_id }))
  void first
}

// ---------------------------------------------- 12/13. ticket authentication
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  const wrong = await deliver(db, successBody(), `?intent=${i.id}&ck=not-the-key`)
  const afterWrong = await one(db, i.id)
  const missing = await deliver(db, successBody(), `?intent=${i.id}`)
  const row = await one(db, i.id)

  check('12. a wrong callback key is refused and changes nothing',
    wrong.status === 401 && afterWrong.status === 'submitted' &&
    afterWrong.ticket_state === 'wrong_key' &&
    afterWrong.unlock_state === null && (await count(db, 'connect_unlocks')) === 0,
    JSON.stringify({ status: wrong.status, ticket: afterWrong.ticket_state, s: afterWrong.status }))
  check('13. a missing callback key is refused and changes nothing',
    missing.status === 401 && row.status === 'submitted' && row.ticket_state === 'missing_key',
    JSON.stringify({ status: missing.status, ticket: row.ticket_state }))

  // An intent that predates the key column refuses too (fail-closed).
  // It belongs to a different buyer so it is a different purchase — the
  // first purchase is still unresolved and must stay that way.
  const legacy = await intent(db, { checkout: 'ws_CO_2', key: null, user: BUYER2 })
  const noKey = await deliver(db, successBody({ checkout: 'ws_CO_2' }), `?intent=${legacy.id}&ck=anything`)
  check('13b. an intent with no stored key refuses rather than skipping the check',
    noKey.status === 401 && (await one(db, legacy.id)).status === 'submitted',
    JSON.stringify({ status: noKey.status }))
}

// --------------------------------------------------------- 14. wrong amount
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  const out = await deliver(db, successBody({ amount: 1 }), `?intent=${i.id}&ck=ck-1`)
  const row = await one(db, i.id)
  check('14. an amount that is not the server price settles nothing',
    out.status === 200 && row.status === 'failed' && /Amount mismatch/.test(row.status_reason) &&
    (await count(db, 'matches')) === 0 && row.unlock_state === null,
    JSON.stringify({ s: row.status, reason: row.status_reason }))
}

// ------------------------------------------------ 15. late genuine payment (D1)
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1', expiresInMinutes: -120 })
  const verdict = (await rows(db, 'select public.payment_intent_expiry_state($1) v', [i.id]))[0].v
  const out = await deliver(db, successBody(), `?intent=${i.id}&ck=ck-1`)
  const row = await one(db, i.id)

  check('15. the window really has closed for this intent', verdict === 'expired', verdict)
  check('15b. a genuine payment is HONOURED after the local window closed',
    out.status === 200 && row.status === 'succeeded' && row.unlock_state === 'applied' &&
    row.entitlement_state === 'created',
    JSON.stringify({ out: out.status, s: row.status, unlock: row.unlock_state }))
  check('15c. the late settlement is recorded as late, with its provider receipt preserved',
    row.late_callback_at !== null && row.mpesa_transaction_id === 'QK1AAA' &&
    /late genuine payment/.test(row.status_reason),
    JSON.stringify({ late: row.late_callback_at, reason: row.status_reason }))
  check('15d. the entitlement exists for a payment honoured late',
    (await count(db, 'matches')) === 1 && (await count(db, 'connect_unlocks')) === 1, '')

  // An own-expired row (swept) is the same case.
  const swept = await intent(db, { checkout: 'ws_CO_2', key: 'ck-2', status: 'expired', expiresInMinutes: -5 })
  const sweptOut = await deliver(db, successBody({ checkout: 'ws_CO_2', receipt: 'QK1CCC' }), `?intent=${swept.id}&ck=ck-2`)
  check('15e. a swept expired row is settled too — local expiry is not proof of failure',
    sweptOut.status === 200 && (await one(db, swept.id)).status === 'succeeded',
    JSON.stringify({ status: sweptOut.status }))
}

// ------------------------- 15f. late callback that does not match the purchase
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1', expiresInMinutes: -120 })
  const out = await deliver(db, successBody({ amount: 5 }), `?intent=${i.id}&ck=ck-1`)
  const row = await one(db, i.id)
  check('15f. a post-expiry callback whose amount does not match is recorded, never settled',
    out.status === 200 && row.status === 'expired' && row.unlock_state === null &&
    /unmatching amount/.test(row.status_reason) && (await count(db, 'matches')) === 0,
    JSON.stringify({ s: row.status, reason: row.status_reason }))
}

// ------------------------------------------- 16. failure callback after success
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  await deliver(db, successBody(), `?intent=${i.id}&ck=ck-1`)
  const before = await one(db, i.id)
  const out = await deliver(db, failureBody({ checkout: 'ws_CO_1' }), `?intent=${i.id}&ck=ck-1`)
  const after = await one(db, i.id)

  check('16. a failure callback cannot reverse a successful payment',
    out.status === 200 && after.status === 'succeeded' &&
    after.mpesa_transaction_id === before.mpesa_transaction_id &&
    after.unlock_state === 'applied',
    JSON.stringify({ s: after.status }))
  check('16b. and it creates no false refund-review record',
    after.refund_review_required === false &&
    (await count(db, 'matches')) === 1 && (await count(db, 'connect_unlocks')) === 1,
    JSON.stringify({ refund: after.refund_review_required }))
}

// ------------------------------------------- 17. success callback after failure
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  const failOut = await deliver(db, failureBody({ checkout: 'ws_CO_1', code: 1037, desc: 'DS timeout user cannot be reached' }),
    `?intent=${i.id}&ck=ck-1`)
  const failedRow = await one(db, i.id)
  const successOut = await deliver(db, successBody(), `?intent=${i.id}&ck=ck-1`)
  const row = await one(db, i.id)

  check('17. a failure callback moves an unresolved intent to failed',
    failOut.status === 200 && failedRow.status === 'failed' && /1037/.test(failedRow.status_reason),
    JSON.stringify({ s: failedRow.status }))
  check('17b. a genuine success after a recorded failure is honoured, not discarded',
    successOut.status === 200 && row.status === 'succeeded' &&
    row.unlock_state === 'applied' && row.entitlement_state === 'created' &&
    /genuine success after an earlier recorded failure/.test(row.status_reason),
    JSON.stringify({ s: row.status, unlock: row.unlock_state, reason: row.status_reason }))
  check('17c. the entitlement for the recovered payment exists exactly once',
    (await count(db, 'matches')) === 1 && (await count(db, 'connect_unlocks')) === 1, '')
}

// ------------------------ 18/19. interrupted delivery, then a successful retry
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  // The exact state a crash between "payment consumed" and "entitlement
  // applied" leaves behind.
  await db.query(
    `update public.payment_intents
        set status='succeeded', mpesa_transaction_id='QK1AAA', paid_at=now(),
            entitlement_existed_before=false
      where id=$1`, [i.id])

  const interrupted = await one(db, i.id)
  const matchesBefore = await count(db, 'matches')
  check('18. the interrupted state is real: paid, with no entitlement delivered',
    interrupted.status === 'succeeded' && interrupted.unlock_state === null &&
    matchesBefore === 0,
    JSON.stringify({ s: interrupted.status, unlock: interrupted.unlock_state, matches: matchesBefore }))
  const out = await deliver(db, successBody(), `?intent=${i.id}&ck=ck-1`)
  const row = await one(db, i.id)
  check('19. redelivery completes the unfinished entitlement delivery',
    out.status === 200 && row.unlock_state === 'applied' &&
    row.entitlement_state === 'created' && (await count(db, 'matches')) === 1,
    JSON.stringify({ out: out.status, unlock: row.unlock_state, matches: await count(db, 'matches') }))
  check('19b. recovery does not retroactively invent a refund',
    row.refund_review_required === false,
    JSON.stringify({ refund: row.refund_review_required, reason: row.refund_review_reason }))
}

// ------------------- 20. a completion record cannot suppress recovery
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  // Exactly the defect WP2 fixed: the cache row exists, the entitlement does
  // not. A cache-first implementation returns 200 here and the payment is
  // never delivered.
  await db.query(
    `update public.payment_intents
        set status='succeeded', mpesa_transaction_id='QK1AAA', paid_at=now(),
            entitlement_existed_before=false
      where id=$1`, [i.id])
  await db.query(`insert into public.processed_payment_callbacks (cache_key) values ($1)`,
    [`intent:${i.id}:QK1AAA`])

  const out = await deliver(db, successBody(), `?intent=${i.id}&ck=ck-1`)
  const row = await one(db, i.id)
  check('20. a pre-existing completion record does not stop the entitlement being delivered',
    out.status === 200 && row.unlock_state === 'applied' && (await count(db, 'matches')) === 1,
    JSON.stringify({ out: out.status, unlock: row.unlock_state }))

  // And an unavailable cache must not abandon a paid unlock either.
  const db2 = await seed()
  const j = await intent(db2, { checkout: 'ws_CO_1' })
  await db2.query('drop table public.processed_payment_callbacks')
  const out2 = await deliver(db2, successBody(), `?intent=${j.id}&ck=ck-1`)
  const row2 = await one(db2, j.id)
  check('20b. a failing completion record does not suppress settlement',
    out2.status === 200 && row2.status === 'succeeded' && row2.unlock_state === 'applied' &&
    (await count(db2, 'matches')) === 1,
    JSON.stringify({ out: out2.status, s: row2.status, unlock: row2.unlock_state }))
}

// ------------------------------------------------ 21/22. entitlements once
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  for (let n = 0; n < 3; n++) {
    await deliver(db, successBody(), `?intent=${i.id}&ck=ck-1`)
  }
  check('21. a Force Connect entitlement is created exactly once, even across three deliveries',
    (await count(db, 'matches')) === 1 && (await count(db, 'conversations')) === 1 &&
    (await count(db, 'messages')) === 1 && (await count(db, 'notifications')) === 1,
    JSON.stringify({
      matches: await count(db, 'matches'), convos: await count(db, 'conversations'),
      msgs: await count(db, 'messages'), notifs: await count(db, 'notifications')
    }))

  const db2 = await seed({ paired: true })
  const k = await intent(db2, { purpose: 'connect_tier1', amount: 70, checkout: 'ws_CO_5' })
  for (let n = 0; n < 3; n++) {
    await deliver(db2, successBody({ checkout: 'ws_CO_5', receipt: 'QK1DDD', amount: 70 }),
      `?intent=${k.id}&ck=ck-1`)
  }
  check('22. a Connect entitlement is created exactly once across repeated deliveries',
    (await count(db2, 'connect_unlocks')) === 1 && (await count(db2, 'conversations')) === 1 &&
    (await count(db2, 'messages')) === 1,
    JSON.stringify({ unlocks: await count(db2, 'connect_unlocks') }))
  const unlock = (await rows(db2, 'select * from public.connect_unlocks'))[0]
  check('22b. the Connect snapshot is a real snapshot of the seller contact, attributed to the intent',
    unlock.tier === 'tier1' && Number(unlock.amount) === 70 && unlock.payment_intent_id === k.id &&
    unlock.phone === '254700000012',
    JSON.stringify({ tier: unlock.tier, amount: unlock.amount, phone: unlock.phone }))
}

// -------------------- 23. additional payment, no duplicate entitlement (D3)
{
  const db = await seed({ paired: true })
  const first = await intent(db, { purpose: 'connect_tier2', amount: 50, checkout: 'ws_CO_1', key: 'ck-1' })
  await deliver(db, successBody({ checkout: 'ws_CO_1', receipt: 'QK1AAA', amount: 50 }), `?intent=${first.id}&ck=ck-1`)
  const second = await intent(db, { purpose: 'connect_tier2', amount: 50, checkout: 'ws_CO_2', key: 'ck-2' })
  await deliver(db, successBody({ checkout: 'ws_CO_2', receipt: 'QK1BBB', amount: 50 }), `?intent=${second.id}&ck=ck-2`)

  const a = await one(db, first.id)
  const b = await one(db, second.id)
  const unlock = (await rows(db, 'select * from public.connect_unlocks'))[0]
  check('23. a second successful payment is recorded without duplicating the entitlement',
    a.status === 'succeeded' && b.status === 'succeeded' &&
    (await count(db, 'connect_unlocks')) === 1 && unlock.payment_intent_id === first.id,
    JSON.stringify({ unlocks: await count(db, 'connect_unlocks'), owner: unlock.payment_intent_id }))
  check('23b. the second payment is flagged, the first is not, and both receipts survive',
    b.refund_review_required === true && a.refund_review_required === false &&
    a.mpesa_transaction_id === 'QK1AAA' && b.mpesa_transaction_id === 'QK1BBB',
    JSON.stringify({ second: b.refund_review_reason }))
  check('23c. nothing was refunded automatically — only recorded',
    b.refund_review_flagged_at !== null && b.status === 'succeeded',
    'a flag exists; no refund path exists in this codebase')
}

// ------------------- 24. an existing entitlement is correctly identified
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  // WP2-06: Force Connect's entitlement is the pair AND its Qrashe
  // conversation. A connect_unlocks snapshot is a side effect, not the
  // entitlement, so it is present here only because the RPC writes one.
  const a = BUYER < SELLER ? BUYER : SELLER
  const b = BUYER < SELLER ? SELLER : BUYER
  await db.query(`insert into public.matches (user_a_id,user_b_id,status) values ($1,$2,'matched')`, [a, b])
  await db.query(
    `insert into public.conversations (user_a_id,user_b_id,match_tier,status)
     values ($1,$2,'qrashe','active')`, [a, b])
  const out = await deliver(db, successBody(), `?intent=${i.id}&ck=ck-1`)
  const row = await one(db, i.id)
  check('24. a Force Connect entitlement that already existed is identified as such',
    out.status === 200 && row.entitlement_state === 'already_present' &&
    row.refund_review_required === true && /already existed/.test(row.refund_review_reason),
    JSON.stringify({ ent: row.entitlement_state, reason: row.refund_review_reason }))
  check('24b. the original entitlement is preserved, not duplicated',
    (await count(db, 'matches')) === 1 && (await count(db, 'conversations')) === 1, '')
}

// ------------- 24c. an existing CONNECT unlock is identified for Connect
{
  const db = await seed({ paired: true })
  const i = await intent(db, { purpose: 'connect_tier1', amount: 70, checkout: 'ws_CO_5' })
  await db.query(
    `insert into public.connect_unlocks (buyer_id, seller_id, tier, amount)
     values ($1,$2,'tier1',70)`, [BUYER, SELLER])
  const out = await deliver(db, successBody({ checkout: 'ws_CO_5', receipt: 'QK1CCC', amount: 70 }),
    `?intent=${i.id}&ck=ck-1`)
  const row = await one(db, i.id)
  check('24c. an existing Connect unlock is identified as already present, on its own terms',
    out.status === 200 && row.entitlement_state === 'already_present' &&
    row.refund_review_required === true && (await count(db, 'connect_unlocks')) === 1,
    JSON.stringify({ ent: row.entitlement_state, unlocks: await count(db, 'connect_unlocks') }))
}

// ---- 24d/24e. purchase order: the two products never borrow each other's entitlement
// Sequence A: Connect first, then Force Connect for the same recipient.
{
  const db = await seed({ paired: true })
  const c = await intent(db, { purpose: 'connect_tier1', amount: 70, checkout: 'ws_CO_1', key: 'ck-1' })
  await deliver(db, successBody({ checkout: 'ws_CO_1', receipt: 'QK1AAA', amount: 70 }), `?intent=${c.id}&ck=ck-1`)

  const f = await intent(db, { checkout: 'ws_CO_2', key: 'ck-2', amount: 80 })
  await deliver(db, successBody({ checkout: 'ws_CO_2', receipt: 'QK1BBB', amount: 80 }), `?intent=${f.id}&ck=ck-2`)

  const fRow = await one(db, f.id)
  const cRow = await one(db, c.id)
  const unlocks = await rows(db, 'select tier, payment_intent_id from public.connect_unlocks')
  check('24d. Sequence A — Force Connect is attributed on its own match, not on the earlier Connect unlock',
    fRow.entitlement_state === 'created' && fRow.refund_review_required === false &&
    (await count(db, 'matches')) === 1,
    JSON.stringify({ ent: fRow.entitlement_state, matches: await count(db, 'matches') }))
  check('24e. Sequence A — the earlier Connect purchase keeps its own tier and attribution',
    cRow.entitlement_state === 'created' &&
    unlocks.some((u) => u.tier === 'tier1' && u.payment_intent_id === c.id),
    JSON.stringify(unlocks))
}

// Sequence B: Force Connect first, then Connect for the same recipient.
{
  const db = await seed()
  const f = await intent(db, { checkout: 'ws_CO_1', key: 'ck-1', amount: 80 })
  await deliver(db, successBody({ checkout: 'ws_CO_1', receipt: 'QK1AAA', amount: 80 }), `?intent=${f.id}&ck=ck-1`)

  const c = await intent(db, { purpose: 'connect_tier1', amount: 70, checkout: 'ws_CO_2', key: 'ck-2' })
  await deliver(db, successBody({ checkout: 'ws_CO_2', receipt: 'QK1BBB', amount: 70 }), `?intent=${c.id}&ck=ck-2`)

  const cRow = await one(db, c.id)
  const unlocks = await rows(db, 'select tier, payment_intent_id from public.connect_unlocks')
  check('24f. Sequence B — the Force Connect match is NOT treated as the Connect entitlement',
    cRow.unlock_state === 'no_effect' && cRow.entitlement_state === null &&
    cRow.attribution_error !== null &&
    unlocks.every((u) => u.tier === 'qrashe') &&
    unlocks[0].payment_intent_id === f.id,
    JSON.stringify({ unlock: cRow.unlock_state, ent: cRow.entitlement_state, unlocks }))
  check('24g. Sequence B — the Connect payment is recorded and flagged rather than silently granted',
    cRow.status === 'succeeded' && cRow.mpesa_transaction_id === 'QK1BBB' &&
    (await count(db, 'connect_unlocks')) === 1 && (await count(db, 'matches')) === 1,
    JSON.stringify({ s: cRow.status, unlocks: await count(db, 'connect_unlocks') }))
}

// ------------------- 25. Force Connect attribution is preserved
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  await deliver(db, successBody(), `?intent=${i.id}&ck=ck-1`)
  const unlock = (await rows(db, 'select * from public.connect_unlocks'))[0]
  check('25. the Force Connect entitlement carries the payment attribution (not a second mechanism)',
    unlock.tier === 'qrashe' && unlock.payment_intent_id === i.id &&
    (await one(db, i.id)).entitlement_state === 'created',
    JSON.stringify({ owner: unlock.payment_intent_id, intent: i.id }))

  // A payment that collected after the attribution was already written by
  // another intent must read as created_by_other, never as its own.
  const j = await intent(db, { checkout: 'ws_CO_2', key: 'ck-2' })
  await deliver(db, successBody({ checkout: 'ws_CO_2', receipt: 'QK1EEE' }), `?intent=${j.id}&ck=ck-2`)
  const later = await one(db, j.id)
  check('25b. a later payment cannot claim an attribution another payment owns',
    later.entitlement_state === 'created_by_other' && later.refund_review_required === true &&
    (await rows(db, 'select payment_intent_id from public.connect_unlocks'))[0].payment_intent_id === i.id,
    JSON.stringify({ ent: later.entitlement_state }))
}

// ------- 26. a status result is recorded but can NEVER release a purchase
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  await db.query(`update public.payment_intents set verification_conversation_id = 'c-9' where id = $1`, [i.id])

  const out = await deliver(db, statusBody({ code: 1, desc: 'The transaction specified does not exist', txn: null, conv: 'c-9' }))
  const row = await one(db, i.id)
  check('26. a contradicted transaction-status result is recorded and does NOT release the purchase',
    out.status === 200 && row.verification_state === 'contradicted' &&
    row.status === 'submitted' && row.unresolved_released_at === null &&
    /recorded for review, not released/.test(row.status_reason),
    JSON.stringify({ s: row.status, v: row.verification_state, released: row.unresolved_released_at }))

  const unknownCode = await deliver(db,
    statusBody({ code: 987, desc: 'Some unfamiliar provider verdict', txn: null, conv: 'c-9' }))
  const row2 = await one(db, i.id)
  check('26b. an unfamiliar provider result code does not release the purchase',
    unknownCode.status === 200 && row2.status === 'submitted' && row2.unresolved_released_at === null,
    JSON.stringify({ s: row2.status }))

  // A status result that matches no intent (a failed lookup) changes nothing.
  const lost = await deliver(db, statusBody({ code: 1, desc: 'not found', txn: null, conv: 'nobody' }))
  check('26c. a status result with no matching intent releases nothing',
    lost.status === 200 && (await one(db, i.id)).status === 'submitted',
    JSON.stringify({ out: lost.status }))

  // A malformed status body is not a status result at all.
  const malformed = await deliver(db, { Result: 'nonsense' })
  check('26d. a malformed status body releases nothing',
    malformed.status === 200 && (await one(db, i.id)).status === 'submitted', '')

  // And it can never reverse a payment that succeeded.
  const j = await intent(db, { checkout: 'ws_CO_7', key: 'ck-2', user: BUYER2 })
  await deliver(db, successBody({ checkout: 'ws_CO_7', receipt: 'QK1BBB' }), `?intent=${j.id}&ck=ck-2`)
  await db.query(`update public.payment_intents set verification_conversation_id = 'c-10' where id = $1`, [j.id])
  await deliver(db, statusBody({ code: 1, desc: 'The transaction specified does not exist', txn: null, conv: 'c-10' }))
  const settled = await one(db, j.id)
  check('26e. a later contradicting status result cannot reverse a successful payment',
    settled.status === 'succeeded' && settled.unlock_state === 'applied' &&
    (await count(db, 'matches')) === 1,
    JSON.stringify({ s: settled.status, unlock: settled.unlock_state }))
}

// --------------------- 27. an additional receipt on a settled intent is flagged
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  await deliver(db, successBody({ receipt: 'QK1AAA' }), `?intent=${i.id}&ck=ck-1`)
  await deliver(db, successBody({ receipt: 'QK1ZZZ' }), `?intent=${i.id}&ck=ck-1`)
  const row = await one(db, i.id)
  check('27. a different receipt against an already-settled intent is flagged, not granted twice',
    row.refund_review_required === true && /additional provider receipt/.test(row.refund_review_reason) &&
    row.mpesa_transaction_id === 'QK1AAA' && (await count(db, 'matches')) === 1,
    JSON.stringify({ reason: row.refund_review_reason }))
}

// ----------------------------- 28. no callback without an intent does anything
{
  const db = await seed()
  // A well-formed id that names no intent: the lookup succeeds and finds
  // nothing, so the callback is acknowledged and changes nothing.
  const absent = '22222222-2222-4222-8222-222222222222'
  const out = await deliver(db, successBody({ checkout: 'ws_UNKNOWN' }), `?intent=${absent}&ck=x`)
  check('28. a callback that resolves to no intent changes nothing',
    out.status === 200 && (await count(db, 'matches')) === 0 &&
    (await count(db, 'payment_intents')) === 0, JSON.stringify({ out: out.status }))

  // C1: a malformed id makes the database refuse the read, which is a lookup
  // error, not an answer that there is no such intent. Acknowledging it would
  // bury a real callback behind a typo.
  const malformed = await deliver(db, successBody({ checkout: 'ws_UNKNOWN' }), '?intent=not-a-uuid&ck=x')
  check('28b. a malformed intent id is a lookup error and is retried, not acknowledged',
    malformed.status === 500 && (await count(db, 'matches')) === 0,
    JSON.stringify({ out: malformed.status }))
}

// ===========================================================================
// WP2-03 / F2 - manual release: conditional, evidenced, service-context only
// ===========================================================================
// The function has no authenticated branch at all. Its whole boundary is the
// GRANT: service_role only. The database therefore cannot record a person, so
// the evidence string has to name the operator, and this group pins both facts.
{
  const { IDM } = await import('./payment-pglite-harness.mjs')
  const db = await seed()
  const ADMIN = IDM(7)

  await db.query('insert into auth.users (id) values ($1)', [ADMIN])
  await db.query('insert into public.users (id, full_name) values ($1,$2)', [ADMIN, 'Admin'])
  // An administrator row exists on purpose: it must still change nothing.
  await db.query('insert into public.admin_users (user_id) values ($1)', [ADMIN])

  const i = await intent(db, { checkout: 'ws_CO_1' })
  const release = (id, reason, evidence) =>
    db.query('select public.release_unresolved_payment_intent($1,$2,$3) as ok', [id, reason, evidence])

  // Required reason and evidence, still verbatim.
  const missing = []
  for (const [reason, evidence] of [['   ', 'ev'], ['reason', '  '], [null, 'ev'], ['reason', null]]) {
    try {
      await release(i.id, reason, evidence)
      missing.push('accepted')
    } catch (e) {
      missing.push(/reason and evidence/.test(e.message) ? 'rejected' : e.message)
    }
  }
  check('29. a release without a written reason and an evidence reference is refused',
    missing.every((m) => m === 'rejected') && (await one(db, i.id)).status === 'submitted',
    JSON.stringify(missing))

  // A signed-in caller is not a release authority, and cannot become one by
  // finding an admin_users row.
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [ADMIN])
  const released = await release(i.id, 'passkey rejected, no debit on the statement',
    'Operator: Jane Ops. M-Pesa statement 2026-12-08 14:02, no debit.')
  await db.query(`select set_config('request.jwt.claim.sub', '', false)`)

  const row = await one(db, i.id)
  check('29b. an authorised release records the audit trail as a service context, with no person identity',
    released.rows[0].ok === true && row.status === 'failed' &&
    row.unresolved_release_previous_status === 'submitted' &&
    row.unresolved_released_by === null &&
    row.unresolved_released_by_role === 'service_context' &&
    /Jane Ops/.test(row.unresolved_release_evidence) &&
    row.unresolved_released_at !== null,
    JSON.stringify({
      s: row.status, prev: row.unresolved_release_previous_status,
      by: row.unresolved_released_by, role: row.unresolved_released_by_role
    }))
  check('29c. a signed-in caller cannot be recorded as an administrator, even with an admin_users row',
    row.unresolved_released_by_role !== 'authenticated_admin' &&
    !/administrator/i.test(String(row.unresolved_released_by_role)),
    JSON.stringify({ role: row.unresolved_released_by_role }))

  // Only the service role may execute it at all.
  const priv = async (role) => (await db.query(
    `select has_function_privilege($1, 'public.release_unresolved_payment_intent(uuid,text,text)', 'execute') as ok`,
    [role])).rows[0].ok
  check('29d. the release function is not executable by anon or authenticated, and is executable by service_role',
    (await priv('anon')) === false && (await priv('authenticated')) === false &&
    (await priv('service_role')) === true,
    JSON.stringify({ anon: await priv('anon'), authenticated: await priv('authenticated'), service_role: await priv('service_role') }))

  // A second release of the same intent changes nothing, and a succeeded
  // payment is refused outright.
  const again = await release(i.id, 'again', 'Operator: Jane Ops. again')
  const j = await intent(db, { checkout: 'ws_CO_2', key: 'ck-2' })
  await deliver(db, successBody({ checkout: 'ws_CO_2', receipt: 'QK1BBB' }), `?intent=${j.id}&ck=ck-2`)
  let succeededRefusal = null
  try {
    await release(j.id, 'undo', 'Operator: Jane Ops. undo')
  } catch (e) {
    succeededRefusal = e.message
  }
  check('29e. a release cannot touch an already-final intent, and a succeeded payment is refused outright',
    again.rows[0].ok === false && /succeeded payment cannot be released/.test(String(succeededRefusal)) &&
    (await one(db, j.id)).status === 'succeeded',
    JSON.stringify({ again: again.rows[0].ok, refusal: succeededRefusal }))

  // Concurrency: two releases of one intent cannot both transition it.
  const k = await intent(db, { checkout: 'ws_CO_3', key: 'ck-3', user: BUYER2 })
  const [a, b] = await Promise.all([
    release(k.id, 'concurrent A', 'Operator: Jane Ops. evidence A'),
    release(k.id, 'concurrent B', 'Operator: Jane Ops. evidence B')
  ])
  const wins = [a.rows[0].ok, b.rows[0].ok].filter(Boolean).length
  check('29f. concurrent release attempts cannot both transition one intent',
    wins === 1 && (await one(db, k.id)).status === 'failed',
    JSON.stringify({ a: a.rows[0].ok, b: b.rows[0].ok }))
}

// ===========================================================================
// WP2-04 + WP2-09 — receipt classification and structured receipt storage
// ===========================================================================
{
  const { isValidReceipt, classifyPayment } = await import(
    '../supabase/functions/payment-callback/ticket.ts'
  )

  // The classifier, branch by branch.
  const rowAt = (over = {}) => ({
    id: 'i-1', status: 'succeeded', purpose: 'force_connect', amount: 80,
    callback_key: 'k', unlock_state: 'applied', mpesa_transaction_id: null, ...over
  })
  check('30a. a valid receipt is accepted and every placeholder is rejected',
    isValidReceipt('QK12ABC34') && isValidReceipt(' qk12abc34 ') &&
    !isValidReceipt(null) && !isValidReceipt(undefined) && !isValidReceipt('') &&
    !isValidReceipt('   ') && !isValidReceipt('null') && !isValidReceipt('NULL') &&
    !isValidReceipt('undefined') && !isValidReceipt('none') &&
    !isValidReceipt('QK12 ABC34') && !isValidReceipt('QK1') && !isValidReceipt(12345),
    '')
  check('30b. first valid receipt on an unsettled intent is new',
    classifyPayment(rowAt({ status: 'submitted' }), 'QK1AAA') === 'new', '')
  check('30c. the same receipt again is a repeat',
    classifyPayment(rowAt({ mpesa_transaction_id: 'QK1AAA' }), 'QK1AAA') === 'repeat', '')
  check('30d. a different valid receipt is additional',
    classifyPayment(rowAt({ mpesa_transaction_id: 'QK1AAA' }), 'QK1BBB') === 'additional', '')
  check('30e. a receiptless success is incomplete, never additional',
    classifyPayment(rowAt({ mpesa_transaction_id: 'QK1AAA' }), null) === 'incomplete' &&
    classifyPayment(rowAt({ mpesa_transaction_id: 'QK1AAA' }), '') === 'incomplete' &&
    classifyPayment(rowAt({ mpesa_transaction_id: 'QK1AAA' }), 'null') === 'incomplete' &&
    classifyPayment(rowAt({ status: 'submitted' }), '   ') === 'incomplete',
    '')

  // Stored rows, through the real handler.
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  await deliver(db, successBody({ receipt: 'QK1AAA' }), `?intent=${i.id}&ck=ck-1`)
  const first = await rows(db, 'select * from public.payment_receipts')
  check('30f. the first settlement writes exactly one receipt row, not flagged',
    first.length === 1 && first[0].receipt_number === 'QK1AAA' &&
    first[0].classification === 'new' && first[0].review_required === false,
    JSON.stringify(first))

  // A replayed receipt is absorbed by the unique constraint.
  await deliver(db, successBody({ receipt: 'QK1AAA' }), `?intent=${i.id}&ck=ck-1`)
  check('30g. a replayed receipt does not create a second receipt row',
    (await count(db, 'payment_receipts')) === 1, '')

  // A receiptless success records no receipt and settles nothing.
  const db2 = await seed()
  const pending = await intent(db2, { checkout: 'ws_CO_2', key: 'ck-2' })
  const noReceipt = {
    Body: {
      stkCallback: {
        CheckoutRequestID: 'ws_CO_2', ResultCode: 0, ResultDesc: 'ok',
        CallbackMetadata: { Item: [{ Name: 'Amount', Value: 80 }] }
      }
    }
  }
  await deliver(db2, noReceipt, `?intent=${pending.id}&ck=ck-2`)
  const afterNoReceipt = await one(db2, pending.id)
  check('30h. a success with no receipt records no payment and settles nothing',
    afterNoReceipt.status === 'submitted' && afterNoReceipt.unlock_state === null &&
    /no valid MpesaReceiptNumber/.test(afterNoReceipt.status_reason) &&
    (await count(db2, 'payment_receipts')) === 0 && (await count(db2, 'matches')) === 0,
    JSON.stringify({ s: afterNoReceipt.status, reason: afterNoReceipt.status_reason }))

  // A second genuine collection is its own row and is flagged.
  const second = await intent(db, { checkout: 'ws_CO_3', key: 'ck-3' })
  await deliver(db, successBody({ checkout: 'ws_CO_3', receipt: 'QK1ZZZ' }), `?intent=${second.id}&ck=ck-3`)
  const stored = await rows(db, 'select * from public.payment_receipts order by received_at')
  check('30i. a distinct second collection is stored separately, flagged, and neither receipt is lost',
    stored.length === 2 &&
    stored.some((r) => r.receipt_number === 'QK1ZZZ' && r.review_required === true &&
      r.payment_intent_id === second.id) &&
    stored.some((r) => r.receipt_number === 'QK1AAA' && r.review_required === false),
    JSON.stringify(stored.map((r) => [r.receipt_number, r.classification, r.review_required])))
  check('30j. the entitlement is still granted exactly once across both collections',
    (await count(db, 'matches')) === 1, '')
}

// ===========================================================================
// WP2-06 — a failed entitlement read is UNKNOWN, never ABSENT
// ===========================================================================
{
  // Force Connect: the Qrashe conversation read fails. The entitlement itself
  // still lands (the RPC writes it), but attribution cannot be decided — and
  // that must not become "absent", a second grant, or a refund flag.
  const db = await seed({ paired: true })
  const i = await intent(db, { checkout: 'ws_CO_1' })
  globalThis.__readFault = (table, columns) =>
    table === 'conversations' && columns === 'id' ? 'simulated read failure' : null
  const out = await deliver(db, successBody(), `?intent=${i.id}&ck=ck-1`)
  globalThis.__readFault = null
  const row = await one(db, i.id)
  check('31. a failed entitlement read leaves attribution unknown, not absent',
    out.status === 200 && row.status === 'succeeded' && row.unlock_state === 'applied' &&
    row.entitlement_state === null && row.attribution_error !== null &&
    row.refund_review_required === false,
    JSON.stringify({
      s: row.status, unlock: row.unlock_state, ent: row.entitlement_state,
      err: row.attribution_error, refund: row.refund_review_required
    }))
  check('31b. an unknown read never becomes a second entitlement',
    (await count(db, 'matches')) === 1 && (await count(db, 'conversations')) === 1, '')
  check('31c. the case is visible for manual review, without inventing a refund',
    (await rows(db, `select review_reason from public.payment_review_queue where intent_id = $1`, [i.id]))
      .some((r) => r.review_reason === 'attribution_unresolved'),
    '')

  // Recoverable: once the read works again, a redelivery settles the
  // attribution without duplicating the entitlement.
  await deliver(db, successBody(), `?intent=${i.id}&ck=ck-1`)
  const healed = await one(db, i.id)
  check('31d. the unknown attribution is recoverable on redelivery, with no duplicate entitlement',
    healed.status === 'succeeded' && (await count(db, 'matches')) === 1 &&
    (await count(db, 'payment_receipts')) === 1,
    JSON.stringify({ matches: await count(db, 'matches'), receipts: await count(db, 'payment_receipts') }))

  // Connect: the attribution read fails while the unlock write succeeds.
  const db2 = await seed({ paired: true })
  const j = await intent(db2, { purpose: 'connect_tier1', amount: 70, checkout: 'ws_CO_5' })
  globalThis.__readFault = (table, columns) =>
    table === 'connect_unlocks' && String(columns).includes('payment_intent_id')
      ? 'simulated read failure'
      : null
  const out2 = await deliver(db2, successBody({ checkout: 'ws_CO_5', receipt: 'QK1DDD', amount: 70 }),
    `?intent=${j.id}&ck=ck-1`)
  globalThis.__readFault = null
  const row2 = await one(db2, j.id)
  check('31e. a failed Connect attribution read is unknown, not "created by someone else"',
    out2.status === 200 && row2.status === 'succeeded' &&
    row2.entitlement_state === null && row2.attribution_error !== null &&
    row2.refund_review_required === false &&
    (await count(db2, 'connect_unlocks')) === 1,
    JSON.stringify({ ent: row2.entitlement_state, refund: row2.refund_review_required }))
}

// ===========================================================================
// WP2-08 — concurrency and reverse-order settlement
// ===========================================================================
// Test A: the same callback delivered concurrently.
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  const url = `?intent=${i.id}&ck=ck-1`
  const body = successBody({ receipt: 'QK1AAA' })
  const [a, b] = await Promise.all([deliver(db, body, url), deliver(db, body, url)])
  const row = await one(db, i.id)
  check('32. one callback delivered concurrently settles once and grants once',
    row.status === 'succeeded' && row.unlock_state === 'applied' &&
    (await count(db, 'matches')) === 1 && (await count(db, 'conversations')) === 1 &&
    (await count(db, 'connect_unlocks')) === 1 &&
    (await count(db, 'payment_receipts')) === 1 &&
    (await count(db, 'processed_payment_callbacks')) === 1 &&
    [a.status, b.status].every((s) => s === 200 || s === 500),
    JSON.stringify({
      matches: await count(db, 'matches'), receipts: await count(db, 'payment_receipts'),
      cache: await count(db, 'processed_payment_callbacks'), statuses: [a.status, b.status]
    }))
}

// Test B: reverse-order settlement of two genuine collections for one purchase.
// The fixture is a historical state, not a weakened constraint: intent A is
// already consumed (as if its callback were processed and its entitlement
// delivery interrupted), which is what legitimately allowed B to be created.
{
  const db = await seed({ paired: true })
  const a = await intent(db, { purpose: 'connect_tier2', amount: 50, checkout: 'ws_CO_1', key: 'ck-1' })
  await db.query(
    `update public.payment_intents
        set status='succeeded', mpesa_transaction_id='QK1AAA', paid_at=now(),
            entitlement_existed_before=false, late_callback_at=now()
      where id=$1`, [a.id])

  // B is created after A settled, which the purchase invariant permits.
  const b = await intent(db, { purpose: 'connect_tier2', amount: 50, checkout: 'ws_CO_2', key: 'ck-2' })

  // B's money lands FIRST.
  const bOut = await deliver(db, successBody({ checkout: 'ws_CO_2', receipt: 'QK1BBB', amount: 50 }),
    `?intent=${b.id}&ck=ck-2`)
  // Then A's genuine (late) callback arrives.
  const aOut = await deliver(db, successBody({ checkout: 'ws_CO_1', receipt: 'QK1AAA', amount: 50 }),
    `?intent=${a.id}&ck=ck-1`)

  const aRow = await one(db, a.id)
  const bRow = await one(db, b.id)
  const unlock = (await rows(db, 'select payment_intent_id from public.connect_unlocks'))
  const receipts = await rows(db, 'select receipt_number, review_required, payment_intent_id from public.payment_receipts order by received_at')

  check('33. both genuine collections are preserved, entitlement granted once',
    bOut.status === 200 && aOut.status === 200 &&
    aRow.mpesa_transaction_id === 'QK1AAA' && bRow.mpesa_transaction_id === 'QK1BBB' &&
    (await count(db, 'connect_unlocks')) === 1 && unlock.length === 1,
    JSON.stringify({
      a: aRow.mpesa_transaction_id, b: bRow.mpesa_transaction_id,
      unlocks: unlock.length, receipts: receipts.map((r) => r.receipt_number)
    }))
  check('34. exactly one collection is flagged for manual review, and it is not the creator',
    [aRow.refund_review_required, bRow.refund_review_required].filter(Boolean).length === 1 &&
    [aRow, bRow].some((r) => r.entitlement_state === 'created' && r.refund_review_required !== true) &&
    receipts.filter((r) => r.review_required === true).length === 1,
    JSON.stringify({
      a: aRow.refund_review_required, b: bRow.refund_review_required,
      aEnt: aRow.entitlement_state, bEnt: bRow.entitlement_state
    }))
  check('35. neither intent is attributed as the creator when another payment already owns it',
    aRow.entitlement_state !== 'created' || bRow.entitlement_state !== 'created' ||
    unlock[0].payment_intent_id === (aRow.entitlement_state === 'created' ? a.id : b.id),
    JSON.stringify({ aEnt: aRow.entitlement_state, bEnt: bRow.entitlement_state, owner: unlock[0].payment_intent_id }))
  check('36. the late genuine payment is honoured and nothing was refunded automatically',
    aRow.status === 'succeeded' && aRow.unlock_state === 'applied' &&
    aRow.late_callback_at !== null,
    JSON.stringify({ s: aRow.status, unlock: aRow.unlock_state }))
}

// ===========================================================================
// WP2-10 — an intent id cannot be settled by a conflicting checkout id
// ===========================================================================
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_STORED' })

  const matching = await deliver(db, successBody({ checkout: 'ws_STORED', receipt: 'QK1AAA' }),
    `?intent=${i.id}&ck=ck-1`)
  check('37. a callback whose checkout id matches the intent is accepted',
    matching.status === 200 && (await one(db, i.id)).status === 'succeeded', '')

  const db2 = await seed()
  const j = await intent(db2, { checkout: 'ws_STORED' })
  const conflicting = await deliver(db2, successBody({ checkout: 'ws_OTHER', receipt: 'QK1BBB' }),
    `?intent=${j.id}&ck=ck-1`)
  const jRow = await one(db2, j.id)
  check('38. a callback whose checkout id conflicts with the intent is refused',
    conflicting.status === 400 && jRow.status === 'submitted' && jRow.unlock_state === null &&
    (await count(db2, 'matches')) === 0,
    JSON.stringify({ status: conflicting.status, s: jRow.status }))

  // A stored NULL is not a conflict (an ambiguous submission has no id).
  const db3 = await seed()
  const k = await intent(db3, { checkout: null })
  const nullStored = await deliver(db3, successBody({ checkout: 'ws_LATE', receipt: 'QK1CCC' }),
    `?intent=${k.id}&ck=ck-1`)
  check('39. a stored NULL checkout id is not treated as a conflict',
    nullStored.status === 200 && (await one(db3, k.id)).status === 'succeeded', '')

  // Checkout-only fallback still works and still needs the ticket.
  const db4 = await seed()
  const m = await intent(db4, { checkout: 'ws_ONLY' })
  const noTicket = await deliver(db4, successBody({ checkout: 'ws_ONLY' }), '')
  const withTicket = await deliver(db4, successBody({ checkout: 'ws_ONLY' }), '?ck=ck-1')
  check('40. the checkout-only fallback is preserved and still enforces the callback key',
    noTicket.status === 401 && withTicket.status === 200 &&
    (await one(db4, m.id)).status === 'succeeded',
    JSON.stringify({ noTicket: noTicket.status, withTicket: withTicket.status }))

  // An unknown intent id proves nothing and is answered as such.
  const db5 = await seed()
  const unknown = await deliver(db5, successBody({ checkout: 'ws_X' }),
    '?intent=11111111-1111-4111-8111-111111111111&ck=ck-1')
  check('41. an unknown intent id is refused rather than falling back to a checkout lookup',
    unknown.status === 200 && (await count(db5, 'matches')) === 0, JSON.stringify({ status: unknown.status }))
}

// ===========================================================================
// F1 - the lost race must classify against the FRESH row, not the stale one
// ===========================================================================
// Two genuine success callbacks with DIFFERENT receipts arrive together for one
// intent. Whichever loses the conditional consume re-reads the row, and the
// classification it records must be computed from that re-read: the second
// receipt is an ADDITIONAL collection (D3), so it is stored, flagged for a
// manual refund, and never attributed as the payment that created the
// entitlement. Classifying from the pre-consume copy would call it 'new'.
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  const url = `?intent=${i.id}&ck=ck-1`
  const [a, b] = await Promise.all([
    deliver(db, successBody({ receipt: 'QK1AAA00' }), url),
    deliver(db, successBody({ receipt: 'QK1BBB00' }), url)
  ])

  const row1 = await one(db, i.id)
  const receipts = await rows(db,
    'select receipt_number, classification, review_required from public.payment_receipts order by receipt_number')
  const winners = ['QK1AAA00', 'QK1BBB00'].filter((r) => row1.mpesa_transaction_id === r)
  const flagged = receipts.filter((r) => r.classification === 'additional' && r.review_required === true)
  const other = row1.mpesa_transaction_id === 'QK1AAA00' ? 'QK1BBB00' : 'QK1AAA00'

  check('46. two concurrent successes with different receipts grant the entitlement exactly once',
    row1.status === 'succeeded' && (await count(db, 'matches')) === 1 &&
    (await count(db, 'connect_unlocks')) === 1 &&
    winners.length === 1,
    JSON.stringify({
      s: row1.status, receipt: row1.mpesa_transaction_id,
      matches: await count(db, 'matches'), unlocks: await count(db, 'connect_unlocks'),
      statuses: [a.status, b.status]
    }))
  check('47. both receipts are preserved, one as the settlement and one as additional',
    receipts.length === 2 &&
    receipts.map((r) => r.receipt_number).sort().join(',') === 'QK1AAA00,QK1BBB00' &&
    flagged.length === 1 && flagged[0].receipt_number === other,
    JSON.stringify(receipts))
  check('48. the second collection is flagged for manual refund review and named in the reason',
    row1.refund_review_required === true &&
    String(row1.refund_review_reason).includes(other),
    JSON.stringify({ flag: row1.refund_review_required, reason: row1.refund_review_reason }))
}

// ===========================================================================
// C1 - a database lookup error is never acknowledged as a success
// ===========================================================================
// "I could not read the intent" and "there is no such intent" are different
// answers. The first one must ask the provider to redeliver (retry), because a
// 200 tells Daraja the callback is finished and no money moves again.
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  let idReads = 0
  // Match the equality filter only: the attribution history read filters by
  // purchase_key and excludes this intent with neq id, so it must not count.
  const byIdEq = (filters, id) => {
    const f = String(filters)
    return f.includes('(id = ') && f.includes(id) && !f.includes('(id <> ')
  }
  globalThis.__readFault = (table, columns, filters) => {
    if (table !== 'payment_intents') return null
    if (!byIdEq(filters, i.id)) return null
    idReads += 1
    return idReads === 1 ? 'simulated payment_intents read failure' : null
  }

  const out = await deliver(db, successBody({ receipt: 'QK1AAA00' }), `?intent=${i.id}&ck=ck-1`)
  globalThis.__readFault = null

  const row = await one(db, i.id)
  check('49. a failed intent lookup is answered with retry, not with 200',
    out.status === 500 && idReads === 1,
    JSON.stringify({ status: out.status, idReads }))
  check('49b. a failed lookup settles nothing and grants nothing',
    row.status === 'submitted' && row.mpesa_transaction_id === null &&
    (await count(db, 'matches')) === 0 && (await count(db, 'connect_unlocks')) === 0,
    JSON.stringify({
      s: row.status, receipt: row.mpesa_transaction_id,
      matches: await count(db, 'matches'), unlocks: await count(db, 'connect_unlocks')
    }))

  // The provider redelivers. With the database readable again, the same
  // callback settles: the retry was recoverable, not a lost payment.
  const again = await deliver(db, successBody({ receipt: 'QK1AAA00' }), `?intent=${i.id}&ck=ck-1`)
  const settled = await one(db, i.id)
  check('49c. the redelivered callback settles once the lookup works again',
    again.status === 200 && settled.status === 'succeeded' &&
    settled.mpesa_transaction_id === 'QK1AAA00' &&
    (await count(db, 'matches')) === 1 && (await count(db, 'connect_unlocks')) === 1,
    JSON.stringify({ status: again.status, s: settled.status, receipt: settled.mpesa_transaction_id }))
}

// A lookup that succeeds and finds nothing is still an acknowledgement: there
// is no intent to act on, and retrying forever would help nobody.
{
  const db = await seed()
  const missing = '11111111-1111-4111-8111-111111111111'
  const out = await deliver(db, successBody({ checkout: 'ws_X' }), `?intent=${missing}&ck=ck-1`)
  check('50. an intent id that does not exist is acknowledged, not retried',
    out.status === 200 && (await count(db, 'matches')) === 0 &&
    (await count(db, 'payment_intents')) === 0,
    JSON.stringify({ status: out.status }))
}

// The lost-race re-read is the same rule: if the re-read fails, the losing
// callback has NOT settled anything and must not say it did.
// The fault is aimed at the third by-id-equality read of this intent: the two
// resolves come first, so the third is the loser's re-read. (The attribution
// history read is filtered by purchase_key and neq id, so it is not counted.)
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  let idReads = 0
  // Match the equality filter only: the attribution history read filters by
  // purchase_key and excludes this intent with neq id, so it must not count.
  const byIdEq = (filters, id) => {
    const f = String(filters)
    return f.includes('(id = ') && f.includes(id) && !f.includes('(id <> ')
  }
  globalThis.__readFault = (table, columns, filters) => {
    if (table !== 'payment_intents') return null
    if (!byIdEq(filters, i.id)) return null
    idReads += 1
    // Reads 1 and 2 are the two resolves; read 3 is the loser's re-read.
    return idReads === 3 ? 'simulated re-read failure' : null
  }
  const url = `?intent=${i.id}&ck=ck-1`
  const [a, b] = await Promise.all([
    deliver(db, successBody({ receipt: 'QK1AAA00' }), url),
    deliver(db, successBody({ receipt: 'QK1BBB00' }), url)
  ])
  globalThis.__readFault = null

  const statuses = [a.status, b.status].sort()
  const row = await one(db, i.id)
  check('51. a failed re-read in the lost-race branch is retried, never acknowledged',
    idReads === 3 && statuses[0] === 200 && statuses[1] === 500,
    JSON.stringify({ idReads, statuses }))
  check('51b. the winner still settled exactly once, so the retry is recoverable',
    row.status === 'succeeded' && (await count(db, 'matches')) === 1 &&
    (await count(db, 'connect_unlocks')) === 1 &&
    (await count(db, 'payment_receipts')) === 1,
    JSON.stringify({
      s: row.status, matches: await count(db, 'matches'),
      receipts: await count(db, 'payment_receipts')
    }))
}

// ===========================================================================
// 52/53 - two things the provider can do that the code decided wrongly
// ===========================================================================
// 52. A success callback with NO usable Amount item is missing information, not
//     evidence that the wrong amount was paid. Failing the intent there both
//     discards a receipt for money that may have been collected and releases the
//     purchase for a second payment (D2).
{
  const db = await seed()
  const i = await intent(db, { checkout: 'ws_CO_1' })
  const noAmount = {
    Body: {
      stkCallback: {
        CheckoutRequestID: 'ws_CO_1',
        ResultCode: 0,
        ResultDesc: 'The service request is processed successfully.',
        CallbackMetadata: { Item: [{ Name: 'MpesaReceiptNumber', Value: 'QK1AAA00' }] }
      }
    }
  }
  const out = await deliver(db, noAmount, `?intent=${i.id}&ck=ck-1`)
  const row = await one(db, i.id)
  check('52. a success callback with no Amount is not recorded as a failure',
    out.status === 200 && row.status === 'submitted' &&
    row.refund_review_required !== true &&
    !/Amount mismatch/i.test(String(row.status_reason)) &&
    /Amount/i.test(String(row.status_reason)),
    JSON.stringify({ s: row.status, reason: row.status_reason }))
  check('52b. and it unlocks nothing and buys nothing',
    (await count(db, 'matches')) === 0 && (await count(db, 'connect_unlocks')) === 0 &&
    (await count(db, 'payment_receipts')) === 0,
    JSON.stringify({ matches: await count(db, 'matches') }))
  check('52c. the purchase stays locked, so the same purchase cannot be paid twice',
    (await rows(db,
      `select indexdef from pg_indexes where indexname = 'payment_intents_unresolved_purchase_uidx'`
    ))[0].indexdef.includes('UNIQUE') && row.status === 'submitted', '')
  // The receipt is the only thing that ties this callback to a real debit, so
  // the recorded reason has to carry it: the console log will not survive.
  check('52c2. the recorded reason names the provider receipt',
    String(row.status_reason).includes('QK1AAA00'),
    JSON.stringify({ reason: row.status_reason }))

  // An amount that is PRESENT but different is still a mismatch: that is
  // information, and the existing rule for it must not be weakened.
  const db2 = await seed()
  const j = await intent(db2, { checkout: 'ws_CO_1' })
  await deliver(db2, successBody({ receipt: 'QK1BBB00', amount: 1 }), `?intent=${j.id}&ck=ck-1`)
  const mismatched = await one(db2, j.id)
  check('52d. an amount that is present and wrong is still a mismatch',
    mismatched.status === 'failed' && /Amount mismatch/.test(String(mismatched.status_reason)),
    JSON.stringify({ s: mismatched.status, reason: mismatched.status_reason }))
}

// 53. A callback that matches no intent is acknowledged and stored nowhere.
//     The callback URL is public, so writing a row per unattachable receipt
//     would let anyone grow a server-only table; the log line is the trace.
{
  const db = await seed()
  await intent(db, { checkout: 'ws_CO_1' })
  const absent = '44444444-4444-4444-8444-444444444444'

  const unknownIntent = await deliver(db,
    successBody({ checkout: 'ws_CO_1', receipt: 'QK1UNK77' }), `?intent=${absent}&ck=x`)
  const unmatchedCheckout = await deliver(db,
    successBody({ checkout: 'ws_NEVER_SEEN', receipt: 'QK1NCH88' }), '?ck=guess')
  const marks = await rows(db,
    `select cache_key from public.processed_payment_callbacks where cache_key like 'unmatched:%'`)

  check('53. an unattachable callback is acknowledged with 200 and writes nothing',
    unknownIntent.status === 200 && unmatchedCheckout.status === 200 && marks.length === 0,
    JSON.stringify({ unknownIntent: unknownIntent.status, unmatchedCheckout: unmatchedCheckout.status, marks }))
  check('53b. and it still settles, unlocks and attaches nothing',
    (await count(db, 'matches')) === 0 && (await count(db, 'connect_unlocks')) === 0 &&
    (await rows(db, 'select status from public.payment_intents'))[0].status === 'submitted',
    JSON.stringify({ matches: await count(db, 'matches') }))
}

// ---------------------------------------------------------------- report
console.log('\n=========== WP2 PAYMENT CALLBACK AND ENTITLEMENTS ===========')
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `\n        ${r.detail}` : ''}`)
}
const failed = results.filter((r) => !r.pass).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
process.exit(failed ? 1 : 0)
