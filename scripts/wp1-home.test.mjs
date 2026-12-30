// WP1 — B2 Home retrieval reliability.
//
//   node scripts/wp1-home.test.mjs
//
// Mounts the REAL src/pages/Home.jsx in jsdom against the fake Supabase
// client in otp-mocks.mjs and asserts on rendered DOM, navigation and
// sessionStorage. No network, no credentials, no database writes.
//
// Two harness capabilities the shared fake client does not have yet are
// installed HERE, per test file, at runtime (the shared mock is not
// modified):
//   * supabase.channel/removeChannel — Home's realtime alert channel;
//   * a call-scoped `users` read, so two overlapping loads can be made
//     to finish out of order (the stale-response case).
//
// Groups:
//   A  retrieval   (H-T01 loading, H-T02/H-T03 branches, H-T04/H-T05/H-T06 failure)
//   B  retry       (H-T07 success, H-T08 repeated failure, H-T18 stale response)
//   C  eligibility (H-T09 unknown, H-T10 empty, H-T11 eligible, H-T12 acked)
//   D  session     (H-T13 user isolation, H-T14 sign-out cleanup, H-T19 unmount)
//   F  identity    (H-T20 no user, H-T21 no user id)
//   E  notification(H-T15 disabled, H-T16 unknown, H-T17 subscription status)
//   G  ownership   (H-T22 no ack writes, H-T23/H-T24 OneSignal, H-T25 instrumentation)

import assert from 'node:assert/strict'
import { installOtpMocks, getState, getCalls, resetCalls } from './otp-mocks.mjs'
import { setupDom, cleanupDom, getBodyText } from './otp-dom.mjs'

setupDom()
installOtpMocks()

const state = getState()
const client = globalThis.__otpFakeClient

// ---- runtime stubs (this file only) ------------------------------------
function installRealtimeStub() {
  const log = { channels: 0, subscribed: [], handlers: [], removed: 0 }
  client.channel = () => {
    log.channels += 1
    const channel = {
      on(_type, _filter, handler) { log.handlers.push(handler); return channel },
      subscribe(cb) {
        if (typeof cb === 'function') {
          log.subscribed.push(cb)
          cb(log.nextStatus ?? 'SUBSCRIBED')
        }
        return channel
      },
    }
    return channel
  }
  client.removeChannel = () => { log.removed += 1 }
  return log
}
function installStorageStub() {
  client.storage = {
    from() {
      return {
        async createSignedUrls(paths) {
          return { data: paths.map(p => ({ path: p, signedUrl: `signed://${p}` })), error: null }
        },
      }
    },
  }
}

const realAlert = globalThis.alert
function installAlertSpy() {
  const calls = []
  globalThis.alert = (message) => { calls.push(String(message)) }
  return calls
}

installStorageStub()
let realtime = installRealtimeStub()
const alertCalls = installAlertSpy()

// OneSignal: a deferred queue that actually RUNS the registration callback with
// a minimal SDK surface. Without it the production call is an invisible no-op
// (`window.OneSignalDeferred?.push`), which is why the identity guarantee could
// not be asserted before B3.
function installOneSignalStub() {
  const log = { invocations: 0, playerId: 'player-id-for-tests' }
  globalThis.window.OneSignalDeferred = {
    async push(callback) {
      log.invocations += 1
      await callback({ User: { PushSubscription: { id: log.playerId } } })
    },
  }
  return log
}
const oneSignal = installOneSignalStub()

// sessionStorage spy: distinguishes an acknowledgement WRITE from unrelated
// storage work (test fixtures, sign-out cleanup).
function installSessionStorageSpy() {
  const log = { setItem: [], removeItem: [] }
  const proto = Object.getPrototypeOf(globalThis.window.sessionStorage)
  const originalSet = proto.setItem
  const originalRemove = proto.removeItem
  proto.setItem = function setItem(key, value) {
    log.setItem.push({ key: String(key), value: String(value) })
    return originalSet.call(this, key, value)
  }
  proto.removeItem = function removeItem(key) {
    log.removeItem.push(String(key))
    return originalRemove.call(this, key)
  }
  return log
}
const storageSpy = installSessionStorageSpy()
const ACK_PREFIX = 'mm.celebrated.v1:'
const ackWrites = () => storageSpy.setItem.filter((call) => call.key.startsWith(ACK_PREFIX))

