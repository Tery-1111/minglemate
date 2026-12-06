// WP1 — B2 MatchCelebration reliability.
//
//   node scripts/wp1-celebration.test.mjs
//
// Mounts the REAL src/pages/MatchCelebration.jsx in jsdom against the fake
// Supabase client in otp-mocks.mjs and asserts on rendered DOM, navigation,
// acknowledgement state and timer lifecycle. No network, no credentials, no
// database writes.
//
// HARNESS NOTE (documented limitation, not silently worked around):
// the shared fake client ignores `.eq()` filters on reads, so two different
// partners would both hydrate from `profiles_public` rows[0]. This file
// therefore installs a LOCAL filter-aware wrapper (below) for exactly the
// two tables where partner identity matters. The shared mock is untouched.
//
// Groups:
//   A  retrieval   (C-T01..C-T08, C-T13, C-T25, C-T26)
//   B  privacy     (C-T11, C-T12)
//   C  photos      (C-T09, C-T10)
//   D  recovery    (C-T14, C-T15, C-T16, C-T21)
//   E  ack/timers  (C-T17..C-T20, C-T22, C-T27 replay)
//   F  identity    (C-T23, C-T24)

import assert from 'node:assert/strict'
import { installOtpMocks, getState, getCalls, resetCalls } from './otp-mocks.mjs'
import { setupDom, cleanupDom } from './otp-dom.mjs'

setupDom()
installOtpMocks()

const state = getState()
const client = globalThis.__otpFakeClient

// ---- LOCAL filter-aware reads for partner identity ---------------------
// Reads of these two tables honour `.eq()` (the shared mock does not), while
// still supporting the shared mock's injected `readErrors` and `gates`, so a
// per-partner read can be distinguished and a per-partner error injected.
function installFilterAwareReads() {
  const real = client.from.bind(client)
  client.from = (table) => {
    const builder = real(table)
    const column = table === 'profiles_public' ? 'id' : table === 'photos' ? 'user_id' : null
    if (!column) return builder

    let wanted
    const realEq = builder.eq.bind(builder)
    builder.eq = (col, value) => {
      realEq(col, value)
      if (col === column) wanted = value
      return builder
    }
    const filterRows = (rows) => (wanted === undefined ? rows : rows.filter((r) => r[column] === wanted))
    const read = async () => {
      const gate = state.gates?.[table]
      if (gate) await gate
      const error = state.readErrors?.[table] ?? null
      if (error) return { data: null, error }
      return { data: state.tables?.[table] ?? [], error: null }
    }

    builder.single = async () => {
      const { data, error } = await read()
      return { data: error ? null : filterRows(data)[0] ?? null, error }
    }
    builder.maybeSingle = builder.single
    builder.then = (resolve, reject) =>
      read().then(({ data, error }) => resolve({ data: error ? null : filterRows(data), error }), reject)
    return builder
  }
}
installFilterAwareReads()

function installStorageStub() {
  client.storage = {
    from() {
      return {
        async createSignedUrls(paths) {
          return { data: paths.map((p) => ({ path: p, signedUrl: `signed://${p}` })), error: null }
        },
      }
    },
  }
}
installStorageStub()

const React = (await import('react')).default
const { act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { MemoryRouter, Routes, Route } = await import('react-router-dom')

const { default: MatchCelebration } = await import('../src/pages/MatchCelebration.jsx')
const { default: Home } = await import('../src/pages/Home.jsx')

const WEEK = (() => {
  const now = new Date()
  const start = new Date(now.getFullYear(), 0, 1)
  const week = Math.ceil(((now - start) / 86400000 + start.getDay() + 1) / 7)
  return `${now.getFullYear()}-W${week}`
})()

const ME = 'me-user'
const P1 = 'partner-one'
const P2 = 'partner-two'

const unhandled = []
process.on('unhandledRejection', (err) => { unhandled.push(String((err && err.message) || err)) })

// The one key format both components must agree on, written out here
// independently so a drift in either file fails these tests.
const ackKey = (userId, weekId) => `mm.celebrated.v1:${userId}:${weekId}`
const ACK = ackKey(ME, WEEK)

// Home owns a realtime channel; the cross-component contract test mounts it.
client.channel = () => {
  const channel = {
    on() { return channel },
    subscribe(cb) { if (typeof cb === 'function') cb('SUBSCRIBED'); return channel },
  }
  return channel
}
client.removeChannel = () => {}

// sessionStorage write spy: proves the acknowledgement surface is written
// exactly once and not re-written by a replay.
function installSessionStorageSpy() {
  const log = { setItem: [] }
  const proto = Object.getPrototypeOf(globalThis.window.sessionStorage)
  const originalSet = proto.setItem
  proto.setItem = function setItem(key, value) {
    log.setItem.push({ key: String(key), value: String(value) })
    return originalSet.call(this, key, value)
  }
  return log
}
const storageSpy = installSessionStorageSpy()
const ACK_PREFIX = 'mm.celebrated.v1:'
const ackWrites = () => storageSpy.setItem.filter((call) => call.key.startsWith(ACK_PREFIX))

// ---- DOM helpers -------------------------------------------------------
async function settle(ms = 0) {
  await act(async () => {
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, ms))
    await Promise.resolve()
  })
}

