// Security event log and HTTP method checks.
//   node scripts/test-denials-and-methods.mjs

import { readFileSync } from 'node:fs'

let failed = 0
function check(name, ok) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
  if (!ok) failed += 1
}

const sql = readFileSync('supabase/sql/production/20261231320000_production_security_events.sql', 'utf8')
check('security events are append-only and hidden from users', /security_events is append-only/.test(sql) && /revoke all on public.security_events from public, anon, authenticated/.test(sql))
check('permission denials write a security event', /admin_require_permission/.test(sql) && /security_events/.test(sql))
check('super admin can list events', /admin_security_events/.test(sql) && /audit\.read/.test(sql))

for (const file of [
  'supabase/functions/initiate-payment/index.ts',
  'supabase/functions/send-notification/index.ts',
  'supabase/functions/match-generator/index.ts',
  'supabase/functions/check-admin/index.ts',
]) {
  const src = readFileSync(file, 'utf8')
  check(`${file} returns 405 for unused methods`, /405/.test(src) && /OPTIONS/.test(src))
}

check('account deletion already returns 405', /405/.test(readFileSync('supabase/functions/request-account-deletion/index.ts', 'utf8')))
check('intasend webhook already returns 405', /405/.test(readFileSync('supabase/functions/intasend-webhook/index.ts', 'utf8')))
check('payment callback method handling is unchanged', !/Method not allowed/.test(readFileSync('supabase/functions/payment-callback/index.ts', 'utf8')))
check('health rejects unused methods', /405/.test(readFileSync('supabase/functions/health/index.ts', 'utf8')))

if (failed) process.exit(1)
