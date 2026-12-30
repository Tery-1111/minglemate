// WP1 — B0 retrieval-failure conventions and B1 Section 1 reliability.
//
//   node scripts/wp1-section1.test.mjs
//
// Mounts the REAL src/pages/Section1.jsx in jsdom against the fake Supabase
// client in otp-mocks.mjs and asserts on rendered DOM + recorded database
// calls. No network, no credentials, no database writes.
//
// Groups:
//   A  retrieval  (A1 success+data, A2 success+empty, A3 failure, A4 retry)
//   B  saving     (B1 success, B2 failure, B3 retry, B4 repeated failure)
//   C  integrity  (C1 failure≠empty, C2 answers kept, C3 loading ends,
//                  C4 retry consistency, C5 newest response wins)

import assert from 'node:assert/strict'
import { installOtpMocks, getState, callsTo } from './otp-mocks.mjs'
import { setupDom, cleanupDom, getBodyText } from './otp-dom.mjs'

setupDom()
installOtpMocks()

const React = (await import('react')).default
const { act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { MemoryRouter, Routes, Route } = await import('react-router-dom')

const { default: Section1 } = await import('../src/pages/Section1.jsx')
const { section1Questions } = await import('../src/data/section1Questions.js')
const { classifyFailure, FAILURE_KIND } = await import('../src/lib/retrieval.js')

const Q = section1Questions
const TOTAL = Q.length

// ----------------------------------------------------------------------
// DOM helpers
// ----------------------------------------------------------------------

async function settle() {
  await act(async () => {
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 0))
    await Promise.resolve()
  })
}

function allButtons() {
  return Array.from(globalThis.document.querySelectorAll('button'))
}

function buttonByText(re) {
  return allButtons().find((b) => re.test((b.textContent || '').trim()))
}

function optionButton(text) {
  return allButtons().find((b) => (b.textContent || '').trim() === text)
}

async function click(el) {
  assert.ok(el, 'expected an element to click')
  await act(async () => {
    el.dispatchEvent(new globalThis.window.Event('click', { bubbles: true, cancelable: true }))
  })
  await settle()
}

function body() {
  return getBodyText()
}

function has(re) {
  return re.test(body())
}

// ----------------------------------------------------------------------
// Fixtures
// ----------------------------------------------------------------------

const DB_ERROR = { message: 'database exploded: relation "x" at 10.0.0.1', code: 'XX000' }

// A synthetic error carrying the kind of internal detail that must never reach
// the browser console or the rendered copy.
const SENSITIVE_ERROR = {
  message: 'SENSITIVE-MARKER relation "user_responses" fails at db-internal.minglemate.local:5432',
  details: 'SENSITIVE-DETAIL-MARKER stack trace from pg:5432',
  hint: 'SENSITIVE-HINT-MARKER',
  code: 'XX000',
}

const SENSITIVE_MARKERS = [
  'SENSITIVE-MARKER',
  'SENSITIVE-DETAIL-MARKER',
  'SENSITIVE-HINT-MARKER',
  'db-internal.minglemate.local',
]

// Console capture for the B-LOG tests: records every console call so a test
// can prove no raw database detail is logged. Restored in a finally, so a
// failing assertion cannot leave the console stubbed for later tests.
const CONSOLE_METHODS = ['error', 'warn', 'log', 'info', 'debug']

function serializeConsoleArg(arg) {
  if (typeof arg === 'string') return arg
  if (arg instanceof Error) return `${arg.name}: ${arg.message} ${arg.stack || ''}`
  try { return JSON.stringify(arg) } catch { return String(arg) }
}

async function withConsoleCapture(fn) {
  const original = {}
  const recorded = []
  for (const method of CONSOLE_METHODS) {
    original[method] = console[method]
    console[method] = (...args) => {
      recorded.push({ method, text: args.map(serializeConsoleArg).join(' ') })
    }
  }
  try {
    await fn(recorded)
  } finally {
    for (const method of CONSOLE_METHODS) console[method] = original[method]
  }
  return recorded
}

function resetState() {
  const s = getState()
  s.calls = []
  s.auth = {}
  s.user = { id: 'u-1', email: 'student@campus.test' }
  s.tables = { users: [{ id: 'u-1', section1_progress: 0 }], user_responses: [] }
  s.rpc = { my_profile: { data: [profileRow()], error: null } }
  s.readErrors = {}
  s.writeErrors = {}
  s.rpcErrors = {}
  s.gates = {}
  s.functions = {}
}

