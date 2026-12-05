// Owner ruling 2026-12-05: exactly three prices exist. KSh 50 Tier 2,
// KSh 70 Tier 1, KSh 80 Force Connect. Force Connect and Qrashe are one thing;
// the 80 includes the crush's contact. connect_qrashe no longer exists in the
// app or in the server price list, and a Qrashe recipient has nothing to buy.
import { readFileSync } from 'node:fs'

let passed = 0
let failed = 0

function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`  ok   ${name}`) }
  else { failed += 1; console.log(`  FAIL ${name} ${detail}`) }
}

const read = p => readFileSync(p, 'utf8').replace(/\r\n/g, '\n')

const init = read('supabase/functions/initiate-payment/index.ts')
const pay = read('src/pages/Payment.jsx')
const md = read('src/pages/MatchDetail.jsx')
const fc = read('src/pages/ForceConnect.jsx')
const chat = read('src/pages/Chat.jsx')

const block = init.match(/const PRICES: Record<string, number> = \{([\s\S]*?)\n\}/)
const prices = {}
if (block) {
  for (const line of block[1].split('\n')) {
    const m = line.match(/^\s*([a-z0-9_]+):\s*(\d+)\s*,?\s*$/)
    if (m) prices[m[1]] = Number(m[2])
  }
}
check('server price list is exactly 80 / 70 / 50',
  JSON.stringify(Object.keys(prices).sort()) === JSON.stringify(['connect_tier1', 'connect_tier2', 'force_connect']) && prices.force_connect === 80 && prices.connect_tier1 === 70 && prices.connect_tier2 === 50,
  JSON.stringify(prices))
check('initiate-payment has no connect_qrashe', !init.includes('connect_qrashe'))
check('Payment.jsx has no connect_qrashe', !pay.includes('connect_qrashe'))
check('MatchDetail.jsx has no connect_qrashe', !md.includes('connect_qrashe'))
check('Payment.jsx says Force Connect reveals contact details', /force_connect:[^\n]*contact details are revealed to you/.test(pay))
check('ForceConnect.jsx receipt lists the contact details', fc.includes('contact details, as they chose to share them'))
check('MatchDetail connectPurpose returns null for a Qrashe', /return null\n  }\n\n  function goConnect/.test(md))
check('Connect button is hidden when there is no purpose to buy', md.includes('{!unlock && connectTarget && ('))
check('Unmatch is hidden for a Qrashe', md.includes("{!unlock && tier !== 'qrashe' && convStatusKnown"))
check('Chat hides the Connect button for a Qrashe', chat.includes("{!unlockInfo && !isQrashe && conversationStatus === 'active'") && chat.includes("select('status, locked_at, match_tier')"))

console.log(`${passed}/${passed + failed} checks passed`)
process.exit(failed === 0 ? 0 : 1)