async function mountCelebration() {
  const host = globalThis.document.createElement('div')
  globalThis.document.body.appendChild(host)
  let root
  await act(async () => {
    root = createRoot(host)
    root.render(
      React.createElement(MemoryRouter, { initialEntries: ['/celebration'] },
        React.createElement(Routes, null,
          React.createElement(Route, { path: '/celebration', element: React.createElement(MatchCelebration) }),
          React.createElement(Route, { path: '/matches', element: React.createElement('div', null, 'MATCHES-ROUTE') }),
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
function reset({ tier1 = P1, tier2 = P2, matches, profiles, conversations = [], blocks = [], photos = [] } = {}) {
  state.user = { id: ME }
  state.readErrors = {}
  state.writeErrors = {}
  state.gates = {}
  state.tables = {
    match_history: matches !== undefined
      ? matches
      : [{ id: 'h1', user_id: ME, week_id: WEEK, tier1_match_id: tier1, tier2_match_id: tier2 }],
    profiles_public: profiles !== undefined
      ? profiles
      : [
        { id: P1, full_name: 'Bea', age: 22 },
        { id: P2, full_name: 'Cleo', age: 23 },
      ],
    photos,
    conversations,
    user_blocks: blocks,
  }
  globalThis.sessionStorage.clear()
  storageSpy.setItem.length = 0
  unhandled.length = 0
  installStorageStub()
}

const results = []
const record = (id, name, fn) => ({ id, name, fn })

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

const NO_FALSE_EMPTY = /No matches this week yet\./

// =======================================================================
// A. Retrieval lifecycle
// =======================================================================
const A = [
  record('C-T01', 'two eligible partners are both presented', async () => {
    reset()
    const page = await mountCelebration()
    assert.equal(/Match detected/.test(page.text()), true, 'anticipation beat first')
    await settle(2400)
    assert.equal(/Bea/.test(page.text()), true, 'partner one shown')
    assert.equal(/Cleo/.test(page.text()), true, 'partner two shown')
    assert.equal(/Similarity Match/.test(page.text()), true, 'tier label preserved')
    assert.equal(/Complementary Match/.test(page.text()), true, 'tier label preserved')
    assert.equal(/It's a Match!/.test(page.text()), true, 'peak beat reached')
    assert.equal(/See My Matches/.test(page.text()), true, 'existing CTA preserved')
    assert.equal(NO_FALSE_EMPTY.test(page.text()), false, 'no empty-match copy')
    await page.unmount()
  }),

  record('C-T02', 'one unavailable partner does not become an empty match', async () => {
    reset({ profiles: [{ id: P1, full_name: 'Bea', age: 22 }] }) // P2 row missing
    const page = await mountCelebration()
    await settle(2400)
    assert.equal(/Bea/.test(page.text()), true, 'available partner still presented')
    assert.equal(NO_FALSE_EMPTY.test(page.text()), false, 'no false "no matches" claim')
    assert.equal(/couldn.t be shown/i.test(page.text()), true, 'partial availability stated truthfully')
    assert.equal(globalThis.sessionStorage.getItem(ACK), '1', 'a real partner was revealed, so it is acknowledged')
    await page.unmount()
  }),

  record('C-T03', 'row with no partner ids is the legitimate EMPTY state', async () => {
    reset({ tier1: null, tier2: null })
    const page = await mountCelebration()
    await settle(300)
    assert.equal(NO_FALSE_EMPTY.test(page.text()), true, 'approved empty copy preserved verbatim')
    assert.equal(/It's a Match!/.test(page.text()), true, 'approved title preserved')
    assert.equal(page.text().includes('Your weekly connections are ready.'), true, 'approved subtitle preserved')
    assert.equal(/See My Matches/.test(page.text()), true, 'approved CTA preserved')
    assert.equal(page.host.querySelector('[role="alert"]'), null, 'empty is a status, not an error')
    assert.equal(/Try again/.test(page.text()), true, 'retry control available in EMPTY')
    assert.equal(buttons(page.host).filter((b) => /See My Matches/.test(b.textContent || '')).length, 1, 'one navigation control')
    assert.equal(globalThis.sessionStorage.length, 0, 'empty is never acknowledged')
    await page.unmount()
  }),

  record('C-T04', 'no allocation row is the legitimate EMPTY state', async () => {
    reset({ matches: [] })
    const page = await mountCelebration()
    await settle(300)
    assert.equal(NO_FALSE_EMPTY.test(page.text()), true, 'approved empty copy preserved verbatim')
    assert.equal(/It's a Match!/.test(page.text()), true, 'approved title preserved')
    assert.equal(page.text().includes('Your weekly connections are ready.'), true, 'approved subtitle preserved')
    assert.equal(/See My Matches/.test(page.text()), true, 'navigation to Matches preserved')
    assert.equal(/Try again/.test(page.text()), true, 'retry control available in EMPTY')
    assert.equal(globalThis.sessionStorage.length, 0, 'no acknowledgement for an empty result')
    // EMPTY is not the failure presentation: no failure title and no alert role.
    assert.equal(/couldn.t show your match/i.test(page.text()), false, 'not rendered as a failure')
    assert.equal(page.host.querySelector('[role="alert"]'), null, 'no alert role in EMPTY')
    await page.unmount()
  }),

  record('C-T05', 'match-history error is FAILED, never EMPTY', async () => {
    reset()
    state.readErrors = { match_history: { message: 'boom: relation match_history at 10.1.1.1', code: 'XX000' } }
    const page = await mountCelebration()
    await settle(400)
    assert.equal(NO_FALSE_EMPTY.test(page.text()), false, 'failed retrieval is not an empty match')
    assert.equal(/couldn.t show your match/i.test(page.text()), true, 'failure stated')
    assert.equal(page.host.querySelector('[role="alert"]') !== null, true, 'failure announced')
    assert.equal(/Try again/.test(page.text()), true, 'retry offered')
    assert.equal(/Go to Matches/.test(page.text()), true, 'route out offered')
    assert.equal(/10\.1\.1\.1|relation/i.test(page.text()), false, 'no raw error text')
    assert.equal(globalThis.sessionStorage.length, 0, 'failed retrieval is not acknowledged')
    await page.unmount()
  }),

  record('C-T06', 'match-history thrown exception is FAILED without unhandled rejection', async () => {
    reset()
    const realFrom = client.from.bind(client)
    client.from = (table) => {
      const builder = realFrom(table)
      if (table !== 'match_history') return builder
      builder.maybeSingle = async () => { throw new Error('synthetic throw') }
      return builder
    }
    try {
      const page = await mountCelebration()
      await settle(400)
      assert.equal(NO_FALSE_EMPTY.test(page.text()), false, 'no false empty claim')
      assert.equal(/Try again/.test(page.text()), true, 'retry offered')
      assert.equal(/Go to Matches/.test(page.text()), true, 'route out offered')
      await page.unmount()
    } finally {
      client.from = realFrom
      installFilterAwareReads()
    }
    assert.deepEqual(unhandled, [], 'no unhandled rejection')
  }),

  record('C-T07', 'partner-profile error never produces empty-match copy', async () => {
    reset()
    state.readErrors = { profiles_public: { message: 'boom', code: 'XX000' } }
    const page = await mountCelebration()
    await settle(400)
    assert.equal(NO_FALSE_EMPTY.test(page.text()), false, 'hydration failure is not "no matches"')
    assert.equal(/couldn.t load your match details/i.test(page.text()), true, 'honest message')
    assert.equal(globalThis.sessionStorage.length, 0, 'no acknowledgement')
    await page.unmount()
  }),

  record('C-T08', 'partner-profile thrown exception does not crash or hang', async () => {
    reset()
    const realFrom = client.from.bind(client)
    client.from = (table) => {
      const builder = realFrom(table)
      if (table !== 'profiles_public') return builder
      builder.single = async () => { throw new Error('synthetic profile throw') }
      return builder
    }
    try {
      const page = await mountCelebration()
      await settle(400)
      assert.equal(/Match detected/.test(page.text()), false, 'not stuck on the anticipation beat')
      assert.equal(/Try again/.test(page.text()), true, 'recovery offered')
      assert.equal(/Go to Matches/.test(page.text()), true, 'route out offered')
      await page.unmount()
    } finally {
      client.from = realFrom
      installFilterAwareReads()
    }
    assert.deepEqual(unhandled, [], 'no unhandled rejection')
  }),

  record('C-T13', 'both partners unreadable is FAILED, not EMPTY', async () => {
    reset()
    state.readErrors = { profiles_public: { message: 'still down', code: 'XX000' } }
    const page = await mountCelebration()
    await settle(400)
    assert.equal(NO_FALSE_EMPTY.test(page.text()), false, 'no false empty claim')
    assert.equal(/It's a Match!/.test(page.text()), false, 'no peak-beat claim either')
    assert.equal(/Try again/.test(page.text()), true, 'retry available')
    assert.equal(/Go to Matches/.test(page.text()), true, 'Matches route available')
    assert.equal(globalThis.sessionStorage.length, 0, 'no acknowledgement')
    await page.unmount()
  }),

  record('C-T25', 'EMPTY retry recovers into the normal reveal and acknowledges then only', async () => {
    reset({ matches: [] }) // genuine empty allocation
    const page = await mountCelebration()
    await settle(300)
    assert.equal(NO_FALSE_EMPTY.test(page.text()), true, 'empty state shown first')
    assert.equal(/Try again/.test(page.text()), true, 'retry control available')

    // A later visit finds this week's allocation: a fresh retrieval must
    // pick it up. (before/after because the call log spans the suite.)
    const before = readTables().filter((t) => t === 'match_history').length
    state.tables.match_history = [{ id: 'h1', user_id: ME, week_id: WEEK, tier1_match_id: P1, tier2_match_id: null }]
    await click(buttonByText(page.host, /Try again/))
    const after = readTables().filter((t) => t === 'match_history').length
    assert.equal(after > before, true, 'retry issued a fresh match-history retrieval')

    assert.equal(/Match detected/.test(page.text()), true, 'retry re-enters the existing loading state')
    assert.equal(NO_FALSE_EMPTY.test(page.text()), false, 'the empty state was cleared')
    assert.equal(globalThis.sessionStorage.getItem(ACK), null, 'loading never acknowledges')

    await settle(2400)
    assert.equal(/Bea/.test(page.text()), true, 'the recovered partner is presented')
    assert.equal(/Cleo/.test(page.text()), false, 'only the partner that was actually allocated')
    assert.equal(/It's a Match!/.test(page.text()), true, 'the normal reveal completed')
    assert.equal(/See My Matches/.test(page.text()), true, 'peak CTA restored')
    assert.equal(globalThis.sessionStorage.getItem(ACK), '1', 'acknowledged only after the reveal completed')
    assert.equal(globalThis.sessionStorage.length, 1, 'exactly one acknowledgement entry')
    await page.unmount()
  }),

  record('C-T26', 'EMPTY retry can land in the controlled failure state', async () => {
    reset({ matches: [] })
    const page = await mountCelebration()
    await settle(300)
    assert.equal(NO_FALSE_EMPTY.test(page.text()), true, 'empty state shown first')
    assert.equal(globalThis.sessionStorage.length, 0, 'empty acknowledged nothing')

    state.readErrors = { match_history: { message: 'down again', code: 'XX000' } }
    await click(buttonByText(page.host, /Try again/))
    assert.equal(globalThis.sessionStorage.getItem(ACK), null, 'nothing acknowledged while retrying')
    await settle(300)

    assert.equal(/couldn.t show your match/i.test(page.text()), true, 'controlled failure state')
    assert.equal(page.host.querySelector('[role="alert"]') !== null, true, 'failure announced')
    assert.equal(NO_FALSE_EMPTY.test(page.text()), false, 'a failure is not an empty state')
    assert.equal(/Try again/.test(page.text()), true, 'retry remains available')
    assert.equal(/Go to Matches/.test(page.text()), true, 'Matches navigation remains available')
    assert.equal(globalThis.sessionStorage.length, 0, 'no acknowledgement for a failed retry')
    assert.deepEqual(unhandled, [], 'no unhandled rejection')
    await page.unmount()
  }),
]

// =======================================================================
// B. Partner eligibility and privacy
// =======================================================================
const B = [
  record('C-T11', 'a blocked partner is not displayed', async () => {
    reset({ blocks: [{ blocker_id: ME, blocked_id: P1 }] })
    const page = await mountCelebration()
    await settle(2400)
    assert.equal(/Bea/.test(page.text()), false, 'blocked partner is not exposed')
    assert.equal(/Cleo/.test(page.text()), true, 'the other eligible partner is shown')
    assert.equal(NO_FALSE_EMPTY.test(page.text()), false, 'no empty-match claim')
    await page.unmount()
  }),

  record('C-T12', 'all partners ineligible is stated accurately', async () => {
    reset({ blocks: [{ blocker_id: ME, blocked_id: P1 }, { blocker_id: P2, blocked_id: ME }] })
    const page = await mountCelebration()
    await settle(400)
    assert.equal(/Bea/.test(page.text()), false, 'blocked partner not exposed')
    assert.equal(/Cleo/.test(page.text()), false, 'blocked partner not exposed')
    assert.equal(NO_FALSE_EMPTY.test(page.text()), false, '"no matches this week" would be untrue')
    assert.equal(/no longer available/i.test(page.text()), true, 'accurate copy')
    assert.equal(/It's a Match!/.test(page.text()), true, 'approved title preserved for this state too')
    assert.equal(page.text().includes('Your weekly connections are ready.'), true, 'approved subtitle preserved')
    assert.equal(/Try again/.test(page.text()), true, 'retry control available when all partners are hidden')
    assert.equal(/See My Matches/.test(page.text()), true, 'navigation to Matches available')
    assert.equal(globalThis.sessionStorage.length, 0, 'nothing presented, nothing acknowledged')
    await page.unmount()
  }),

  record('C-T11b', 'unmatched conversation hides the partner too', async () => {
    reset({ conversations: [{ user_a_id: ME, user_b_id: P1, status: 'unmatched' }] })
    const page = await mountCelebration()
    await settle(400)
    assert.equal(/Bea/.test(page.text()), false, 'unmatched partner is not exposed')
    await page.unmount()
  }),

  record('C-T11c', 'unreadable eligibility list fails closed', async () => {
    reset()
    state.readErrors = { user_blocks: { message: 'boom', code: 'XX000' } }
    const page = await mountCelebration()
    await settle(400)
    assert.equal(/Bea/.test(page.text()), false, 'cannot prove eligibility, so nothing is shown')
    assert.equal(/Cleo/.test(page.text()), false, 'cannot prove eligibility, so nothing is shown')
    assert.equal(NO_FALSE_EMPTY.test(page.text()), false, 'not reported as an empty match')
    assert.equal(/Try again/.test(page.text()), true, 'recovery offered')
    assert.equal(globalThis.sessionStorage.length, 0, 'no acknowledgement')
    await page.unmount()
  }),
]

// =======================================================================
// C. Photos and storage signing
// =======================================================================
const C = [
  record('C-T09', 'photo read failure keeps the partner presentable', async () => {
    reset({ photos: [{ user_id: P1, photo_url: 'https://x.supabase.co/storage/v1/object/public/user-photos/one/face.jpg', photo_type: 'facial' }] })
    state.readErrors = { photos: { message: 'boom', code: 'XX000' } }
    const page = await mountCelebration()
    await settle(2400)
    assert.equal(/Bea/.test(page.text()), true, 'partner still presented')
    assert.equal(/Bea, 22/.test(page.text()), true, 'name and age intact')
    assert.equal(/user-photos\/|storage\/v1/.test(page.text()), false, 'no raw storage path exposed')
    await page.unmount()
  }),

  record('C-T10', 'storage-signing exception falls back, never crashes', async () => {
    reset({ photos: [{ user_id: P1, photo_url: 'https://x.supabase.co/storage/v1/object/public/user-photos/one/face.jpg', photo_type: 'facial' }] })
    client.storage = {
      from() {
        return { async createSignedUrls() { throw new Error('storage unreachable') } }
      },
    }
    const page = await mountCelebration()
    await settle(2400)
    assert.equal(/Bea/.test(page.text()), true, 'partner still presented after a signing throw')
    assert.equal(/Cleo/.test(page.text()), true, 'the other partner is unaffected')
    assert.equal(page.host.querySelector('img.celebration-photo') === null, true, 'silhouette fallback used')
    await page.unmount()
    assert.deepEqual(unhandled, [], 'no unhandled rejection')
  }),
]

// =======================================================================
// D. Recovery, navigation and staleness
// =======================================================================
const D = [
  record('C-T14', 'retry after failure recovers and restarts the reveal', async () => {
    reset()
    state.readErrors = { match_history: { message: 'temporary', code: 'XX000' } }
    const page = await mountCelebration()
    await settle(400)
    assert.equal(/Try again/.test(page.text()), true, 'retry offered')
    state.readErrors = {}
    await click(buttonByText(page.host, /Try again/))
    assert.equal(/Match detected/.test(page.text()), true, 'retry returns to a loading reveal')
    await settle(2400)
    assert.equal(/Bea/.test(page.text()), true, 'correct partner displayed after retry')
    assert.equal(/See My Matches/.test(page.text()), true, 'reveal completed')
    assert.equal(globalThis.sessionStorage.getItem(ACK), '1', 'acknowledged after a completed reveal')
    await page.unmount()
  }),

  record('C-T15', 'failed retry stays FAILED with no duplicate reveal', async () => {
    reset()
    state.readErrors = { match_history: { message: 'still down', code: 'XX000' } }
    const page = await mountCelebration()
    await settle(400)
    await click(buttonByText(page.host, /Try again/))
    await settle(300)
    assert.equal(/Try again/.test(page.text()), true, 'retry remains available')
    assert.equal(/It's a Match!/.test(page.text()), false, 'no animation ran')
    assert.equal(buttons(page.host).filter((b) => /Try again/.test(b.textContent || '')).length, 1, 'exactly one retry control')
    assert.equal(globalThis.sessionStorage.length, 0, 'no acknowledgement')
    await page.unmount()
  }),

  record('C-T16', 'a route to Matches exists in every phase', async () => {
    // loading
    reset()
    let release
    state.gates = { match_history: new Promise((r) => { release = r }) }
    let page = await mountCelebration()
    assert.equal(/Go to Matches/.test(page.text()), true, 'loading phase escape route')
    release()
    await settle(400)
    // detecting (ready, before the 900 ms beat)
    assert.equal(/Go to Matches/.test(page.text()), true, 'detecting phase escape route')
    await settle(1000)
    assert.equal(/Go to Matches/.test(page.text()), true, 'revealing phase escape route')
    await settle(1400)
    assert.equal(/See My Matches/.test(page.text()), true, 'matched phase CTA')
    await click(buttonByText(page.host, /See My Matches/))
    assert.equal(/MATCHES-ROUTE/.test(page.text()), true, 'navigates to Matches')
    await page.unmount()

    // empty
    reset({ tier1: null, tier2: null })
    page = await mountCelebration()
    await settle(300)
    assert.equal(/See My Matches/.test(page.text()), true, 'empty phase route')
    await page.unmount()

    // failed
    reset()
    state.readErrors = { match_history: { message: 'down', code: 'XX000' } }
    page = await mountCelebration()
    await settle(400)
    assert.equal(/Go to Matches/.test(page.text()), true, 'failed phase route')
    await click(buttonByText(page.host, /Go to Matches/))
    assert.equal(/MATCHES-ROUTE/.test(page.text()), true, 'failed phase navigation works')
    await page.unmount()
  }),

  record('C-T21', 'a stale retrieval cannot replace a newer retry', async () => {
    reset()
    state.readErrors = { match_history: { message: 'first attempt fails', code: 'XX000' } }
    const page = await mountCelebration()
    await settle(400)
    assert.equal(/Try again/.test(page.text()), true, 'retry offered')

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
      gates[1]() // newest first
      await settle()
      await settle()
      assert.equal(/Bea/.test(page.text()), true, 'newest attempt presented the partners')
      gates[0]() // stale attempt last
      await settle()
      await settle()
      assert.equal(buttons(page.host).filter((b) => /Bea/.test(b.textContent || '')).length <= 1, true, 'no duplicated cards from a stale attempt')
      assert.equal(/Cleo/.test(page.text()), true, 'stale attempt did not wipe the newest result')
      await page.unmount()
    } finally {
      if (realSession) state.auth.getSession = realSession
      else delete state.auth.getSession
    }
  }),
]

// =======================================================================
// E. Acknowledgement and timers
// =======================================================================
const E = [
  record('C-T17', 'acknowledgement is written only after the reveal completes', async () => {
    reset()
    const page = await mountCelebration()
    assert.equal(globalThis.sessionStorage.getItem(ACK), null, 'not at mount')
    await settle(300)
    assert.equal(/Match detected/.test(page.text()), true, 'still detecting')
    assert.equal(globalThis.sessionStorage.getItem(ACK), null, 'not during detecting')
    await settle(900)
    assert.equal(globalThis.sessionStorage.getItem(ACK), null, 'not during revealing')
    await settle(1400)
    assert.equal(/It's a Match!/.test(page.text()), true, 'reveal completed')
    assert.equal(globalThis.sessionStorage.getItem(ACK), '1', 'acknowledged after the reveal')
    await page.unmount()
  }),

  record('C-T27', 'an already acknowledged week is not replayed', async () => {
    // Control is C-T17 above: the same fixture with no acknowledgement reveals
    // the partner and writes the key exactly once.
    reset() // valid identity, this week's allocation, both partners eligible
    globalThis.sessionStorage.setItem(ACK, '1') // this tab has already celebrated
    storageSpy.setItem.length = 0 // ignore the fixture write
    resetCalls()
    const page = await mountCelebration()
    await settle()

    // The guard fires once the user and the allocation are both known.
    assert.equal(/MATCHES-ROUTE/.test(page.text()), true, 'sent to Matches')
    assert.equal(/It's a Match!/.test(page.text()), false, 'no reveal')
    assert.equal(/Bea/.test(page.text()), false, 'no partner shown')
    assert.equal(/Cleo/.test(page.text()), false, 'no fallback partner shown')
    assert.equal(page.host.querySelector('[role="alert"]') !== null, false, 'not reported as a failure')
    assert.equal(page.host.querySelector('[aria-busy="true"]') !== null, false, 'not left loading')

    // No second write, and the stored acknowledgement is untouched.
    assert.deepEqual(ackWrites(), [], 'no acknowledgement written again')
    assert.equal(globalThis.sessionStorage.getItem(ACK), '1', 'acknowledgement unchanged')

    // No reveal timer was armed: nothing appears after the full schedule.
    await settle(2400)
    assert.equal(/MATCHES-ROUTE/.test(page.text()), true, 'still on Matches')
    assert.equal(/It's a Match!/.test(page.text()), false, 'no deferred reveal')
    assert.deepEqual(ackWrites(), [], 'still no acknowledgement write')

    // The partner reads are not even needed to reach that decision.
    assert.equal(readTables().includes('profiles_public'), false, 'no partner profile reads')
    assert.equal(readTables().includes('user_blocks'), false, 'no block reads')
    assert.deepEqual(unhandled, [], 'no unhandled rejection')
    await page.unmount()
  }),

  record('C-T17b', 'the key is user+week scoped and Home reads the one it writes', async () => {
    // 1. The celebration writes exactly this key ...
    //    (Home's own fixtures are seeded here too, so the acknowledgement
    //    written below survives into step 2 — nothing clears storage in
    //    between.)
    reset()
    state.tables.users = [{ id: ME, full_name: 'Ama', section1_complete: true, notifications_enabled: true }]
    const page = await mountCelebration()
    await settle(2400)
    assert.equal(globalThis.sessionStorage.getItem(ackKey(ME, WEEK)), '1', 'user + week in the key')
    assert.equal(globalThis.sessionStorage.length, 1, 'one entry only')
    await page.unmount()

    // 2. ... and a Home visit for the same user+week is suppressed by it.
    //    That is the cross-component contract: one format, not two.
    async function mountHomeAt() {
      const host = globalThis.document.createElement('div')
      globalThis.document.body.appendChild(host)
      let root
      await act(async () => {
        root = createRoot(host)
        root.render(
          React.createElement(MemoryRouter, { initialEntries: ['/home'] },
            React.createElement(Routes, null,
              React.createElement(Route, { path: '/home', element: React.createElement(Home) }),
              React.createElement(Route, { path: '/celebration', element: React.createElement('div', null, 'CELEBRATION-ROUTE') })
            ))
        )
      })
      await settle()
      await settle()
      return { host, root }
    }

    const sameWeek = await mountHomeAt()
    assert.equal(/CELEBRATION-ROUTE/.test(sameWeek.host.textContent || ''), false, 'Home honours the celebration key')
    await act(async () => { sameWeek.root.unmount() })
    sameWeek.host.remove()

    globalThis.sessionStorage.clear()
    globalThis.sessionStorage.setItem(ackKey(ME, '1999-W01'), '1')
    const otherWeek = await mountHomeAt()
    assert.equal(/CELEBRATION-ROUTE/.test(otherWeek.host.textContent || ''), true, 'a different week is not suppressed')
    await act(async () => { otherWeek.root.unmount() })
    otherWeek.host.remove()
  }),

  record('C-T18', 'another user or week is not suppressed or overwritten', async () => {
    reset()
    globalThis.sessionStorage.setItem(ackKey('someone-else', WEEK), '1')
    globalThis.sessionStorage.setItem(ackKey(ME, '1999-W01'), '1')
    const page = await mountCelebration()
    await settle(2400)
    assert.equal(globalThis.sessionStorage.getItem(ACK), '1', 'own user+week written regardless')
    assert.equal(globalThis.sessionStorage.getItem(ackKey('someone-else', WEEK)), '1', "another user's entry untouched")
    assert.equal(globalThis.sessionStorage.getItem(ackKey(ME, '1999-W01')), '1', 'another week untouched')
    await page.unmount()
  }),

  record('C-T19', 'repeated callbacks cannot duplicate the acknowledgement', async () => {
    reset()
    const page = await mountCelebration()
    await settle(2400)
    assert.equal(globalThis.sessionStorage.length, 1, 'exactly one entry')
    await settle(1500) // further timer activity must not add anything
    assert.equal(globalThis.sessionStorage.length, 1, 'still exactly one entry')
    assert.equal(globalThis.sessionStorage.getItem(ACK), '1', 'valued, not duplicated')
    await page.unmount()
  }),

  record('C-T20', 'unmounting before the reveal leaves no acknowledgement and no timers', async () => {
    reset()
    const page = await mountCelebration()
    assert.equal(/Match detected/.test(page.text()), true, 'mid-reveal')
    await page.unmount()
    await settle(2600) // the old timers would have fired by now
    assert.equal(globalThis.sessionStorage.getItem(ACK), null, 'an interrupted reveal is not acknowledged')
    assert.deepEqual(unhandled, [], 'no unhandled rejection after unmount')
  }),

  record('C-T20b', 'retry after a partial reveal never acknowledges the first attempt', async () => {
    reset()
    state.readErrors = { match_history: { message: 'down', code: 'XX000' } }
    const page = await mountCelebration()
    await settle(400)
    state.readErrors = {}
    await click(buttonByText(page.host, /Try again/))
    // Only the in-flight attempt is alive; nothing is acknowledged yet.
    assert.equal(globalThis.sessionStorage.getItem(ACK), null, 'no acknowledgement from the failed attempt')
    await settle(2400)
    assert.equal(globalThis.sessionStorage.getItem(ACK), '1', 'acknowledged once, by the successful attempt')
    assert.equal(globalThis.sessionStorage.length, 1, 'single entry')
    await page.unmount()
  }),

  record('C-T22', 'returned errors and thrown exceptions produce no unhandled rejection', async () => {
    reset()
    state.readErrors = { match_history: { message: 'down', code: 'XX000' } }
    let page = await mountCelebration()
    await settle(300)
    await page.unmount()

    reset()
    const realSession = state.auth.getSession
    state.auth.getSession = async () => { throw new Error('session transport failure') }
    try {
      page = await mountCelebration()
      await settle(300)
      assert.equal(/Try again/.test(page.text()), true, 'session throw becomes a recoverable failure')
      await page.unmount()
    } finally {
      if (realSession) state.auth.getSession = realSession
      else delete state.auth.getSession
    }
    assert.deepEqual(unhandled, [], 'no unhandled rejection at any point')
  }),
]

// =======================================================================
// F. Session identity (no usable user id)
// =======================================================================
const F = [
  record('C-T23', 'a session without a user is a controlled auth failure', async () => {
    reset()
    const realSession = state.auth.getSession
    state.auth.getSession = async () => ({ data: { session: { user: null } }, error: null })
    resetCalls() // count only the queries this mount issues
    try {
      const page = await mountCelebration()
      assert.equal(/couldn.t show your match/i.test(page.text()), true, 'failure stated')
      assert.equal(page.host.querySelector('[role="alert"]') !== null, true, 'failure announced')
      assert.equal(/session may have expired/i.test(page.text()), true, 'authentication failure copy')
      assert.equal(NO_FALSE_EMPTY.test(page.text()), false, 'not reported as an empty match')
      assert.equal(/Try again/.test(page.text()), true, 'retry offered')
      assert.equal(/Go to Matches/.test(page.text()), true, 'route out offered')
      for (const table of ['match_history', 'profiles_public', 'photos', 'conversations', 'user_blocks']) {
        assert.equal(readTables().includes(table), false, `no ${table} query with a null id`)
      }
      assert.equal(dbCallCount(), 0, 'not one table query or RPC with a null id')
      assert.deepEqual(rpcCalls(), [], 'no RPC calls with a null id')
      assert.equal(globalThis.sessionStorage.length, 0, 'no acknowledgement written')
      assert.deepEqual(unhandled, [], 'no unhandled rejection')

      // Recovery preserved: a valid identity on retry reaches READY.
      state.auth.getSession = realSession
      await click(buttonByText(page.host, /Try again/))
      await settle(2400)
      assert.equal(/Bea/.test(page.text()), true, 'retry with a valid identity recovers')
      assert.equal(globalThis.sessionStorage.getItem(ACK), '1', 'acknowledged after the recovered reveal')
      await page.unmount()
    } finally {
      state.auth.getSession = realSession
    }
  }),

  record('C-T24', 'a session without a user id is a controlled auth failure', async () => {
    for (const user of [{}, { id: null }, { id: '' }, { id: '   ' }]) {
      reset()
      const realSession = state.auth.getSession
      state.auth.getSession = async () => ({ data: { session: { user } }, error: null })
      resetCalls() // count only the queries this mount issues
      try {
        const page = await mountCelebration()
        assert.equal(page.host.querySelector('[role="alert"]') !== null, true, `failure announced for ${JSON.stringify(user)}`)
        assert.equal(/session may have expired/i.test(page.text()), true, 'authentication failure copy')
        assert.equal(NO_FALSE_EMPTY.test(page.text()), false, 'no false empty-match copy')
        assert.equal(/Go to Matches/.test(page.text()), true, 'route out offered')
        for (const table of ['match_history', 'profiles_public', 'photos', 'conversations', 'user_blocks']) {
          assert.equal(readTables().includes(table), false, `no ${table} query with an unusable id`)
        }
        assert.equal(dbCallCount(), 0, 'not one table query or RPC with an unusable id')
        assert.deepEqual(rpcCalls(), [], 'no RPC calls with an unusable id')
        assert.equal(globalThis.sessionStorage.length, 0, 'no acknowledgement written')
        assert.deepEqual(unhandled, [], 'no unhandled rejection')
        await page.unmount()
      } finally {
        state.auth.getSession = realSession
      }
    }
  }),

  record('C-T28', 'the call log observes from() and rpc() independently', async () => {
    reset()
    resetCalls()
    await client.from('match_history').select('id').maybeSingle()
    await client.rpc('my_profile')
    assert.equal(tableCalls().includes('match_history'), true, 'from() is observed with its table')
    assert.equal(rpcCalls().includes('my_profile'), true, 'rpc() is observed with its name')
    assert.equal(tableCalls().includes('my_profile'), false, 'an RPC is not reported as a table')
    assert.equal(rpcCalls().includes('match_history'), false, 'a table read is not reported as an RPC')
    assert.equal(dbCallCount(), 2, 'both kinds are counted')
  }),
]

// =======================================================================
console.log()
console.log('B2 MatchCelebration - reliability, privacy and acknowledgement')
console.log()
for (const entry of [...A, ...B, ...C, ...D, ...E, ...F]) await run(entry)

cleanupDom()

const failed = results.filter((r) => r.status === 'FAIL')
console.log(`\n${results.length - failed.length}/${results.length} celebration checks passed`)
if (unhandled.length) console.log(`Unhandled rejections observed: ${unhandled.length}`)
if (failed.length) {
  console.log(`\nFailed: ${failed.map((f) => f.id).join(', ')}`)
  process.exit(1)
}