function profileRow(overrides = {}) {
  return { id: 'u-1', section1_complete: false, section1_progress: 0, ...overrides }
}

function setProfile(overrides = {}) {
  getState().rpc.my_profile = { data: [profileRow(overrides)], error: null }
}

function setStoredAnswers(slots) {
  const arr = Array.from({ length: TOTAL }, () => null)
  for (const [index, value] of Object.entries(slots)) arr[Number(index)] = value
  getState().tables.user_responses = [{ responses_array: arr }]
}

// ----------------------------------------------------------------------
// Render
// ----------------------------------------------------------------------

let currentRoot = null

async function unmountCurrent() {
  if (currentRoot) {
    const r = currentRoot
    currentRoot = null
    await act(async () => { r.unmount() })
  }
}

async function renderSection1(entry = '/section1') {
  await unmountCurrent()
  const container = globalThis.document.getElementById('root')
  container.innerHTML = ''
  const root = createRoot(container)
  currentRoot = root
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [entry] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/section1', element: React.createElement(Section1) }),
          React.createElement(Route, { path: '/discover', element: React.createElement('div', null, 'ROUTE:/discover') }),
          React.createElement(Route, { path: '/section2', element: React.createElement('div', null, 'ROUTE:/section2') }),
          React.createElement(Route, { path: '/profile', element: React.createElement('div', null, 'ROUTE:/profile') }),
          React.createElement(Route, { path: '/login', element: React.createElement('div', null, 'ROUTE:/login') })
        )
      )
    )
  })
  await settle()
}

// ----------------------------------------------------------------------
// Runner
// ----------------------------------------------------------------------

const results = []
async function test(id, name, fn) {
  resetState()
  await unmountCurrent()
  cleanupDom()
  try {
    await fn()
    results.push({ id, name, ok: true })
    console.log(`PASS  ${id}  ${name}`)
  } catch (err) {
    results.push({ id, name, ok: false, error: err.message })
    console.log(`FAIL  ${id}  ${name}`)
    console.log(`      ${err.message}`)
  }
}

// ======================================================================
// GROUP A — RETRIEVAL
// ======================================================================

await test('A1', 'Successful retrieval with data renders it, ends loading, shows no error', async () => {
  setStoredAnswers({ 0: Q[0].options[1] })
  await renderSection1()

  assert.ok(has(new RegExp(`Question 1 of ${TOTAL}`)), 'question 1 is rendered')
  assert.ok(!has(/Loading your questionnaire/), 'loading state has ended')
  assert.ok(!has(/couldn.t load|please try again/i), 'no retrieval error is shown')

  const selected = optionButton(Q[0].options[1])
  assert.ok(selected, 'the stored answer is shown as an option')
  assert.equal(selected.getAttribute('aria-pressed'), 'true', 'stored answer is selected')

  const other = optionButton(Q[0].options[0])
  assert.equal(other.getAttribute('aria-pressed'), 'false', 'other options stay unselected')
})

await test('A2', 'Successful retrieval with no saved answers starts at question 1 with no error', async () => {
  await renderSection1()

  assert.ok(has(new RegExp(`Question 1 of ${TOTAL}`)), 'question 1 is rendered')
  assert.ok(!has(/Loading your questionnaire/), 'loading state has ended')
  assert.ok(!has(/couldn.t load/i), 'a legitimate empty result is not an error')
  assert.ok(!has(/Try again/), 'no retry is offered when nothing failed')

  const opts = allButtons().filter((b) => Q[0].options.includes((b.textContent || '').trim()))
  assert.equal(opts.length, Q[0].options.length, 'all options render')
  assert.ok(opts.every((b) => b.getAttribute('aria-pressed') === 'false'), 'nothing preselected')
})

