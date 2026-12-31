// Outbound Edge Function fetches carry a timeout.
//   node scripts/test-edge-timeouts.mjs

import { readFileSync } from 'node:fs'

const files = {
  notify: readFileSync('supabase/functions/send-notification/index.ts', 'utf8'),
  pay: readFileSync('supabase/functions/initiate-payment/index.ts', 'utf8'),
  hook: readFileSync('supabase/functions/intasend-webhook/index.ts', 'utf8'),
  callback: readFileSync('supabase/functions/payment-callback/index.ts', 'utf8'),
}

let failed = 0
function check(name, ok) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
  if (!ok) failed += 1
}

check('send-notification times out after 10s', /AbortSignal\.timeout\(10000\)/.test(files.notify))
check('Daraja token requests time out after 10s', (files.pay.match(/AbortSignal\.timeout\(10000\)/g) || []).length === 1 && /AbortSignal\.timeout\(10000\)/.test(files.callback))
check('STK push times out after 15s', /AbortSignal\.timeout\(15000\)/.test(files.pay))
check('IntaSend status lookup times out after 10s', /AbortSignal\.timeout\(10000\)/.test(files.hook))
check('transaction status query times out after 10s', (files.callback.match(/AbortSignal\.timeout\(10000\)/g) || []).length === 2)
check('Sentry reporting is optional', /SENTRY_DSN/.test(readFileSync('supabase/functions/_shared/sentry.ts', 'utf8')))

if (failed) process.exit(1)
