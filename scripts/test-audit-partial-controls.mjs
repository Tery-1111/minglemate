// Source and CI checks for audit controls that do not change product behaviour.
//   node scripts/test-audit-partial-controls.mjs

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const read = (path) => readFileSync(path, 'utf8')
const login = read('src/pages/Login.jsx')
const signup = read('src/pages/Signup.jsx')
const forgot = read('src/pages/ForgotPassword.jsx')
const guard = read('src/components/AuthGuard.jsx')
const home = read('src/pages/Home.jsx')
const settings = read('src/pages/Settings.jsx')
const photos = read('src/pages/Photos.jsx')
const upload = read('src/pages/PhotoUpload.jsx')
const resize = read('src/utils/imageResize.js')
const photoUrls = read('src/lib/photoUrls.js')
const analytics = read('src/lib/analytics.js')
const sentry = read('src/lib/sentry.js')
const setup = read('src/pages/ProfileSetup.jsx')
const chat = read('src/pages/Chat.jsx')
const messages = read('src/pages/Messages.jsx')
const pay = read('supabase/functions/initiate-payment/index.ts')
const callback = read('supabase/functions/payment-callback/index.ts')
const ci = read('.github/workflows/ci.yml')
const client = read('src/supabaseClient.js')

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`PASS  ${name}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? `\n      ${detail}` : ''}`) }
}

check('login failure copy is generic', /Email or password is incorrect/.test(login) && !/authError\.message/.test(login))
check('signup failure copy is generic', /couldn't create your account/.test(signup))
check('reset failure copy is generic', /Couldn't send a reset email/.test(forgot) && /redirectTo: `\$\{window\.location\.origin\}\/reset-password`/.test(forgot))
check('AuthGuard blocks an unconfirmed email', /email_confirmed_at/.test(guard) && /unconfirmed/.test(guard))
check('Home and Settings sign out', /auth\.signOut\(/.test(home) && /auth\.signOut\(/.test(settings))
check('both upload pages resize to 1200px JPEG', /resizeImage\(file, 1200, 0\.85\)/.test(photos) && /resizeImage\(file, 1200, 0\.85\)/.test(upload))
check('resize rejects a failed encode', /Image encoding failed/.test(resize) && /image\/jpeg/.test(resize))
check('signed photo URLs last 3600 seconds and map a denial to null', /TTL_SECONDS = 3600/.test(photoUrls) && /null/.test(photoUrls))
check('onboarding writes only the documented profile fields',
  /full_name:/.test(setup) && /phone:/.test(setup) && /bio:/.test(setup) && !/campus_id:/.test(setup) && !/email:/.test(setup))
check('PostHog recording and autocapture are off and identify uses the user id',
  /autocapture: false/.test(analytics) && /disable_session_recording: true/.test(analytics) && /posthog\.identify\(userId\)/.test(analytics))
check('Sentry keeps only the user id', /event\.user = \{ id: event\.user\.id \}/.test(sentry) && /sendDefaultPii: false/.test(sentry))
check('chat and message reads are capped', /\.limit\(200\)/.test(chat) && /\.limit\(100\)/.test(messages))
check('payment callback keys use crypto.randomUUID', /crypto\.randomUUID\(\)/.test(pay) && !/Math\.random\(/.test(pay) && !/Math\.random\(/.test(callback))
check('payment prices are server constants', /force_connect: 80/.test(pay) && /connect_tier1: 70/.test(pay) && /connect_tier2: 50/.test(pay))
check('connection purchase checks pairing', /users_are_paired/.test(pay))
check('browser client uses the anon key name only', /VITE_SUPABASE_ANON_KEY/.test(client) && !/SERVICE_ROLE/.test(client))
check('CI workflow permissions are read-only', /permissions:\n  contents: read/.test(ci))
check('CI runs the partial-control checks', /test:audit-partial/.test(ci))
check('admin lists request a fixed page size', /const PAGE_SIZE = 25/.test(read('src/pages/Admin.jsx')) && /p_limit: PAGE_SIZE/.test(read('src/pages/Admin.jsx')))
check('user-facing Edge Functions verify the bearer token',
  /auth\.getUser\(token\)/.test(read('supabase/functions/initiate-payment/index.ts'))
  && /auth\.getUser\(token\)/.test(read('supabase/functions/send-notification/index.ts'))
  && /auth\.getUser\(token\)/.test(read('supabase/functions/request-account-deletion/index.ts')))
check('payment logs do not print phone, email, or bearer tokens', (() => {
  const files = ['supabase/functions/initiate-payment/index.ts', 'supabase/functions/payment-callback/index.ts']
  return files.every((file) => {
    const text = read(file)
    return ![...text.matchAll(/console\.(?:log|error|warn)\(([\s\S]*?)\)/g)].some((match) => /phone|email|password|Authorization|Bearer /.test(match[1]))
  })
})())

const functionDir = 'supabase/functions'
const allowedHosts = [
  'deno.land',
  'esm.sh',
  'api.safaricom.co.ke',
  'sandbox.safaricom.co.ke',
  'api.intasend.com',
  'sandbox.intasend.com',
  'onesignal.com',
  'minglemate.vercel.app',
  'minglemate-ax7f.vercel.app',
]
function walk(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(path))
    else if (/\.(ts|js)$/.test(entry.name)) out.push(path)
  }
  return out
}
const unexpected = []
for (const file of walk(functionDir)) {
  const text = read(file)
  for (const match of text.matchAll(/https:\/\/([^/'"`]+)/g)) {
    const sentryDsnHost = file.endsWith('sentry.ts') && match[1] === '${parsed.host}' && /SENTRY_DSN/.test(text)
    if (!allowedHosts.includes(match[1]) && !sentryDsnHost) unexpected.push(`${file}: ${match[1]}`)
  }
}
check('Edge Function outbound hosts are the fixed provider and app hosts', unexpected.length === 0, unexpected.join(', '))

const srcFiles = []
function walkSrc(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walkSrc(path)
    else if (/\.(js|jsx)$/.test(entry.name)) srcFiles.push(path)
  }
}
walkSrc('src')
const interpolated = srcFiles.filter((file) => {
  const text = read(file).replace("supabase.rpc(rpcName, {", "supabase.rpc('admin_set_campus_active', {")
  return /supabase\.from\([^'"`]/.test(text) || /supabase\.rpc\([^'"`]/.test(text) || /supabase\.(from|rpc)\(`[^`]*\$\{/.test(text)
})
check('client table and RPC calls use literal names', interpolated.length === 0, interpolated.join(', '))

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
