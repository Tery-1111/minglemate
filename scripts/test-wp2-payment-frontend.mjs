// WP2 — truthful payment status on the Payment screen.
//
//   node scripts/test-wp2-payment-frontend.mjs
//
// Mounts the REAL src/pages/Payment.jsx in jsdom (the harness wp1-home.test.mjs
// already uses) against the fake Supabase client in otp-mocks.mjs, and drives
// the ONE interface that can answer the question: the
// my_payment_status() RPC. No network, no credentials, no database writes.
//
// Group 33 is different: it exercises the real SQL of
// public.my_payment_status() against a real Postgres (PGlite), because
// "another buyer cannot read your payment" is a property of the function, not
// of the component.
//
// Covers requirement §9 "Frontend" 26-33.

import assert from 'node:assert/strict'
import { installOtpMocks, getState, getCalls, callsTo, resetCalls } from './otp-mocks.mjs'
import { setupDom, cleanupDom } from './otp-dom.mjs'

setupDom()
installOtpMocks()

const state = getState()
globalThis.__otpFakeClient = globalThis.__otpFakeClient

const results = []
function check(name, pass, detail = '') {
  results.push({ name, pass, detail })
}

const SELLER = 'seller-1'
const BUYER = 'buyer-1'

state.user = { id: BUYER }
state.tables = { users: [{ id: SELLER, full_name: 'Sam Seller' }], photos: [] }

const React = (await import('react')).default
const { act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { MemoryRouter, Routes, Route } = await import('react-router-dom')
const { default: Payment } = await import('../src/pages/Payment.jsx')

async function settle(ms = 0) {
  await act(async () => {
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, ms))
    await Promise.resolve()
  })
}

/** Mount the page on a purchase URL with a given status answer from the server. */
async function mountPayment({ statusRow = null, invoke = null, purchase = 'force_connect' } = {}) {
  resetCalls()
  // The shared fake client returns whatever is stored under the rpc name as
  // the WHOLE postgrest result, so shape it like one.
  state.rpc = { my_payment_status: { data: statusRow ? [statusRow] : [], error: null } }
  state.rpcErrors = {}
  state.functions = { invoke: async () => invoke ?? { data: { ResponseCode: '0', CheckoutRequestID: 'ws_1' }, error: null } }
  state.tables = { users: [{ id: SELLER, full_name: 'Sam Seller' }], photos: [] }

  const host = document.createElement('div')
  document.body.appendChild(host)
  const url = `/payment?purpose=${purchase}&recipientId=${SELLER}`
  let root
  await act(async () => {
    root = createRoot(host)
    root.render(
      React.createElement(MemoryRouter, { initialEntries: [url] },
        React.createElement(Routes, null,
          React.createElement(Route, { path: '/payment', element: React.createElement(Payment) }),
          React.createElement(Route, { path: '/matches', element: React.createElement('div', null, 'MATCHES-ROUTE') }),
          React.createElement(Route, { path: '/match/:id', element: React.createElement('div', null, 'MATCH-ROUTE') }),
          React.createElement(Route, { path: '*', element: React.createElement('div', null, 'OTHER-ROUTE') })
        ))
    )
  })
  await settle()
  await settle()
  return {
    host,
    text: () => host.textContent || '',
    buttons: () => Array.from(host.querySelectorAll('button')).map((b) => b.textContent || ''),
    /** Type a phone number into the controlled input and press Pay. */
    async pay(phoneNumber = '0712345678') {
      const input = host.querySelector('#pay-phone')
      assert.ok(input, 'the purchase form must render a phone input')
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(
          globalThis.window.HTMLInputElement.prototype, 'value').set
        setter.call(input, phoneNumber)
        input.dispatchEvent(new globalThis.window.Event('input', { bubbles: true }))
      })
      const button = Array.from(host.querySelectorAll('button'))
        .find((b) => /^Pay .* with M-Pesa$/.test(b.textContent || ''))
      assert.ok(button, 'the Pay button must be present before pressing it')
      await act(async () => {
        button.dispatchEvent(new globalThis.window.MouseEvent('click', { bubbles: true }))
      })
      await settle()
      await settle()
    },
    async unmount() {
      await act(async () => { root.unmount() })
      host.remove()
    }
  }
}

const row = (over = {}) => ({
  intent_id: 'intent-1',
  purpose: 'force_connect',
  status: 'submitted',
  payment_state: 'awaiting_confirmation',
  amount: 80,
  entitlement_state: null,
  entitlement_present: false,
  refund_review_required: false,
  late_payment: false,
  initiated_at: new Date().toISOString(),
  settled_at: null,
  ...over
})