await test('A3', 'Failed retrieval shows a failure, is not an empty result, and ends loading', async () => {
  getState().readErrors.user_responses = DB_ERROR
  await renderSection1()

  assert.ok(has(/We couldn.t load your questionnaire/), 'a retrieval failure is reported')
  assert.ok(!has(new RegExp(`Question 1 of ${TOTAL}`)), 'the failure is NOT turned into question 1')
  assert.ok(!has(/Question \d+ of/), 'no question is shown at all')
  assert.ok(!has(new RegExp(Q[0].text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))), 'no invented question content')
  assert.ok(!has(/Loading your questionnaire/), 'loading state has ended after a failure')
  assert.ok(!!buttonByText(/^Try again$/), 'a retry action is offered')
  assert.ok(!has(/database exploded/), 'raw database text is never shown to the user')
  assert.ok(!has(/XX000/), 'raw error codes are never shown to the user')
})

await test('A4', 'Retry after a failed retrieval restores the questionnaire with the saved answers', async () => {
  getState().readErrors.user_responses = DB_ERROR
  await renderSection1()
  assert.ok(has(/We couldn.t load your questionnaire/), 'first attempt failed')

  // Second attempt succeeds and carries the user's stored answer.
  delete getState().readErrors.user_responses
  setStoredAnswers({ 0: Q[0].options[2] })

  await click(buttonByText(/^Try again$/))

  assert.ok(has(new RegExp(`Question 1 of ${TOTAL}`)), 'the questionnaire is back')
  assert.ok(!has(/We couldn.t load/), 'the failure state is cleared')
  assert.ok(!has(/Loading your questionnaire/), 'loading ended')

  const selected = optionButton(Q[0].options[2])
  assert.equal(selected.getAttribute('aria-pressed'), 'true', 'the saved answer survived the retry')
})

await test('A5', 'A missing profile is reported as NOT_FOUND, never as an empty questionnaire', async () => {
  // The profile lookup SUCCEEDS and returns zero rows.
  getState().rpc.my_profile = { data: [], error: null }

  const expected = classifyFailure({ code: 'PGRST116', message: 'The result contains 0 rows' }, 'load')
  assert.equal(expected.kind, FAILURE_KIND.NOT_FOUND, 'zero-row evidence is classified as NOT_FOUND')

  await renderSection1()

  assert.ok(
    body().includes(expected.message),
    'the rendered failure is the NOT_FOUND catalogue message'
  )
  assert.ok(
    !has(/We couldn.t load your questionnaire/),
    'an explicit zero-row result is NOT reported with the ambiguous UNKNOWN message'
  )
  assert.ok(!has(new RegExp(`Question 1 of ${TOTAL}`)), 'no questionnaire is started')
  assert.ok(!has(/Question \d+ of/), 'the component does not proceed as though a profile was retrieved')
  assert.ok(!has(/Loading your questionnaire/), 'loading state ended')
  assert.ok(!!buttonByText(/^Try again$/), 'a retry action is offered')

  // Recovery: the profile exists on the retry and the questionnaire resumes.
  setProfile()
  await click(buttonByText(/^Try again$/))
  assert.ok(has(new RegExp(`Question 1 of ${TOTAL}`)), 'retry restores the questionnaire')
  assert.ok(!has(/We couldn.t find your questionnaire/), 'the NOT_FOUND state is cleared')
})

// ======================================================================
// GROUP B — SAVING
// ======================================================================

await test('B1', 'A save is only shown as successful after the database confirms it', async () => {
  await renderSection1()
  assert.ok(has(new RegExp(`Question 1 of ${TOTAL}`)), 'starting on question 1')

  // Hold the write open: no success may appear while it is unresolved.
  let release
  getState().gates.user_responses = new Promise((r) => { release = r })

  await act(async () => {
    optionButton(Q[0].options[0]).dispatchEvent(
      new globalThis.window.Event('click', { bubbles: true, cancelable: true })
    )
  })
  await settle()

  assert.ok(has(/Saving your answer/), 'saving is indicated while in flight')
  assert.ok(has(new RegExp(`Question 1 of ${TOTAL}`)), 'does not advance before confirmation')

  release()
  getState().gates = {}
  await settle()

  assert.ok(has(new RegExp(`Question 2 of ${TOTAL}`)), 'advances only after the write resolves')
  assert.ok(!has(/Saving your answer/), 'saving state ends')

  const writes = callsTo('write')
  assert.equal(writes.length, 2, 'both writes ran (answers row, then users row)')
  assert.equal(writes[0].args.table, 'user_responses')
  assert.equal(writes[0].args.op, 'upsert')
  assert.equal(writes[1].args.table, 'users')
  assert.equal(writes[1].args.op, 'update')
  assert.equal(writes[1].args.payload.section1_progress, 1, 'progress pointer advanced by one')
})

