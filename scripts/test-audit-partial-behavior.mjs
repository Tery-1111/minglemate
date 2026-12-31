// Behaviour checks for partial audit controls. No network and no product changes.
//   node scripts/test-audit-partial-behavior.mjs

import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { installOtpMocks, getState } from './otp-mocks.mjs'

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`PASS  ${name}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? `\n      ${detail}` : ''}`) }
}

let capturedBeforeSend = null
const sentryStub = `
  export function init(options) { globalThis.__sentryBeforeSend = options.beforeSend; globalThis.__sentryOptions = options }
  export function setUser() {}
`
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@sentry/react') {
      return { url: 'data:text/javascript,' + encodeURIComponent(sentryStub), shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

installOtpMocks()

const { signPhotoUrls, photoPathFromUrl } = await import('../src/lib/photoUrls.js')
const own = 'https://example.supabase.co/storage/v1/object/public/user-photos/user-a/facial.jpg'
const other = 'https://cdn.example/seed.jpg'
getState().deniedPaths = ['user-a/hidden.jpg']
const signed = await signPhotoUrls([
  own,
  other,
  'https://example.supabase.co/storage/v1/object/public/user-photos/user-a/hidden.jpg',
])
check('photo path extraction keeps the owner folder', photoPathFromUrl(own) === 'user-a/facial.jpg')
check('signed photo URLs last one hour', [...signed.values()].some((url) => typeof url === 'string' && url.includes('ttl=3600')))
check('an external photo URL is left unchanged', signed.get(other) === other)
check('a denied storage object maps to null', signed.get('https://example.supabase.co/storage/v1/object/public/user-photos/user-a/hidden.jpg') === null)
const signedCall = getState().calls.find((call) => call.method === 'createSignedUrls')
check('signing asks for a 3600 second URL', signedCall?.args?.ttl === 3600, JSON.stringify(signedCall))

getState().storageError = { message: 'storage down' }
const failedSign = await signPhotoUrls([own])
check('a storage signing failure maps the photo to null', failedSign.get(own) === null)

const sentry = await import('../src/lib/sentry.js')
sentry.initSentry()
capturedBeforeSend = globalThis.__sentryBeforeSend
assert.equal(typeof capturedBeforeSend, 'function', 'Sentry init installed beforeSend')
const event = capturedBeforeSend({
  user: { id: 'u1', email: 'a@b.test', username: 'ada' },
  request: { cookies: { session: 'secret' }, headers: { Authorization: 'Bearer secret' }, url: '/home' },
})
check('Sentry keeps only the user id', event.user.id === 'u1' && event.user.email === undefined && event.user.username === undefined)
check('Sentry drops cookies and headers', event.request.cookies === undefined && event.request.headers === undefined)
check('Sentry does not send default PII', globalThis.__sentryOptions.sendDefaultPii === false)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