// ---- unhandled rejections ---------------------------------------------
const unhandled = []
process.on('unhandledRejection', (err) => { unhandled.push(String(err && err.message || err)) })

const React = (await import('react')).default
const { act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { MemoryRouter, Routes, Route } = await import('react-router-dom')

const { default: Home } = await import('../src/pages/Home.jsx')

// The acknowledgement key is built independently here — the literal format
// both components must agree on. A key that drifts in either file fails the
// acknowledgement tests below (and the cross-component test in
// wp1-celebration.test.mjs).
const ackKey = (userId, weekId) => `mm.celebrated.v1:${userId}:${weekId}`

const WEEK = (() => {
  const now = new Date()
  const start = new Date(now.getFullYear(), 0, 1)
  const week = Math.ceil(((now - start) / 86400000 + start.getDay() + 1) / 7)
  return `${now.getFullYear()}-W${week}`
})()

const ME = 'user-a'
const OTHER = 'user-b'
const DECOY = 'user-c'

// ---- DOM helpers -------------------------------------------------------
async function settle(ms = 0) {
  await act(async () => {
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, ms))
    await Promise.resolve()
  })
}

async function mountHome() {
  const host = globalThis.document.createElement('div')
  globalThis.document.body.appendChild(host)
  let root
  await act(async () => {
    root = createRoot(host)
    root.render(
      React.createElement(MemoryRouter, { initialEntries: ['/home'] },
        React.createElement(Routes, null,
          React.createElement(Route, { path: '/home', element: React.createElement(Home) }),
          React.createElement(Route, { path: '/celebration', element: React.createElement('div', null, 'CELEBRATION-ROUTE') }),
          React.createElement(Route, { path: '/section1', element: React.createElement('div', null, 'SECTION1-ROUTE') }),
          React.createElement(Route, { path: '/', element: React.createElement('div', null, 'LANDING-ROUTE') })
        ))
    )
  })
  await settle()
  await settle()
  return {
    host,
    text: () => host.textContent || '',
    async unmount() { await act(async () => { root.unmount() }); host.remove() },
  }
}

// Database calls, split by kind so neither can hide inside the other:
// `.from()` and `.rpc()` are captured independently.
function tableCalls() {
  return getCalls()
    .filter((c) => c.method === 'from')
    .map((c) => c.args?.table)
}

function rpcCalls() {
  return getCalls()
    .filter((c) => c.method === 'rpc')
    .map((c) => c.args?.name)
}

function dbCallCount() {
  return getCalls().filter((c) => c.method === 'from' || c.method === 'rpc').length
}

// Kept for the assertions written against it in B2.
function readTables() {
  return tableCalls()
}

function buttons(host) {
  return Array.from(host.querySelectorAll('button'))
}

function buttonByText(host, re) {
  return buttons(host).find((b) => re.test((b.textContent || '').trim()))
}

async function click(el) {
  assert.ok(el, 'expected a clickable element')
  await act(async () => {
    el.dispatchEvent(new globalThis.window.Event('click', { bubbles: true, cancelable: true }))
  })
  await settle()
}

// ---- fixtures ---------------------------------------------------------
function reset({ profile, matches = [], profiles = [], conversations = [], blocks = [] } = {}) {
  state.user = { id: ME }
  state.readErrors = {}
  state.writeErrors = {}
  state.rpcErrors = {}
  state.gates = {}
  state.tables = {
    users: profile === undefined ? [] : [profile],
    match_history: matches,
    matches: [],
    conversations,
    user_blocks: blocks,
    profiles_public: profiles,
    photos: [],
  }
  globalThis.sessionStorage.clear()
  alertCalls.length = 0
  unhandled.length = 0
  oneSignal.invocations = 0
  storageSpy.setItem.length = 0
  storageSpy.removeItem.length = 0
}

