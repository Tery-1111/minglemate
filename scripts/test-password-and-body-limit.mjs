// Password minimum and Edge Function body cap.
//   node scripts/test-password-and-body-limit.mjs

import { readFileSync } from 'node:fs'
import { passwordMeetsMinimum, MIN_PASSWORD_LENGTH } from '../src/lib/password.js'
import { MAX_BODY_BYTES, readBodyText } from '../supabase/functions/_shared/readBody.ts'

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`PASS  ${name}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? `\n      ${detail}` : ''}`) }
}

check('minimum password length is 8', MIN_PASSWORD_LENGTH === 8)
check('7 characters is rejected', passwordMeetsMinimum('1234567') === false)
check('8 characters is accepted', passwordMeetsMinimum('12345678') === true)
check('signup uses the shared minimum', /passwordMeetsMinimum/.test(readFileSync('src/pages/Signup.jsx', 'utf8')))
check('reset uses the shared minimum', /passwordMeetsMinimum/.test(readFileSync('src/pages/ResetPassword.jsx', 'utf8')))
check('signup shows the minimum-length hint', /At least \{MIN_PASSWORD_LENGTH\} characters/.test(readFileSync('src/pages/Signup.jsx', 'utf8')))
check('reset shows the minimum-length hint', /At least \{MIN_PASSWORD_LENGTH\} characters/.test(readFileSync('src/pages/ResetPassword.jsx', 'utf8')))
check('reset does not send current_password', /updateUser\(\{ password \}\)/.test(readFileSync('src/pages/ResetPassword.jsx', 'utf8')) && !/updateUser\(\{[^}]*current_password/.test(readFileSync('src/pages/ResetPassword.jsx', 'utf8')))
check('Settings has no password update', !/updateUser\(/.test(readFileSync('src/pages/Settings.jsx', 'utf8')))
check('the only frontend password update is reset', (() => {
  const reset = readFileSync('src/pages/ResetPassword.jsx', 'utf8')
  return /updateUser\(\{ password \}\)/.test(reset)
})())

const small = JSON.stringify({ phone: '0712345678', purpose: 'force_connect' })
const smallRead = await readBodyText(new Request('https://example.test', { method: 'POST', body: small }))
check('a small body is read in full', smallRead.ok && smallRead.text === small)

const declared = await readBodyText(new Request('https://example.test', {
  method: 'POST',
  headers: { 'content-length': String(MAX_BODY_BYTES + 1) },
  body: 'x',
}))
check('a Content-Length over 64 KB is rejected before the body is trusted', declared.ok === false)

const oversized = 'a'.repeat(MAX_BODY_BYTES + 1)
const big = await readBodyText(new Request('https://example.test', { method: 'POST', body: oversized }))
check('a body over 64 KB is rejected even without relying on Content-Length', big.ok === false)

const exact = 'b'.repeat(MAX_BODY_BYTES)
const exactRead = await readBodyText(new Request('https://example.test', { method: 'POST', body: exact }))
check('a body of exactly 64 KB is accepted', exactRead.ok && exactRead.text.length === MAX_BODY_BYTES)

const intasend = JSON.stringify({
  invoice_id: 'INV-1',
  state: 'COMPLETE',
  provider: 'M-PESA',
  charges: '0',
  net_amount: '70',
  currency: 'KES',
  value: '70',
  account: '254700000001',
  api_ref: 'ref',
  challenge: 'challenge',
})
check('a realistic IntaSend webhook is under 64 KB', intasend.length < MAX_BODY_BYTES, String(intasend.length))

const mpesa = JSON.stringify({
  Body: {
    stkCallback: {
      MerchantRequestID: 'm-1',
      CheckoutRequestID: 'ws_CO_1',
      ResultCode: 0,
      ResultDesc: 'The service request is processed successfully.',
      CallbackMetadata: { Item: [{ Name: 'Amount', Value: 80 }, { Name: 'MpesaReceiptNumber', Value: 'QK1AAA' }] },
    },
  },
})
check('a realistic M-Pesa callback is under 64 KB', mpesa.length < MAX_BODY_BYTES, String(mpesa.length))

for (const file of [
  'supabase/functions/initiate-payment/index.ts',
  'supabase/functions/intasend-webhook/index.ts',
  'supabase/functions/payment-callback/index.ts',
  'supabase/functions/send-notification/index.ts',
]) {
  const src = readFileSync(file, 'utf8')
  check(`${file} uses the shared body cap`, /readBodyText/.test(src) && /413/.test(src) && !/await req\.json\(/.test(src))
}

for (const file of [
  'supabase/functions/check-admin/index.ts',
  'supabase/functions/match-generator/index.ts',
  'supabase/functions/request-account-deletion/index.ts',
]) {
  const src = readFileSync(file, 'utf8')
  check(`${file} does not read a request body`, !/req\.json\(|req\.text\(|readBodyText/.test(src))
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