const payButton = (page) => page.buttons().some((b) => /^Pay .* with M-Pesa$/.test(b))

// ------------------------------------------ 26. a pending payment is pending
{
  const page = await mountPayment({ statusRow: row() })
  check('26. a payment awaiting the provider is shown as waiting, not as done or failed',
    /Check your phone/.test(page.text()) && /Enter your PIN/.test(page.text()) &&
    !/Payment confirmed/.test(page.text()) && !/Payment failed/.test(page.text()),
    JSON.stringify(page.text().slice(0, 400)))
  check('26b. and no second payment can be started from that screen',
    !payButton(page), JSON.stringify(page.buttons()))
  await page.unmount()
}

// ------------------------------------ 27. an unresolved payment says so
{
  const page = await mountPayment({
    statusRow: row({ status: 'submitted', payment_state: 'unresolved' })
  })
  const text = page.text()
  check('27. an unresolved payment is shown as unresolved, never as failed or successful',
    /Payment not confirmed yet/.test(text) && /This is not a failed payment/.test(text) &&
    !/Payment failed/.test(text) && !/Payment confirmed/.test(text),
    text.slice(0, 200))
  check('27b. an unresolved payment offers no way to pay again',
    !payButton(page), JSON.stringify(page.buttons()))
  await page.unmount()
}

// ------------------------------- 28. a timeout is not a definitive failure
{
  // The provider accepted the request but our response was lost: the edge
  // function answers 202 { unresolved: true }.
  const page = await mountPayment({
    statusRow: null,
    invoke: {
      data: {
        unresolved: true,
        error: 'We could not confirm the request with M-Pesa. Do not pay again yet.'
      },
      error: null
    }
  })
  await page.pay()
  const text = page.text()
  check('28. a lost response is shown as not-confirmed, not as a failure',
    /Payment not confirmed yet/.test(text) && /Do not pay again/.test(text) &&
    !/Payment failed/.test(text) && !/Nothing has been unlocked/.test(text),
    text.slice(0, 200))
  check('28b. and it does not offer a retry that could charge twice',
    !payButton(page), JSON.stringify(page.buttons()))
  await page.unmount()
}

// -------------------- 28c. an unreachable backend is not a payment failure
{
  const page = await mountPayment({
    statusRow: null,
    invoke: { data: null, error: { message: 'Failed to send a request to the Edge Function' } }
  })
  await page.pay()
  const text = page.text()
  check('28c. being unable to reach our own service is not reported as the payment failing',
    /Payment not confirmed yet/.test(text) && !/Payment failed/.test(text) &&
    /Do not pay again/.test(text),
    text.slice(0, 200))
  await page.unmount()
}

// ------------------------------------------ 29. a successful payment
{
  const page = await mountPayment({
    statusRow: row({
      status: 'succeeded',
      payment_state: 'succeeded',
      entitlement_state: 'created',
      entitlement_present: true
    })
  })
  check('29. a settled payment is shown as confirmed',
    /Payment confirmed/.test(page.text()) && !/Payment failed/.test(page.text()),
    JSON.stringify(page.text().slice(0, 400)))
  await page.unmount()
}

// -------- 29b. money in, effect not yet delivered: not claimed as available
{
  const page = await mountPayment({
    statusRow: row({
      status: 'succeeded',
      payment_state: 'succeeded',
      entitlement_state: null,
      entitlement_present: false
    })
  })
  const text = page.text()
  check('29b. a payment whose entitlement has not landed is not reported as available',
    /still completing what it unlocks/.test(text) &&
    !/Contact details are now available/.test(text) &&
    !/Payment failed/.test(text),
    JSON.stringify(text.slice(0, 400)))
  await page.unmount()
}

// ------------------------------------------------ 30. a failed payment
{
  const page = await mountPayment({
    statusRow: row({ status: 'failed', payment_state: 'failed' })
  })
  const text = page.text()
  check('30. a provider failure is shown as failed, with the context preserved',
    /Payment failed/.test(text) && /did not go through/.test(text) &&
    page.buttons().some((b) => /Try payment again/.test(b)),
    text.slice(0, 200))
  await page.unmount()
}