const profileOf = (overrides = {}) => ({
  id: ME,
  full_name: 'Ama',
  profile_status: 'active',
  section1_complete: true,
  notifications_enabled: true,
  ...overrides,
})

const results = []
function record(id, name, fn) {
  return { id, name, fn }
}

async function run(entry) {
  try {
    await entry.fn()
    results.push({ id: entry.id, name: entry.name, status: 'PASS' })
    console.log(`  ok   ${entry.id}  ${entry.name}`)
  } catch (err) {
    results.push({ id: entry.id, name: entry.name, status: 'FAIL', error: err.message })
    console.log(`  FAIL ${entry.id}  ${entry.name}\n       ${err.message}`)
  }
}

// =======================================================================
// A. Retrieval states
// =======================================================================
const A = [
  record('H-T01', 'loading shows no onboarding CTA and never navigates', async () => {
    reset({ profile: profileOf() })
    let release
    state.gates.users = new Promise((resolve) => { release = resolve })
    const page = await mountHome()
    assert.equal(page.host.querySelector('[aria-busy="true"]') !== null, true, 'loading must be announced')
    assert.equal(/Start Your Questions/.test(page.text()), false, 'no CTA while loading')
    assert.equal(/CELEBRATION-ROUTE/.test(page.text()), false, 'no celebration navigation while loading')
    assert.equal(globalThis.sessionStorage.length, 0, 'no acknowledgement written while loading')
    release()
    await settle()
    await page.unmount()
  }),

  record('H-T02', 'incomplete profile keeps the onboarding journey', async () => {
    reset({ profile: profileOf({ section1_complete: false }) })
    const page = await mountHome()
    assert.equal(/Start Your Questions/.test(page.text()), true, 'CTA must be offered')
    assert.equal(page.host.querySelector('nav') !== null, true, 'bottom nav for onboarding users')
    await click(buttonByText(page.host, /Start Your Questions/))
    assert.equal(/SECTION1-ROUTE/.test(page.text()), true, 'CTA destination preserved')
    await page.unmount()
  }),

  record('H-T03', 'completed profile keeps the Matches journey', async () => {
    reset({ profile: profileOf() })
    const page = await mountHome()
    assert.equal(/Start Your Questions/.test(page.text()), false, 'no CTA for a completed user')
    assert.equal(/No matches yet/.test(page.text()), true, 'Matches surface rendered')
    await page.unmount()
  }),

  record('H-T04', 'profile error is a failure, never an incomplete profile', async () => {
    reset({ profile: profileOf() })
    state.readErrors = { users: { message: 'boom: relation users at 10.0.0.1', code: 'XX000' } }
    const page = await mountHome()
    assert.equal(/Start Your Questions/.test(page.text()), false, 'CTA must not appear on failure')
    assert.equal(page.host.querySelector('[role="alert"]') !== null, true, 'failure announced')
    assert.equal(/Try again/.test(page.text()), true, 'retry offered')
    assert.equal(/10\.0\.0\.1|relation/.test(page.text()), false, 'no raw error text')
    assert.equal(globalThis.sessionStorage.length, 0, 'no acknowledgement on failure')
    await page.unmount()
  }),

  record('H-T05', 'thrown profile read is a failure, not a crash', async () => {
    reset({ profile: profileOf() })
    const realFrom = client.from.bind(client)
    client.from = (table) => {
      if (table !== 'users') return realFrom(table)
      return {
        select() { return this },
        eq() { return this },
        single() { throw new Error('synthetic transport throw') },
      }
    }
    try {
      const page = await mountHome()
      assert.equal(/Start Your Questions/.test(page.text()), false, 'CTA must not appear on a thrown read')
      assert.equal(page.host.querySelector('[role="alert"]') !== null, true, 'failure announced')
      assert.equal(/Try again/.test(page.text()), true, 'retry offered')
      await page.unmount()
    } finally {
      client.from = realFrom
    }
    assert.deepEqual(unhandled, [], 'no unhandled rejection')
  }),

  record('H-T06', 'zero-row profile is not incomplete onboarding', async () => {
    reset({ profile: profileOf() })
    state.tables.users = [] // read succeeds, no row
    const page = await mountHome()
    assert.equal(/Start Your Questions/.test(page.text()), false, 'missing row must not read as incomplete')
    assert.equal(page.host.querySelector('[role="alert"]') !== null, true, 'explicit failure')
    assert.equal(/couldn.t find your account/i.test(page.text()), true, 'says the account is missing')
    await page.unmount()
  }),
]

