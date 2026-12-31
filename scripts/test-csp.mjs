// CSP check: script-src has no unsafe-inline, and the built page has no inline script.
//   node scripts/test-csp.mjs

import { readFileSync, existsSync } from 'node:fs'

const vercel = readFileSync('vercel.json', 'utf8')
const html = readFileSync('index.html', 'utf8')
const csp = JSON.parse(vercel).headers[0].headers.find((header) => header.key === 'Content-Security-Policy').value
const scriptSrc = csp.split(';').map((part) => part.trim()).find((part) => part.startsWith('script-src '))

let failed = 0
function check(name, ok) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
  if (!ok) failed += 1
}

check('script-src does not allow unsafe-inline', scriptSrc && !scriptSrc.includes('unsafe-inline'))
check('style-src still allows unsafe-inline', /style-src 'self' 'unsafe-inline'/.test(csp))
check('index.html has no inline script', !/<script(?![^>]*\bsrc=)[^>]*>/.test(html))
check('OneSignal init is an external file', /src="\/onesignal-init\.js"/.test(html) && existsSync('public/onesignal-init.js'))
check('Turnstile host stays allowed', scriptSrc.includes('https://challenges.cloudflare.com'))
check('OneSignal hosts stay allowed', scriptSrc.includes('https://cdn.onesignal.com') && /connect-src[^;]*https:\/\/api\.onesignal\.com/.test(csp))
check('PostHog ingest and asset hosts are allowed', /connect-src[^;]*https:\/\/us\.i\.posthog\.com/.test(csp) && /connect-src[^;]*https:\/\/us-assets\.i\.posthog\.com/.test(csp) && scriptSrc.includes('https://us-assets.i.posthog.com'))
check('Sentry ingest stays on connect-src', /connect-src[^;]*https:\/\/\*\.ingest\.sentry\.io/.test(csp))

if (existsSync('dist/index.html')) {
  const built = readFileSync('dist/index.html', 'utf8')
  check('built index.html has no inline script', !/<script(?![^>]*\bsrc=)[^>]*>/.test(built))
}

if (failed) process.exit(1)
