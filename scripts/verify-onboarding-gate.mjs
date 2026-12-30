// Onboarding order gate — regression guard for the six-step gate.
//
//   node scripts/verify-onboarding-gate.mjs
//
// What this proves: src/lib/onboarding.js holds the six steps in the
// required order, maps each step to its route, and that onboardingRedirect
// sends a user to /setup whenever they ask for anything ahead of, or
// unrelated to, the step the database says is pending.
//
// What it does NOT prove: that the database functions onboarding_status and
// finalize_onboarding are applied, or that the routes render correctly in a
// browser. Those need a live database and a browser.

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

const results = []
function check(name, fn) {
  try {
    fn()
    results.push({ name, pass: true, detail: '' })
  } catch (err) {
    results.push({ name, pass: false, detail: err.message })
  }
}

const repoRoot = new URL('../', import.meta.url)
const path = (relativePath) => new URL(relativePath, repoRoot)
const read = (relativePath) => readFileSync(path(relativePath), 'utf8')

const EXPECTED_STEPS = ['verify_email', 'basics', 'interests', 'section1', 'contact', 'photos']

// ---------------------------------------------------------------------------
// 1–3: the module itself
// ---------------------------------------------------------------------------
const moduleUrl = path('src/lib/onboarding.js')

check('src/lib/onboarding.js exists', () => {
  assert.equal(existsSync(moduleUrl), true, 'src/lib/onboarding.js is missing')
})

const onboarding = existsSync(moduleUrl)
  ? await import(pathToFileURL(fileURLToPath(moduleUrl)).href)
  : null

check('STEP_ORDER lists the six steps in the required order', () => {
  assert.ok(onboarding, 'module could not be imported')
  assert.deepEqual(onboarding.STEP_ORDER, EXPECTED_STEPS)
})

check("STEP_ROUTE maps contact to '/profile-contact' and photos to '/photo-upload'", () => {
  assert.ok(onboarding, 'module could not be imported')
  assert.equal(onboarding.STEP_ROUTE.contact, '/profile-contact')
  assert.equal(onboarding.STEP_ROUTE.photos, '/photo-upload')
})

const redirect = (status, pathname) => onboarding.onboardingRedirect(status, pathname)
const redirectCases = [
  [{ complete: true, next_step: null }, '/home', null],
  [{ complete: true, next_step: null }, '/setup', '/home'],
  [{ complete: false, next_step: 'basics' }, '/home', '/setup'],
  [{ complete: false, next_step: 'basics' }, '/profile-setup', null],
  [{ complete: false, next_step: 'basics' }, '/interests', '/setup'],
  [{ complete: false, next_step: 'interests' }, '/profile-setup', null],
  [{ complete: false, next_step: 'interests' }, '/section1', '/setup'],
  [{ complete: false, next_step: 'section1' }, '/section2', '/setup'],
  [{ complete: false, next_step: 'section1' }, '/discover', '/setup'],
  [{ complete: false, next_step: 'photos' }, '/photo-upload', null],
  [{ complete: false, next_step: 'photos' }, '/section2', '/setup'],
  [{ complete: false, next_step: 'contact' }, '/settings', null],
  [{ complete: false, next_step: 'basics' }, '/home/', '/setup'],
]

// One check per case, so a failure names the exact decision that broke.
for (const [status, pathname, expected] of redirectCases) {
  const label = `onboardingRedirect(${status.complete ? 'complete' : `next_step ${status.next_step}`}, '${pathname}') is ${expected === null ? 'null' : `'${expected}'`}`
  check(label, () => {
    assert.ok(onboarding, 'module could not be imported')
    assert.equal(redirect(status, pathname), expected)
  })
}

// ---------------------------------------------------------------------------
// 4–7: the wiring in the app
// ---------------------------------------------------------------------------
check('AuthGuard imports and uses the gate', () => {
  const source = read('src/components/AuthGuard.jsx')
  for (const needle of ['fetchOnboardingStatus', 'finalizeOnboarding', 'onboardingRedirect', "status: 'redirect'"]) {
    assert.ok(source.includes(needle), `AuthGuard.jsx does not contain ${needle}`)
  }
})

check("App.jsx routes '/profile-contact' and '/setup' behind AuthGuard", () => {
  const lines = read('src/App.jsx').split('\n')
  for (const route of ['/profile-contact', '/setup']) {
    const line = lines.find(l => l.includes(`path='${route}'`))
    assert.ok(line, `App.jsx has no route for ${route}`)
    assert.ok(line.includes('<AuthGuard>') && line.includes('</AuthGuard>'),
      `route ${route} is not wrapped in AuthGuard`)
  }
})

check('PhotoUpload finishes onboarding at /home', () => {
  const source = read('src/pages/PhotoUpload.jsx')
  assert.ok(source.includes("navigate('/home')"), "PhotoUpload.jsx has no navigate('/home')")
  assert.equal(source.includes("navigate('/interests')"), false,
    "PhotoUpload.jsx still navigates to '/interests'")
})

check('Interests enforces the 3-interest minimum when editing too', () => {
  const source = read('src/pages/Interests.jsx')
  assert.equal(source.includes('!isEdit && selected.length < 3'), false,
    'Interests.jsx still exempts edit mode from the 3-interest minimum')
})

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
console.log('\n=========== ONBOARDING GATE ===========')
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `\n        ${r.detail}` : ''}`)
}
const failed = results.filter(r => !r.pass).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
process.exit(failed ? 1 : 0)