await test('B2', 'A failed save reports failure, keeps the answer, and does not advance', async () => {
  await renderSection1()
  getState().writeErrors.user_responses = DB_ERROR

  await click(optionButton(Q[0].options[3]))

  assert.ok(has(/We couldn.t save that answer/), 'save failure is reported')
  assert.ok(!has(/We couldn.t load/), 'a save failure is not reported as a load failure')
  assert.ok(has(new RegExp(`Question 1 of ${TOTAL}`)), 'the question did not advance')
  assert.ok(!has(new RegExp(`Question 2 of ${TOTAL}`)), 'no false progress')
  assert.ok(!has(/database exploded|XX000/), 'raw database text is never shown')

  const chosen = optionButton(Q[0].options[3])
  assert.equal(chosen.getAttribute('aria-pressed'), 'true', 'the chosen answer is still selected')
  assert.equal(chosen.disabled, false, 'options are usable again')
  assert.ok(!has(/Saving your answer/), 'saving state ends after failure')
})

await test('B3', 'Retrying the same answer after a failed save succeeds without re-entering it', async () => {
  await renderSection1()
  getState().writeErrors.user_responses = DB_ERROR

  await click(optionButton(Q[0].options[1]))
  assert.ok(has(/We couldn.t save that answer/), 'first attempt failed')

  delete getState().writeErrors.user_responses
  await click(optionButton(Q[0].options[1]))

  assert.ok(has(new RegExp(`Question 2 of ${TOTAL}`)), 'the retry advanced the questionnaire')
  assert.ok(!has(/We couldn.t save/), 'the save error is cleared')

  const upserts = callsTo('write').filter((c) => c.args.op === 'upsert')
  assert.equal(upserts.length, 2, 'the save ran twice: once failed, once succeeded')
  assert.deepEqual(
    upserts[0].args.payload.responses_array,
    upserts[1].args.payload.responses_array,
    'the retry used exactly the answer the user already chose'
  )
  assert.equal(upserts[1].args.payload.responses_array[0], Q[0].options[1], 'the answer is the chosen one')
})

await test('B4', 'Repeated save failures leave the interface usable and never report success', async () => {
  await renderSection1()
  getState().writeErrors.user_responses = DB_ERROR

  for (let i = 0; i < 3; i++) {
    await click(optionButton(Q[0].options[2]))
    assert.ok(has(/We couldn.t save that answer/), `attempt ${i + 1} reports failure`)
    assert.ok(has(new RegExp(`Question 1 of ${TOTAL}`)), `attempt ${i + 1} stays on question 1`)
    assert.equal(
      optionButton(Q[0].options[2]).getAttribute('aria-pressed'),
      'true',
      `attempt ${i + 1} keeps the answer selected`
    )
    assert.ok(!has(/Question 2 of/), `attempt ${i + 1} never reports success`)
  }

  // Still recoverable after repeated failures.
  delete getState().writeErrors.user_responses
  await click(optionButton(Q[0].options[2]))
  assert.ok(has(new RegExp(`Question 2 of ${TOTAL}`)), 'recovers once the database accepts the write')
})

// ======================================================================
// GROUP C — STATE INTEGRITY
// ======================================================================

await test('C1', 'A retrieval failure never becomes an empty questionnaire', async () => {
  getState().readErrors.user_responses = DB_ERROR
  await renderSection1()

  assert.ok(!has(new RegExp(`Question 1 of ${TOTAL}`)), 'the empty question 1 state is not used')
  assert.ok(!has(new RegExp(`Question ${Q.length} of ${TOTAL}`)), 'no other question is used')
  assert.ok(has(/We couldn.t load your questionnaire/), 'the failure state is used instead')
  assert.ok(!!buttonByText(/^Try again$/), 'recovery is offered')
})

