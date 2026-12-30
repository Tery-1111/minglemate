// WP1 B3 — previous-week lookup regression test.
//
//   node scripts/verify-previous-week-id.mjs
//
// The weekly generator reads last week's rows to avoid repeating a partner.
// It used to rebuild a date from the current week NUMBER (January 1 plus whole
// weeks), which points at the wrong week across a year boundary: for the run on
// 2026-01-06 the week id was 2026-W2, but the previous run had published
// 2025-W53, and the helper answered 2026-W1 — a week that does not exist, so
// last week's partner was silently forgotten.
//
// This script does NOT re-implement the calculation. It extracts the pure date
// helpers from the production generator and tests those functions directly, so
// it fails if the shipped code regresses or stops matching the expected shape.
// No credentials, no network, no database.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const generatorPath = path.join(here, '..', 'supabase', 'functions', 'match-generator', 'index.ts')
const source = readFileSync(generatorPath, 'utf8')

// ---- extract the real helpers from the generator -----------------------
function extractFunction(text, name) {
  const start = text.indexOf(`function ${name}(`)
  if (start === -1) throw new Error(`production helper ${name}() not found in the generator`)
  const open = text.indexOf('{', start)
  if (open === -1) throw new Error(`production helper ${name}() has no body`)
  let depth = 0
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1
    else if (text[i] === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  throw new Error(`production helper ${name}() has unbalanced braces`)
}

// TypeScript annotations are the only thing plain JS cannot parse here, and
// these helpers use just three of them. If that ever changes the extraction
// fails loudly instead of silently testing something else.
function toPlainJs(text, name) {
  const plain = text
    .replace(/: string/g, '')
    .replace(/: Date/g, '')
    .replace(/: number/g, '')
  if (/:\s*(string|Date|number|boolean)\b/.test(plain)) {
    throw new Error(`cannot de-annotate production helper ${name}(): unexpected type syntax`)
  }
  return plain
}

const parts = ['getWeekId', 'shiftCalendarDays', 'getPreviousWeekId']
  .map((name) => toPlainJs(extractFunction(source, name), name))

const production = new Function(`${parts.join('\n')}\nreturn { getWeekId, shiftCalendarDays, getPreviousWeekId }`)()
const { getWeekId, shiftCalendarDays, getPreviousWeekId } = production

function utcDate(iso) {
  const [year, month, day] = iso.split('-').map(Number)
  // Constructed in the local calendar on purpose: the generator's getWeekId()
  // reads local calendar fields, and this test must exercise that convention.
  return new Date(year, month - 1, day)
}

// ---- cases -------------------------------------------------------------
// oldWrong: what the removed January-1 arithmetic answered. It is recorded only
// so the boundary checks can prove they still tell the two implementations
// apart; the defective algorithm is not reimplemented here.
const cases = [
  { gen: '2025-01-07', week: '2025-W2', prev: '2024-W53', oldWrong: '2025-W1', why: '2025-W2 year boundary (Tue run)' },
  { gen: '2025-01-08', week: '2025-W2', prev: '2025-W1', why: '2025-W2, later day of the same week (guards against over-correction)' },
  { gen: '2026-01-06', week: '2026-W2', prev: '2025-W53', oldWrong: '2026-W1', why: '2026-W2 year boundary (Tue run)' },
  { gen: '2026-01-07', week: '2026-W2', prev: '2025-W53', oldWrong: '2026-W1', why: '2026-W2 year boundary (Wed run)' },
  { gen: '2027-01-05', week: '2027-W2', prev: '2026-W53', oldWrong: '2027-W1', why: '2027-W2 year boundary (Tue run)' },
  { gen: '2027-01-06', week: '2027-W2', prev: '2026-W53', oldWrong: '2027-W1', why: '2027-W2 year boundary (Wed run)' },
  { gen: '2026-03-03', week: '2026-W10', prev: '2026-W9', why: 'ordinary consecutive weeks' },
  { gen: '2026-03-10', week: '2026-W11', prev: '2026-W10', why: 'ordinary consecutive weeks' },
  { gen: '2026-12-20', week: '2026-W52', prev: '2026-W51', why: 'December, week-flip day (Sunday)' },
  { gen: '2026-12-27', week: '2026-W53', prev: '2026-W52', why: 'December, week-flip day (Sunday)' },
  { gen: '2026-12-29', week: '2026-W53', prev: '2026-W52', why: 'December, Tuesday run before the year changes' },
  { gen: '2027-01-12', week: '2027-W3', prev: '2027-W2', why: 'January, after the boundary settles' },
  { gen: '2024-12-31', week: '2024-W53', prev: '2024-W52', why: 'leap-year December' },
]

let checks = 0
let failed = 0

function check(label, fn) {
  checks += 1
  try {
    fn()
    console.log(`  ok   ${label}`)
  } catch (err) {
    failed += 1
    console.log(`  FAIL ${label}\n       ${err.message}`)
  }
}

console.log('\nB3 previous-week regression — production helpers extracted from the generator\n')
console.log('  generation date   current week   expected previous   reason')

for (const testCase of cases) {
  const generationDate = utcDate(testCase.gen)
  const answeredWeek = getWeekId(generationDate)
  const answeredPrev = getPreviousWeekId(generationDate)
  console.log(`  ${testCase.gen}         ${answeredWeek.padEnd(12)}  ${answeredPrev.padEnd(17)}  ${testCase.why}`)

  check(`${testCase.gen} — week id is ${testCase.week}`, () => {
    assert.equal(answeredWeek, testCase.week)
  })
  check(`${testCase.gen} — previous week is ${testCase.prev}`, () => {
    assert.equal(answeredPrev, testCase.prev)
  })
  if (testCase.oldWrong) {
    check(`${testCase.gen} — differs from the removed helper (${testCase.oldWrong})`, () => {
      assert.notEqual(answeredPrev, testCase.oldWrong)
    })
  }
}

// ---- the acceptance condition, over every day of four years -------------
check('previous week always equals getWeekId(generationDate - 7 calendar days), 2024-2028', () => {
  let mismatches = 0
  const first = 0
  for (let day = first; day < 366 * 5; day += 1) {
    const date = new Date(2024, 0, 1 + day)
    if (date.getFullYear() > 2028) break
    const expected = getWeekId(shiftCalendarDays(date, -7))
    if (getPreviousWeekId(date) !== expected) mismatches += 1
  }
  assert.equal(mismatches, 0, `${mismatches} day(s) disagree with generationDate - 7 days`)
})

// ---- calendar-day arithmetic, not 7x24h -------------------------------
check('shifting by -7 keeps the weekday (no 24h-multiplication drift)', () => {
  for (let day = 0; day < 366 * 5; day += 1) {
    const date = new Date(2024, 0, 1 + day)
    if (date.getFullYear() > 2028) break
    assert.equal(shiftCalendarDays(date, -7).getDay(), date.getDay(), date.toDateString())
  }
})

check('shifting by -7 moves the calendar date back one week', () => {
  const date = utcDate('2026-01-06')
  const shifted = shiftCalendarDays(date, -7)
  assert.equal(shifted.getFullYear(), 2025)
  assert.equal(shifted.getMonth(), 11)
  assert.equal(shifted.getDate(), 30)
})

console.log(`\n${checks - failed}/${checks} previous-week checks passed`)
if (failed > 0) process.exit(1)