// =======================================================================
// B. Retry
// =======================================================================
const B = [
  record('H-T07', 'retry after a failure restores the correct branch', async () => {
    reset({ profile: profileOf() })
    state.readErrors = { users: { message: 'temporary', code: 'XX000' } }
    const page = await mountHome()
    assert.equal(/Try again/.test(page.text()), true, 'retry offered')
    state.readErrors = {}
    await click(buttonByText(page.host, /Try again/))
    await settle()
    assert.equal(/Start Your Questions/.test(page.text()), false, 'completed user after retry')
    assert.equal(/No matches yet/.test(page.text()), true, 'Matches restored')
    await page.unmount()
  }),

  record('H-T08', 'repeated failure keeps FAILED and stays honest', async () => {
    reset({ profile: profileOf() })
    state.readErrors = { users: { message: 'still down', code: 'XX000' } }
    const page = await mountHome()
    await click(buttonByText(page.host, /Try again/))
    await settle()
    assert.equal(page.host.querySelector('[role="alert"]') !== null, true, 'still a failure')
    assert.equal(/Start Your Questions/.test(page.text()), false, 'still no CTA')
    assert.equal(/Try again/.test(page.text()), true, 'retry remains available')
    await page.unmount()
  }),

  record('H-T18', 'a stale response cannot overwrite the newest load', async () => {
    reset({ profile: profileOf(), matches: [{ id: 'h1', user_id: ME, week_id: WEEK, tier1_match_id: 'p1' }] })
    state.readErrors = { users: { message: 'first attempt fails', code: 'XX000' } }
    const page = await mountHome()
    assert.equal(/Try again/.test(page.text()), true, 'retry offered after the first failure')

    // Two overlapping attempts. Each session read is held open, so both
    // attempts pass their entry check before either resolves.
    state.readErrors = {}
    const gates = []
    const realSession = state.auth.getSession
    state.auth.getSession = async () => {
      let release
      const gate = new Promise((resolve) => { release = resolve })
      gates.push(release)
      await gate
      return { data: { session: { user: { id: ME } } }, error: null }
    }
    try {
      const retry = buttonByText(page.host, /Try again/)
      await act(async () => {
        retry.dispatchEvent(new globalThis.window.Event('click', { bubbles: true }))
        retry.dispatchEvent(new globalThis.window.Event('click', { bubbles: true }))
      })
      await settle()
      assert.equal(gates.length, 2, 'two overlapping loads')

      gates[1]() // newest resolves first: it owns the outcome
      await settle()
      await settle()
      assert.equal(/CELEBRATION-ROUTE/.test(page.text()), true, 'newest attempt completed and navigated')

      gates[0]() // the stale attempt resolves last and must be ignored
      await settle()
      await settle()
      assert.equal(/CELEBRATION-ROUTE/.test(page.text()), true, 'stale response did not re-render Home')
      assert.equal(/Start Your Questions/.test(page.text()), false, 'stale attempt painted no onboarding state')
      assert.equal(globalThis.sessionStorage.length, 0, 'Home acknowledged nothing, before or after staleness')
      assert.deepEqual(unhandled, [], 'no unhandled rejection')
      await page.unmount()
    } finally {
      if (realSession) state.auth.getSession = realSession
      else delete state.auth.getSession
    }
  }),
]