await test('C2', 'A save failure clears no stored answer', async () => {
  // Start from a user who already has two answers saved.
  setStoredAnswers({ 0: Q[0].options[0], 1: Q[1].options[2] })
  setProfile({ section1_progress: 2 })
  await renderSection1()

  assert.ok(has(new RegExp(`Question 3 of ${TOTAL}`)), 'resumed at the saved pointer')

  getState().writeErrors.user_responses = DB_ERROR
  await click(optionButton(Q[2].options[1]))

  assert.ok(has(/We couldn.t save that answer/), 'the save failure is reported')
  assert.equal(
    optionButton(Q[2].options[1]).getAttribute('aria-pressed'),
    'true',
    'the new answer is kept'
  )

  // Earlier answers are still in component state: walking back shows them.
  await click(buttonByText(/Previous Question/))
  assert.ok(has(new RegExp(`Question 2 of ${TOTAL}`)), 'walked back to question 2')
  assert.equal(
    optionButton(Q[1].options[2]).getAttribute('aria-pressed'),
    'true',
    'the previously saved answer is intact'
  )
})

await test('C3', 'The loading state ends after both success and failure', async () => {
  await renderSection1()
  assert.ok(!has(/Loading your questionnaire/), 'ends after success')
  await unmountCurrent()

  resetState()
  getState().readErrors.user_responses = DB_ERROR
  cleanupDom()
  await renderSection1()
  assert.ok(!has(/Loading your questionnaire/), 'ends after failure')
  assert.ok(has(/We couldn.t load your questionnaire/), 'and the failure is visible')
})

await test('C4', 'A save retry does not duplicate or skip progress', async () => {
  await renderSection1()
  getState().writeErrors.user_responses = DB_ERROR
  await click(optionButton(Q[0].options[0]))
  delete getState().writeErrors.user_responses
  await click(optionButton(Q[0].options[0]))

  assert.ok(has(new RegExp(`Question 2 of ${TOTAL}`)), 'advanced exactly one question')
  assert.ok(!has(new RegExp(`Question 3 of ${TOTAL}`)), 'did not skip ahead')

  const userUpdates = callsTo('write').filter((c) => c.args.table === 'users')
  const upserts = callsTo('write').filter((c) => c.args.op === 'upsert')
  assert.equal(upserts.length, 2, 'the answers write was attempted twice (once failed, once succeeded)')
  // The users row is only written after the answers write succeeds — so the
  // failed attempt correctly issued no progress write at all.
  assert.equal(userUpdates.length, 1, 'exactly one progress write, from the attempt that succeeded')
  assert.equal(userUpdates[0].args.payload.section1_progress, 1, 'progress advanced by exactly one question')
  assert.equal(userUpdates[0].args.payload.section1_complete, false, 'the questionnaire is not marked complete')
})

