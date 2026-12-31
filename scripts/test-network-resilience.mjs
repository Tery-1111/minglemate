// Chat subscription guards and fetch retry rules.
//   node scripts/test-network-resilience.mjs

import { readFileSync } from 'node:fs'
import { canRetry } from '../src/lib/timedFetch.js'

const chat = readFileSync('src/pages/Chat.jsx', 'utf8')
const app = readFileSync('src/App.jsx', 'utf8')
const client = readFileSync('src/supabaseClient.js', 'utf8')

let failed = 0
function check(name, ok) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
  if (!ok) failed += 1
}

check('chat filters incoming rows by recipient', /filter: `recipient_id=eq\.\$\{session\.user\.id\}`/.test(chat))
check('chat ignores a message from another match', /payload\.new\.sender_id === matchId/.test(chat))
check('chat handles channel errors and reconnect reload', /CHANNEL_ERROR/.test(chat) && /TIMED_OUT/.test(chat) && /chatSubscribedRef/.test(chat))
check('offline banner is app-wide', /useOnlineStatus/.test(app) && /You are offline/.test(app))
check('Supabase client uses the timed fetch', /timedFetch/.test(client))
check('GET requests may be retried', canRetry('https://example.supabase.co/rest/v1/users', { method: 'GET' }))
check('POST requests are not retried', !canRetry('https://example.supabase.co/rest/v1/users', { method: 'POST' }))
check('RPC requests are not retried', !canRetry('https://example.supabase.co/rest/v1/rpc/my_profile', { method: 'POST' }))
check('PATCH and DELETE are not retried', !canRetry('https://example.supabase.co/rest/v1/users', { method: 'PATCH' }) && !canRetry('https://example.supabase.co/rest/v1/users', { method: 'DELETE' }))

if (failed) process.exit(1)