// =======================================================================
// C. Weekly eligibility
// =======================================================================
const C = [
  record('H-T09', 'failed weekly read leaves eligibility UNKNOWN', async () => {
    reset({ profile: profileOf() })
    state.readErrors = { match_history: { message: 'weekly down', code: 'XX000' } }
    const page = await mountHome()
    assert.equal(/CELEBRATION-ROUTE/.test(page.text()), false, 'no celebration on unknown eligibility')
    assert.equal(/couldn.t check whether you have a new match celebration/i.test(page.text()), true, 'eligibility failure is stated')
    assert.equal(/No matches yet/.test(page.text()), true, 'the Matches surface itself still renders')
    assert.equal(globalThis.sessionStorage.length, 0, 'no acknowledgement written')
    await page.unmount()
  }),

  record('H-T09b', 'a weekly read still in flight is not reported as a failure', async () => {
    reset({ profile: profileOf(), matches: [] })
    let release
    state.gates.match_history = new Promise((resolve) => { release = resolve })
    const page = await mountHome()
    assert.equal(/couldn.t check whether/i.test(page.text()), false, 'pending is not failure')
    assert.equal(/CELEBRATION-ROUTE/.test(page.text()), false, 'no navigation while pending')
    release()
    await settle()
    assert.equal(/couldn.t check whether/i.test(page.text()), false, 'still no failure once resolved')
    assert.equal(/No matches yet/.test(page.text()), true, 'Matches journey rendered')
    await page.unmount()
  }),

  record('H-T10', 'successful weekly read with no allocation is NOT_ELIGIBLE', async () => {
    reset({ profile: profileOf(), matches: [] })
    const page = await mountHome()
    assert.equal(/CELEBRATION-ROUTE/.test(page.text()), false, 'no celebration')
    assert.equal(/couldn.t check whether/i.test(page.text()), false, 'no eligibility warning when the answer is known')
    assert.equal(/No matches yet/.test(page.text()), true, 'Matches journey preserved')
    assert.equal(globalThis.sessionStorage.length, 0, 'no acknowledgement written')
    await page.unmount()
  }),

  record('H-T10b', 'weekly row with no partner ids is NOT_ELIGIBLE', async () => {
    reset({ profile: profileOf(), matches: [{ id: 'h1', user_id: ME, week_id: WEEK, tier1_match_id: null, tier2_match_id: null }] })
    const page = await mountHome()
    assert.equal(/CELEBRATION-ROUTE/.test(page.text()), false, 'nothing presentable: no celebration')
    assert.equal(globalThis.sessionStorage.length, 0, 'no acknowledgement written')
    await page.unmount()
  }),

  record('H-T11', 'eligible allocation navigates without acknowledging', async () => {
    reset({ profile: profileOf(), matches: [{ id: 'h1', user_id: ME, week_id: WEEK, tier1_match_id: 'p1' }] })
    const page = await mountHome()
    await settle()
    assert.equal(/CELEBRATION-ROUTE/.test(page.text()), true, 'navigated to the celebration')
    assert.equal(globalThis.sessionStorage.getItem(ackKey(ME, WEEK)), null, 'Home must not acknowledge')
    await page.unmount()
  }),

  record('H-T12', 'an existing acknowledgement suppresses the celebration', async () => {
    reset({ profile: profileOf(), matches: [{ id: 'h1', user_id: ME, week_id: WEEK, tier1_match_id: 'p1' }] })
    globalThis.sessionStorage.setItem(ackKey(ME, WEEK), '1')
    const page = await mountHome()
    await settle()
    assert.equal(/CELEBRATION-ROUTE/.test(page.text()), false, 'suppressed for this user/week')
    assert.equal(/No matches yet/.test(page.text()), true, 'Matches journey preserved')
    await page.unmount()
  }),
]