await test('B5', 'A successful answer upsert followed by a failed progress update can be retried safely', async () => {
  await renderSection1()

  const chosenAnswer = Q[0].options[2]

  // ---- Initial simulated database state -------------------------------
  assert.equal(getState().tables.users.length, 1, 'exactly one user row exists')
  assert.equal(getState().tables.users[0].id, 'u-1', 'the user row is the signed-in user')
  assert.equal(getState().tables.users[0].section1_progress, 0, 'progress starts at zero')
  assert.equal(getState().tables.user_responses.length, 0, 'no answers row exists yet')

  // The answer upsert succeeds; only the users progress update fails.
  getState().writeErrors.users = DB_ERROR

  await click(optionButton(chosenAnswer))

  // ---- First attempt: the answer persisted, the pointer did not --------
  const firstWrites = callsTo('write')
  assert.equal(firstWrites.length, 2, 'both database writes were attempted')
  assert.equal(firstWrites[0].args.table, 'user_responses')
  assert.equal(firstWrites[0].args.op, 'upsert')
  assert.equal(firstWrites[1].args.table, 'users')
  assert.equal(firstWrites[1].args.op, 'update')

  // Read the simulated database itself: the caller's payloads are not the
  // evidence here, the persisted rows are.
  assert.equal(
    getState().tables.user_responses.length,
    1,
    'the answer upsert succeeded: exactly one row was persisted'
  )
  const firstStored = getState().tables.user_responses[0]
  assert.equal(firstStored.user_id, 'u-1', 'the persisted answers row belongs to the signed-in user')
  assert.equal(firstStored.responses_array[0], chosenAnswer, 'the selected answer was persisted')
  assert.equal(
    getState().tables.users[0].section1_progress,
    0,
    'the failed progress update left the stored pointer at zero'
  )

  assert.ok(has(/We couldn.t save that answer/), 'second write failure is reported')
  assert.ok(has(new RegExp(`Question 1 of ${TOTAL}`)), 'question does not advance')
  assert.equal(
    optionButton(chosenAnswer).getAttribute('aria-pressed'),
    'true',
    'chosen answer remains selected'
  )

  // Retry after the progress update becomes available.
  delete getState().writeErrors.users

  await click(optionButton(chosenAnswer))

  assert.ok(has(new RegExp(`Question 2 of ${TOTAL}`)), 'retry advances exactly one question')
  assert.ok(!has(/We couldn.t save/), 'save failure clears after successful retry')

  const allWrites = callsTo('write')
  const upserts = allWrites.filter((c) =>
    c.args.table === 'user_responses' && c.args.op === 'upsert'
  )
  const userUpdates = allWrites.filter((c) =>
    c.args.table === 'users' && c.args.op === 'update'
  )

  assert.equal(upserts.length, 2, 'answer upsert was retried')
  assert.deepEqual(
    upserts[0].args.payload.responses_array,
    upserts[1].args.payload.responses_array,
    'retry submits the same answer vector'
  )
  assert.equal(
    upserts[1].args.payload.responses_array[0],
    chosenAnswer,
    'the selected answer is preserved'
  )

  assert.equal(userUpdates.length, 2, 'progress update was attempted twice')
  assert.equal(
    userUpdates[1].args.payload.section1_progress,
    1,
    'successful retry advances progress by one'
  )
  assert.equal(
    userUpdates[1].args.payload.section1_complete,
    false,
    'ordinary question retry does not mark questionnaire complete'
  )

  // ---- After the retry: one row, the same answer, agreeing pointer ----
  assert.equal(
    getState().tables.user_responses.length,
    1,
    'the retry merged into the existing row instead of creating a duplicate'
  )
  const finalStored = getState().tables.user_responses[0]
  assert.equal(finalStored.user_id, 'u-1', 'the row still belongs to the signed-in user')
  assert.equal(finalStored.responses_array[0], chosenAnswer, 'the retry kept the selected answer')
  assert.equal(
    getState().tables.users[0].section1_progress,
    1,
    'the successful retry persisted progress 1'
  )

  const answeredCount = finalStored.responses_array.filter(
    (value) => value !== null && value !== undefined
  ).length
  assert.equal(
    answeredCount,
    getState().tables.users[0].section1_progress,
    'the stored answer count and the stored progress pointer agree'
  )
})
await test('C5', 'An older retrieval response cannot overwrite a newer one', async () => {
  // First load fails, so the retry control exists.
  getState().readErrors.user_responses = DB_ERROR
  await renderSection1()
  assert.ok(has(/We couldn.t load your questionnaire/), 'first attempt failed')

  // Two overlapping retries, each parked on its own auth response.
  delete getState().readErrors.user_responses
  const pending = []
  getState().auth = {
    getUser: () => {
      let release
      const promise = new Promise((resolve) => { release = resolve })
      pending.push({ promise, release })
      return promise
    },
  }

  const retry = buttonByText(/^Try again$/)
  await act(async () => {
    retry.dispatchEvent(new globalThis.window.Event('click', { bubbles: true, cancelable: true }))
    retry.dispatchEvent(new globalThis.window.Event('click', { bubbles: true, cancelable: true }))
  })
  await settle()
  assert.equal(pending.length, 2, 'two overlapping attempts started')

  // Resolve the NEWER attempt first; it owns the screen.
  await act(async () => {
    pending[1].release({ data: { user: { id: 'u-1' } }, error: null })
  })
  await settle()
  assert.ok(has(new RegExp(`Question 1 of ${TOTAL}`)), 'the newer attempt rendered the questionnaire')
  const rpcCallsAfterNewer = callsTo('rpc').length

  // The OLDER attempt resolves afterwards and must change nothing.
  await act(async () => {
    pending[0].release({ data: { user: { id: 'u-1' } }, error: null })
  })
  await settle()

  assert.ok(has(new RegExp(`Question 1 of ${TOTAL}`)), 'the newer state is still on screen')
  assert.ok(!has(/We couldn.t load/), 'the stale attempt did not restore its failure')
  assert.ok(!has(/Loading your questionnaire/), 'the stale attempt did not re-enter loading')
  assert.equal(
    callsTo('rpc').length,
    rpcCallsAfterNewer,
    'the superseded attempt stopped before issuing further reads'
  )
})