// ------------------- 31. the replacement purchase is disabled while unresolved
{
  const page = await mountPayment({
    statusRow: row({ status: 'expired', payment_state: 'unresolved' })
  })
  const text = page.text()
  check('31. while a purchase is unresolved there is no button that would pay again',
    !payButton(page) && /Payment not confirmed yet/.test(text),
    JSON.stringify(page.buttons()))
  await page.unmount()

  // And the server's own refusal (409) lands in the same state rather than
  // showing an error the buyer would retry from.
  const blocked = await mountPayment({
    statusRow: null,
    invoke: {
      data: null,
      error: {
        message: 'Edge Function returned a non-2xx status code',
        context: {
          status: 409,
          json: async () => ({
            error: 'A payment for this purchase is still being confirmed. Do not pay again.',
            paymentState: 'unresolved'
          })
        }
      }
    }
  })
  await blocked.pay()
  check('31b. the server-side D2 refusal is presented as unresolved, not as a failure',
    /Payment not confirmed yet/.test(blocked.text()) &&
    !/Payment failed/.test(blocked.text()) && !payButton(blocked),
    blocked.text().slice(0, 200))
  await blocked.unmount()
}

// ------------------ 32. an additional payment shows its review status
{
  const page = await mountPayment({
    statusRow: row({
      status: 'succeeded',
      payment_state: 'succeeded',
      entitlement_state: 'created_by_other',
      entitlement_present: true,
      refund_review_required: true
    })
  })
  const text = page.text()
  check('32. a second payment for something already owned is shown with its review status',
    /Payment received/.test(text) && /refund review/.test(text) &&
    !/Payment failed/.test(text),
    text.slice(0, 220))
  check('32b. it promises review, not an automatic refund',
    /reviewed by our team/.test(text) && !/refunded automatically/.test(text),
    'recording only')
  await page.unmount()
}

// ---- 32c. the page asks the SERVER, and only for its own purchase
{
  const page = await mountPayment({ statusRow: null })
  const rpcCalls = getCalls().filter((c) => c.method === 'rpc')
  const call = rpcCalls.find((c) => c.args?.name === 'my_payment_status')
  check('32c. the screen asks my_payment_status for this purchase instead of inferring it',
    Boolean(call) &&
    call.args.params.p_purpose === 'force_connect' &&
    call.args.params.p_recipient_user_id === SELLER,
    JSON.stringify(call?.args?.params))
  check('32d. it never reads payment_intents directly from the browser',
    !getCalls().filter((c) => c.method === 'from').some((c) => c.args?.table === 'payment_intents'),
    JSON.stringify(getCalls().filter((c) => c.method === 'from').map((c) => c.args?.table)))
  await page.unmount()
}

// ------------------------------- 32e. a fresh purchase still offers the form
{
  const page = await mountPayment({ statusRow: null })
  check('32e. a buyer with no payment for this purchase still gets the purchase form',
    payButton(page) && /You pay/.test(page.text()) && /KSh 80/.test(page.text()),
    JSON.stringify(page.buttons()))
  await page.unmount()
}

cleanupDom()