// =======================================================================
// D. Session lifecycle
// =======================================================================
const D = [
  record('H-T13', 'a second user in the same tab is evaluated independently', async () => {
    reset({ profile: profileOf({ id: OTHER, full_name: 'Kemi' }), matches: [{ id: 'h9', user_id: OTHER, week_id: WEEK, tier1_match_id: 'p9' }] })
    state.user = { id: OTHER }
    globalThis.sessionStorage.setItem(ackKey(ME, WEEK), '1') // first user's state
    const page = await mountHome()
    await settle()
    assert.equal(/CELEBRATION-ROUTE/.test(page.text()), true, 'user B is not suppressed by user A')
    assert.equal(globalThis.sessionStorage.getItem(ackKey(ME, WEEK)), '1', "user A's state untouched")
    await page.unmount()
  }),

  record('H-T14', 'sign-out clears only this user\'s acknowledgements', async () => {
    reset({ profile: profileOf() })
    globalThis.sessionStorage.setItem(ackKey(ME, WEEK), '1')
    globalThis.sessionStorage.setItem(ackKey(OTHER, WEEK), '1')
    const page = await mountHome()
    await click(buttonByText(page.host, /Sign Out/))
    await settle()
    assert.equal(globalThis.sessionStorage.getItem(ackKey(ME, WEEK)), null, 'own acknowledgement removed')
    assert.equal(globalThis.sessionStorage.getItem(ackKey(OTHER, WEEK)), '1', "another user's acknowledgement kept")
    assert.equal(/LANDING-ROUTE/.test(page.text()), true, 'signed out to the landing route')
    await page.unmount()
  }),

  record('H-T19', 'unmount during retrieval updates nothing', async () => {
    reset({ profile: profileOf() })
    let release
    state.gates.users = new Promise((resolve) => { release = resolve })
    const page = await mountHome()
    await page.unmount()
    release()
    await settle()
    await settle()
    assert.deepEqual(unhandled, [], 'no unhandled rejection after unmount')
    assert.equal(globalThis.sessionStorage.length, 0, 'no acknowledgement after unmount')
  }),
]

// =======================================================================
// F. Session identity (no usable user id)
// =======================================================================
const F = [
  record('H-T20', 'a session without a user is a controlled auth failure', async () => {
    reset({ profile: profileOf() })
    realtime = installRealtimeStub()
    const realSession = state.auth.getSession
    state.auth.getSession = async () => ({ data: { session: { user: null } }, error: null })
    resetCalls() // count only the queries this mount issues
    try {
      const page = await mountHome()
      assert.equal(page.host.querySelector('[role="alert"]') !== null, true, 'failure announced')
      assert.equal(/session may have expired/i.test(page.text()), true, 'authentication failure copy')
      assert.equal(/Start Your Questions/.test(page.text()), false, 'no onboarding CTA')
      assert.equal(/CELEBRATION-ROUTE/.test(page.text()), false, 'no celebration navigation')
      assert.equal(readTables().includes('users'), false, 'no profile query with a null id')
      assert.equal(readTables().includes('match_history'), false, 'no weekly query with a null id')
      assert.equal(dbCallCount(), 0, 'not one table query or RPC with a null id')
      assert.deepEqual(rpcCalls(), [], 'no RPC calls with a null id')
      assert.equal(oneSignal.invocations, 0, 'no OneSignal registration without an identity')
      assert.equal(realtime.channels, 0, 'no notification channel without an identity')
      assert.equal(globalThis.sessionStorage.length, 0, 'no acknowledgement written')
      assert.deepEqual(unhandled, [], 'no unhandled rejection')

      // Recovery is preserved: a real identity on retry reaches READY.
      state.auth.getSession = realSession
      await click(buttonByText(page.host, /Try again/))
      await settle()
      assert.equal(/No matches yet/.test(page.text()), true, 'retry with a valid identity recovers')
      await page.unmount()
    } finally {
      state.auth.getSession = realSession
    }
  }),

  record('H-T21', 'a session without a user id is a controlled auth failure', async () => {
    for (const user of [{}, { id: null }, { id: '' }, { id: '   ' }]) {
      reset({ profile: profileOf() })
      realtime = installRealtimeStub()
      const realSession = state.auth.getSession
      state.auth.getSession = async () => ({ data: { session: { user } }, error: null })
      resetCalls() // count only the queries this mount issues
      try {
        const page = await mountHome()
        assert.equal(page.host.querySelector('[role="alert"]') !== null, true, `failure announced for ${JSON.stringify(user)}`)
        assert.equal(/session may have expired/i.test(page.text()), true, 'authentication failure copy')
        assert.equal(/Start Your Questions/.test(page.text()), false, 'no onboarding CTA')
        assert.equal(readTables().includes('users'), false, 'no profile query with an unusable id')
        assert.equal(readTables().includes('match_history'), false, 'no weekly query with an unusable id')
        assert.equal(dbCallCount(), 0, 'not one table query or RPC with an unusable id')
        assert.deepEqual(rpcCalls(), [], 'no RPC calls with an unusable id')
        assert.equal(oneSignal.invocations, 0, 'no OneSignal registration with an unusable id')
        assert.equal(realtime.channels, 0, 'no notification channel without an identity')
        assert.equal(globalThis.sessionStorage.length, 0, 'no acknowledgement written')
        assert.deepEqual(unhandled, [], 'no unhandled rejection')
        await page.unmount()
      } finally {
        state.auth.getSession = realSession
      }
    }
  }),
]