// ======================================================================
// GROUP D — LOGGING SAFETY (no raw database detail reaches the console)
// ======================================================================

await test('B-LOG-1', 'A retrieval failure never logs raw database details', async () => {
  await withConsoleCapture(async (calls) => {
    // (1) A read that RETURNS an error: handled by the explicit error branch.
    getState().readErrors.user_responses = SENSITIVE_ERROR
    await renderSection1()

    assert.ok(has(/We couldn.t load your questionnaire/), 'the safe catalogue message is shown')
    assert.ok(!has(/SENSITIVE-|db-internal/), 'the rendered copy carries no raw detail')
    assert.ok(!has(new RegExp(`Question 1 of ${TOTAL}`)), 'no empty questionnaire is invented')
    assert.ok(!!buttonByText(/^Try again$/), 'recovery is still offered after the failure')

    const leakedReturned = calls.filter((c) => SENSITIVE_MARKERS.some((m) => c.text.includes(m)))
    assert.deepEqual(leakedReturned, [], 'a returned read error logs no raw database detail')

    // (2) A read that THROWS: handled by the load catch branch.
    resetState()
    getState().auth = { getUser: () => Promise.reject(SENSITIVE_ERROR) }
    await renderSection1()

    assert.ok(has(/We couldn.t load your questionnaire/), 'a thrown failure shows the safe message')
    assert.ok(!has(/SENSITIVE-|db-internal/), 'a thrown failure leaks nothing into the copy')
    assert.ok(!!buttonByText(/^Try again$/), 'recovery is offered after a thrown failure')

    const leakedThrown = calls.filter((c) => SENSITIVE_MARKERS.some((m) => c.text.includes(m)))
    assert.deepEqual(leakedThrown, [], 'a thrown read error logs no raw database detail')

    // Positive control: proves the capture is live, so the empty results above
    // are meaningful rather than the spy never being installed.
    console.error('SENSITIVE-CONTROL-MARKER')
    assert.equal(
      calls.some((c) => c.text.includes('SENSITIVE-CONTROL-MARKER')),
      true,
      'the console capture is live'
    )
  })
})

await test('B-LOG-2', 'A save failure never logs raw database details', async () => {
  await withConsoleCapture(async (calls) => {
    getState().writeErrors.user_responses = SENSITIVE_ERROR
    await renderSection1()

    const chosen = Q[0].options[1]
    await click(optionButton(chosen))

    assert.ok(has(/We couldn.t save that answer/), 'the safe save message is shown')
    assert.ok(!has(/SENSITIVE-|db-internal/), 'the rendered copy carries no raw detail')
    assert.ok(has(new RegExp(`Question 1 of ${TOTAL}`)), 'the question does not advance')
    assert.equal(
      optionButton(chosen).getAttribute('aria-pressed'),
      'true',
      'the chosen answer is preserved'
    )

    const leaked = calls.filter((c) => SENSITIVE_MARKERS.some((m) => c.text.includes(m)))
    assert.deepEqual(leaked, [], 'no console call carries raw database detail')

    // Behaviour intact: the same answer can still be retried to success.
    delete getState().writeErrors.user_responses
    await click(optionButton(chosen))
    assert.ok(has(new RegExp(`Question 2 of ${TOTAL}`)), 'retry still succeeds')
    assert.ok(!has(/We couldn.t save/), 'the save error clears on success')

    console.error('SENSITIVE-CONTROL-MARKER')
    assert.equal(
      calls.some((c) => c.text.includes('SENSITIVE-CONTROL-MARKER')),
      true,
      'the console capture is live'
    )
  })
})

// ======================================================================
// Summary
// ======================================================================

await unmountCurrent()
const passed = results.filter((r) => r.ok).length
const failed = results.length - passed
console.log('==================================')
console.log(`Passed: ${passed}   Failed: ${failed}   Total: ${results.length}`)
if (failed > 0) {
  for (const r of results.filter((x) => !x.ok)) console.log(`  ${r.id}: ${r.error}`)
  process.exit(1)
}
