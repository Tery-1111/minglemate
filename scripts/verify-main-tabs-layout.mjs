// Main tabs layout — regression guard for the shared four-screen wrapper.
//
//   node scripts/verify-main-tabs-layout.mjs
//
// What this proves: /discover, /matches, /messages and /profile are nested
// inside one <Route element={<AuthGuard><MainTabsLayout /></AuthGuard>}> block,
// in left-to-right order, each behind its own Suspense and with no second
// AuthGuard; that the swipe order and thresholds are the intended ones; and
// that the wrapper's stylesheet keeps clear of layer-creating properties while
// clipping sideways overflow and honouring reduced motion.
//
// What it does NOT prove: that a swipe feels right on a real touch screen, or
// that the slide animation looks correct in a browser. Those need a device.

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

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
const read = (relativePath) => readFileSync(new URL(relativePath, repoRoot), 'utf8')

const APP = 'src/App.jsx'
const LAYOUT_JSX = 'src/components/MainTabsLayout.jsx'
const LAYOUT_CSS = 'src/components/MainTabsLayout.css'
const TABS = ['/discover', '/matches', '/messages', '/profile']
const WRAPPER_OPEN = '<Route element={<AuthGuard><MainTabsLayout /></AuthGuard>}>'

for (const file of [APP, LAYOUT_JSX, LAYOUT_CSS]) {
  assert.equal(existsSync(new URL(file, repoRoot)), true, `${file} is missing`)
}

const appText = read(APP)
const layoutJsx = read(LAYOUT_JSX)
const layoutCss = read(LAYOUT_CSS)

// The wrapper block, from its opening tag to the next closing </Route>.
function tabsBlock() {
  const start = appText.indexOf(WRAPPER_OPEN)
  assert.notEqual(start, -1, `App.jsx has no ${WRAPPER_OPEN} block`)
  const end = appText.indexOf('</Route>', start)
  assert.notEqual(end, -1, 'the MainTabsLayout block is never closed')
  return appText.slice(start, end + '</Route>'.length)
}

// ---------------------------------------------------------------------------
// 1–4: the routing in App.jsx
// ---------------------------------------------------------------------------
check('App.jsx has one AuthGuard-wrapped MainTabsLayout route block', () => {
  assert.ok(appText.includes(WRAPPER_OPEN), `App.jsx is missing ${WRAPPER_OPEN}`)
  assert.equal(appText.split(WRAPPER_OPEN).length - 1, 1, 'the wrapper block appears more than once')
  tabsBlock()
})

check('the four paths sit inside the block in left-to-right order', () => {
  const block = tabsBlock()
  const positions = TABS.map((path) => {
    const at = block.indexOf(`path='${path}'`)
    assert.notEqual(at, -1, `${path} is not inside the MainTabsLayout block`)
    return at
  })
  for (let i = 1; i < positions.length; i += 1) {
    assert.ok(positions[i] > positions[i - 1], `${TABS[i]} must come after ${TABS[i - 1]}`)
  }
})

check('each tab route is behind Suspense and carries no second AuthGuard', () => {
  const block = tabsBlock()
  for (const path of TABS) {
    const line = block.split('\n').find((l) => l.includes(`path='${path}'`))
    assert.ok(line, `${path} has no route line inside the block`)
    assert.ok(line.includes('<Suspense fallback={<RouteFallback />}>'), `${path} is not wrapped in Suspense`)
    assert.equal(line.includes('AuthGuard'), false, `${path} still carries its own AuthGuard`)
  }
})

check('no tab path is routed anywhere else in App.jsx', () => {
  const block = tabsBlock()
  const blockStart = appText.indexOf(block)
  const blockEnd = blockStart + block.length
  for (const path of TABS) {
    const needle = `path='${path}'`
    const count = appText.split(needle).length - 1
    assert.equal(count, 1, `${needle} appears ${count} times in App.jsx, expected exactly once`)
    const at = appText.indexOf(needle)
    assert.ok(at >= blockStart && at < blockEnd, `${needle} sits outside the MainTabsLayout block`)
  }
})

// ---------------------------------------------------------------------------
// 5–6: the layout component's swipe rules
// ---------------------------------------------------------------------------
check('the swipe order is the four tabs, left to right', () => {
  assert.ok(
    layoutJsx.includes("const ORDER = ['/discover', '/matches', '/messages', '/profile']"),
    'MainTabsLayout.jsx does not declare the expected ORDER'
  )
})

check('the swipe thresholds are 60px of travel and a 24px edge guard', () => {
  assert.ok(layoutJsx.includes('const MIN_DX = 60'), 'MainTabsLayout.jsx does not set MIN_DX = 60')
  assert.ok(layoutJsx.includes('const EDGE = 24'), 'MainTabsLayout.jsx does not set EDGE = 24')
})

// ---------------------------------------------------------------------------
// 7–9: the wrapper stylesheet
// ---------------------------------------------------------------------------
check('the stylesheet adds no layer-creating properties', () => {
  for (const word of ['opacity', 'transform']) {
    assert.equal(
      layoutCss.toLowerCase().includes(word),
      false,
      `MainTabsLayout.css mentions "${word}"; the fixed bottom bar would move or fade with the screen`
    )
  }
})

check('the shell clips sideways overflow and leaves vertical panning to the browser', () => {
  assert.ok(layoutCss.includes('overflow-x: clip'), 'MainTabsLayout.css is missing overflow-x: clip')
  assert.ok(layoutCss.includes('touch-action: pan-y pinch-zoom'), 'MainTabsLayout.css is missing touch-action: pan-y pinch-zoom')
})

check('the slide is switched off for reduced motion', () => {
  assert.ok(layoutCss.includes('prefers-reduced-motion: reduce'), 'MainTabsLayout.css has no reduced-motion query')
})

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
console.log('\n=========== MAIN TABS LAYOUT ===========')
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `\n        ${r.detail}` : ''}`)
}
const failed = results.filter((r) => !r.pass).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
process.exit(failed ? 1 : 0)