// =======================================================================
// E. Notification preference and subscription
// =======================================================================
const E = [
  record('H-T15', 'explicitly disabled preference opens no subscription', async () => {
    reset({ profile: profileOf({ notifications_enabled: false }) })
    realtime = installRealtimeStub()
    const page = await mountHome()
    assert.equal(realtime.channels, 0, 'no channel for a disabled preference')
    await page.unmount()
  }),

  record('H-T16', 'unknown preference fails closed', async () => {
    reset({ profile: profileOf() })
    delete state.tables.users[0].notifications_enabled
    realtime = installRealtimeStub()
    const page = await mountHome()
    assert.equal(realtime.channels, 0, 'unknown is not permission')
    assert.equal(/No matches yet/.test(page.text()), true, 'screen still works')
    await page.unmount()
  }),

  record('H-T17', 'a failed subscription is not treated as a working one', async () => {
    reset({ profile: profileOf({ notifications_enabled: true }) })
    realtime = installRealtimeStub()
    realtime.nextStatus = 'CHANNEL_ERROR'
    const warns = []
    const realWarn = console.warn
    console.warn = (...args) => { warns.push(args.join(' ')) }
    const page = await mountHome()
    console.warn = realWarn
    assert.equal(realtime.channels, 1, 'subscribe attempted for an enabled preference')
    assert.equal(realtime.subscribed.length, 1, 'status callback registered')
    assert.equal(warns.some(w => /CHANNEL_ERROR/.test(w)), true, 'failure is surfaced, not hidden')
    // A payload arriving while the channel is not subscribed must not alert.
    alertCalls.length = 0
    for (const handler of realtime.handlers) handler({ new: { message: 'New match' } })
    assert.deepEqual(alertCalls, [], 'no alert from an unsubscribed channel')
    const unmounted = page
    await unmounted.unmount()
    assert.equal(realtime.removed >= 1, true, 'channel removed on unmount')
  }),
]