// ------------------------------------------------ 33. buyer-only retrieval
{
  const { createPaymentDb, IDM } = await import('./payment-pglite-harness.mjs')
  const db = await createPaymentDb()
  const A = IDM(1)
  const B = IDM(2)
  const C = IDM(3)

  for (const [id, name] of [[A, 'A'], [B, 'B'], [C, 'C']]) {
    await db.query('insert into auth.users (id) values ($1)', [id])
    await db.query('insert into public.users (id, full_name) values ($1,$2)', [id, name])
  }
  // A pays B. B pays A. C pays nobody.
  await db.query(
    `insert into public.payment_intents
       (user_id, phone, amount, status, purpose, recipient_user_id, callback_key, submission_state)
     values ($1,'254700000001',80,'submitted','force_connect',$2,'k-a','acknowledged')`, [A, B])
  await db.query(
    `insert into public.payment_intents
       (user_id, phone, amount, status, purpose, recipient_user_id, callback_key, submission_state)
     values ($1,'254700000002',80,'failed','force_connect',$2,'k-b','not_submitted')`, [B, A])

  const asUser = async (id) => {
    await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [id])
  }
  const query = async (recipient) =>
    (await db.query(`select * from public.my_payment_status('force_connect', $1)`, [recipient])).rows
  const intentIdOf = async (buyer, recipient) =>
    (await db.query(
      `select id from public.payment_intents where user_id = $1 and recipient_user_id = $2`, [buyer, recipient]
    )).rows[0].id

  const aIntent = await intentIdOf(A, B)
  const bIntent = await intentIdOf(B, A)

  await asUser(A)
  const own = await query(B)
  check('33. a buyer can retrieve their own payment status',
    own.length === 1 && own[0].payment_state === 'awaiting_confirmation',
    JSON.stringify(own[0] && { state: own[0].payment_state }))

  // B is a DIFFERENT authenticated user. Asked about the same recipient, B must
  // get B's own purchase — not A's, and not both.
  await asUser(B)
  const bOwn = await query(A)
  check('33b. a second authenticated buyer asking for the same recipient gets only their own purchase',
    bOwn.length === 1 && bOwn[0].intent_id === bIntent && bOwn[0].intent_id !== aIntent,
    JSON.stringify({ got: bOwn.map((r) => r.intent_id), own: bIntent, other: aIntent }))

  await asUser(A)
  const aOwn = await query(B)
  check('33c. the first buyer still sees only their own purchase, and neither row leaks',
    aOwn.length === 1 && aOwn[0].intent_id === aIntent &&
    (await query(A)).length === 0,
    JSON.stringify({ got: aOwn.map((r) => r.intent_id) }))

  // A user who never paid sees nothing — not somebody else's row.
  await asUser(C)
  check('33c2. a user with no purchase of that shape sees no row at all',
    (await query(A)).length === 0 && (await query(B)).length === 0, '')

  await db.query(`select set_config('request.jwt.claim.sub', '', false)`)
  let unauth = null
  try {
    await query(B)
  } catch (e) {
    unauth = e.message
  }
  check('33d. with no session the function refuses instead of answering',
    /not authenticated/.test(String(unauth)), String(unauth))

  // The published interface is the function's OUT parameter list. Reading
  // information_schema.columns for a FUNCTION returns zero rows, which would
  // make this check pass for the wrong reason.
  const params = (await db.query(
    `select parameter_name, data_type
       from information_schema.parameters
      where specific_schema = 'public'
        and specific_name like 'my_payment_status%'
        and parameter_mode = 'OUT'
      order by ordinal_position`)).rows
  const proc = (await db.query(
    `select p.proname, p.proargnames, p.proargmodes, p.proretset
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'my_payment_status'`)).rows[0]
  const names = params.map((p) => p.parameter_name)
  check('33e. the interface is read from the function signature and publishes nothing sensitive',
    params.length === 11 && names.length > 0 &&
    proc?.proretset === true &&
    Array.isArray(proc?.proargnames) && proc.proargnames.length >= 11 &&
    !names.some((c) => /key|phone|credential|recipient|secret|user_id/i.test(c)) &&
    names.includes('status') && names.includes('payment_state'),
    JSON.stringify({ count: params.length, names, proretset: proc?.proretset }))

  // Negative control: the check above really would catch a leaked column.
  const wouldFail = ['intent_id', 'callback_key', 'phone'].some((c) => /key|phone|credential|recipient|secret|user_id/i.test(c))
  check('33e2. the sensitive-name rule is not vacuous (it rejects callback_key and phone)',
    wouldFail === true, '')
}

// ============================ 34. polling stops when there is nothing to wait for
// A settled payment whose entitlement is already present needs no more asking:
// the screen is showing a finished outcome. Asking the server every five
// seconds forever is not "keeping up to date", it is a loop with no exit.
{
  const calls = () => callsTo('rpc').filter((c) => c.args?.name === 'my_payment_status').length
  const wait = async (ms) => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, ms))
    })
    await settle()
  }

  const page = await mountPayment({
    statusRow: row({
      status: 'succeeded',
      payment_state: 'succeeded',
      refund_review_required: true,
      entitlement_present: true
    })
  })
  const before = calls()
  await wait(5600)
  const after = calls()
  check('34. a finished payment with the entitlement present is not polled again',
    before >= 1 && after === before,
    JSON.stringify({ before, after }))
  await page.unmount()

  const waiting = await mountPayment({
    statusRow: row({
      status: 'succeeded',
      payment_state: 'succeeded',
      refund_review_required: true,
      entitlement_present: false
    })
  })
  const b2 = calls()
  await wait(5600)
  const a2 = calls()
  check('34b. a settled payment still waiting for its entitlement keeps being polled',
    b2 >= 1 && a2 > b2,
    JSON.stringify({ before: b2, after: a2 }))
  await waiting.unmount()
}