// =======================================================================
console.log('\nB2 Home — retrieval reliability\n')
// =======================================================================
// G. Ownership: acknowledgement writes, OneSignal, instrumentation
// =======================================================================
const G = [
  record('H-T22', 'Home never writes a celebration acknowledgement', async () => {
    reset({ profile: profileOf(), matches: [{ id: 'h1', user_id: ME, week_id: WEEK, tier1_match_id: 'p1' }] })
    globalThis.sessionStorage.setItem(ackKey(ME, WEEK), '1') // fixture, not a component write
    globalThis.sessionStorage.setItem(ackKey(OTHER, WEEK), '1')
    storageSpy.setItem.length = 0
    storageSpy.removeItem.length = 0

    // 1. a normal load with an eligible week
    let page = await mountHome()
    await settle()
    assert.deepEqual(ackWrites(), [], 'no acknowledgement written by a normal load')
    assert.equal(/CELEBRATION-ROUTE/.test(page.text()), false, 'already acknowledged: no navigation')
    await page.unmount()

    // 2. a failed load and its retry
    state.readErrors = { users: { message: 'boom', code: 'XX000' } }
    page = await mountHome()
    assert.equal(/Try again/.test(page.text()), true, 'a failed load offers retry')
    state.readErrors = {}
    await click(buttonByText(page.host, /Try again/))
    await settle()
    assert.deepEqual(ackWrites(), [], 'no acknowledgement written by a retry')

    // 3. sign-out: the existing removeItem cleanup is expected and is not a write
    await click(buttonByText(page.host, /Sign Out/))
    await settle()
    assert.deepEqual(ackWrites(), [], 'sign-out writes no acknowledgement')
    assert.equal(storageSpy.removeItem.includes(ackKey(ME, WEEK)), true, 'own acknowledgement removed on sign-out')
    assert.equal(storageSpy.removeItem.includes(ackKey(OTHER, WEEK)), false, "another user's acknowledgement untouched")
    await page.unmount()
  }),

  record('H-T23', 'a valid identity registers the OneSignal player once', async () => {
    reset({ profile: profileOf() })
    state.readErrors = { users: { message: 'first attempt fails', code: 'XX000' } }
    resetCalls()
    const page = await mountHome()
    assert.equal(oneSignal.invocations, 0, 'no registration while the profile read failed')
    state.readErrors = {}
    await click(buttonByText(page.host, /Try again/))
    await settle()
    await settle()
    assert.equal(oneSignal.invocations, 1, 'exactly one registration for the successful load')
    const writes = getCalls().filter((c) => c.method === 'write' && c.args?.table === 'users')
    assert.equal(
      writes.some((c) => c.args?.payload?.onesignal_player_id === oneSignal.playerId),
      true,
      'the registration reached the users row',
    )
    await page.unmount()
  }),

  record('H-T24', 'an unusable identity never registers a OneSignal player', async () => {
    for (const session of [{ user: null }, { user: {} }, { user: { id: '' } }, { user: { id: '   ' } }]) {
      reset({ profile: profileOf() })
      const realSession = state.auth.getSession
      state.auth.getSession = async () => ({ data: { session }, error: null })
      resetCalls()
      try {
        const page = await mountHome()
        await settle()
        assert.equal(oneSignal.invocations, 0, `no OneSignal call for ${JSON.stringify(session)}`)
        assert.equal(tableCalls().length, 0, 'no table queries')
        assert.deepEqual(rpcCalls(), [], 'no RPC calls')
        assert.deepEqual(ackWrites(), [], 'no acknowledgement written')
        await page.unmount()
      } finally {
        if (realSession) state.auth.getSession = realSession
        else delete state.auth.getSession
      }
    }
  }),

  record('H-T25', 'the call log observes from() and rpc() independently', async () => {
    reset({ profile: profileOf() })
    resetCalls()
    await client.from('users').select('id').maybeSingle()
    await client.rpc('my_profile')
    assert.equal(tableCalls().includes('users'), true, 'from() is observed with its table')
    assert.equal(rpcCalls().includes('my_profile'), true, 'rpc() is observed with its name')
    assert.equal(tableCalls().includes('my_profile'), false, 'an RPC is not reported as a table')
    assert.equal(rpcCalls().includes('users'), false, 'a table read is not reported as an RPC')
    assert.equal(dbCallCount(), 2, 'both kinds are counted')
  }),
]

// =======================================================================
console.log('\nB2 Home — retrieval reliability\n')
for (const entry of [...A, ...B, ...C, ...D, ...F, ...E, ...G]) await run(entry)

globalThis.alert = realAlert
cleanupDom()

const failed = results.filter((r) => r.status === 'FAIL')
console.log(`\n${results.length - failed.length}/${results.length} Home checks passed`)
if (unhandled.length) {
  console.log(`Unhandled rejections observed: ${unhandled.length}`)
}
if (failed.length) {
  console.log(`\nFailed: ${failed.map((f) => f.id).join(', ')}`)
  process.exit(1)
}