// ------------- 33f-33i. one definition of the Force Connect entitlement
// The callback decides "did this payment create the entitlement?" from the pair
// AND its Qrashe conversation (payment-callback/index.ts entitlementPresent).
// my_payment_status must answer the same question the same way, or the screen
// tells the buyer something the settlement path does not believe.
{
  const { createPaymentDb, IDM } = await import('./payment-pglite-harness.mjs')
  const db = await createPaymentDb()
  const A = IDM(1)
  const B = IDM(2)
  const C = IDM(3)
  for (const [id, name] of [[A, 'A'], [B, 'B'], [C, 'C']]) {
    await db.query('insert into auth.users (id) values ($1)', [id])
    await db.query('insert into public.users (id, full_name) values ($1,$2)', [id, name])
  }
  const pair = (x, y) => (x < y ? [x, y] : [y, x])
  const [ab1, ab2] = pair(A, B)

  const insertIntent = async (user, recipient, purpose = 'force_connect', amount = 80) =>
    (await db.query(
      `insert into public.payment_intents
         (user_id, phone, amount, status, purpose, recipient_user_id, callback_key, submission_state)
       values ($1,'254700000001',$2,'succeeded',$3,$4,'k','acknowledged') returning id`,
      [user, amount, purpose, recipient])).rows[0].id

  const present = async (userId, purpose, recipient) => {
    await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId])
    const r = (await db.query(
      `select entitlement_present from public.my_payment_status($1, $2)`, [purpose, recipient])).rows
    return r.length === 1 ? r[0].entitlement_present : 'no-row'
  }

  await insertIntent(A, B)
  await db.query(
    `insert into public.matches (user_a_id, user_b_id, status) values ($1,$2,'matched')`, [ab1, ab2])

  const matchOnly = await present(A, 'force_connect', B)
  check('33f. a pair with no Qrashe conversation is not the Force Connect entitlement',
    matchOnly === false, JSON.stringify({ got: matchOnly }))

  await db.query(
    `insert into public.conversations (user_a_id, user_b_id, match_tier, status)
     values ($1,$2,'qrashe','active')`, [ab1, ab2])
  const both = await present(A, 'force_connect', B)
  check('33g. the pair plus its Qrashe conversation is the Force Connect entitlement',
    both === true, JSON.stringify({ got: both }))

  // A connect_unlocks snapshot is a side effect of Force Connect, not the
  // entitlement: on its own it must not answer "you already own this".
  await insertIntent(C, B)
  await db.query(
    `insert into public.connect_unlocks (buyer_id, seller_id, tier, amount)
     values ($1,$2,'qrashe',80)`, [C, B])
  const unlockOnly = await present(C, 'force_connect', B)
  check('33h. a connect_unlocks row alone is not the Force Connect entitlement',
    unlockOnly === false, JSON.stringify({ got: unlockOnly }))

  // The Connect branch is unchanged: a tier1 unlock still answers true.
  await insertIntent(C, A, 'connect_tier1', 70)
  await db.query(
    `insert into public.connect_unlocks (buyer_id, seller_id, tier, amount)
     values ($1,$2,'tier1',70)`, [C, A])
  const connectRow = await present(C, 'connect_tier1', A)
  check('33i. the Connect branch still reads connect_unlocks',
    connectRow === true, JSON.stringify({ got: connectRow }))
  // 33j. Only tier1/tier2 rows are the Connect entitlement. C holds a qrashe
  // row for B (a Force Connect side effect, created for 33h); a Connect
  // purchase of the same pair must not read that row as its own entitlement.
  await insertIntent(C, B, 'connect_tier1', 70)
  const qrasheRowOnly = await present(C, 'connect_tier1', B)
  check('33j. a qrashe connect_unlocks row is not the Connect entitlement',
    qrasheRowOnly === false, JSON.stringify({ got: qrasheRowOnly }))

  // 33k. A tier2 row is the Connect entitlement for a tier2 purchase.
  await insertIntent(A, C, 'connect_tier2', 70)
  await db.query(
    `insert into public.connect_unlocks (buyer_id, seller_id, tier, amount)
     values ($1,$2,'tier2',70)`, [A, C])
  const tier2Row = await present(A, 'connect_tier2', C)
  check('33k. a tier2 row is the Connect entitlement',
    tier2Row === true, JSON.stringify({ got: tier2Row }))

  await db.query(`select set_config('request.jwt.claim.sub', '', false)`)
}

// ---------------------------------------------------------------- report
console.log('\n=========== WP2 PAYMENT FRONTEND ===========')
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `\n        ${r.detail}` : ''}`)
}
const failed = results.filter((r) => !r.pass).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
process.exit(failed ? 1 : 0)
