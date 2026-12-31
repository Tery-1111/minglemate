// Pure verification helpers for the IntaSend webhook.
// Used by the Edge Function and by scripts/test-admin-phase0-security.mjs.

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function timingSafeEqual(a, b) {
  const left = String(a ?? '')
  const right = String(b ?? '')
  const len = Math.max(left.length, right.length)
  let mismatch = left.length === right.length ? 0 : 1
  for (let i = 0; i < len; i += 1) {
    mismatch |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0)
  }
  return mismatch === 0
}

export function intasendApiBase(envName) {
  return envName === 'production'
    ? 'https://api.intasend.com'
    : 'https://sandbox.intasend.com'
}

export function parseAmount(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  return Math.round(n * 100) / 100
}

export function amountsMatch(expected, actual) {
  const a = parseAmount(expected)
  const b = parseAmount(actual)
  if (a === null || b === null) return false
  return a === b
}

export function isUserId(value) {
  return typeof value === 'string' && UUID_RE.test(value)
}

export function challengeAccepted(bodyChallenge, expectedChallenge) {
  if (!expectedChallenge) return false
  return timingSafeEqual(bodyChallenge, expectedChallenge)
}

export function invoiceIsPaid(invoice) {
  return invoice && String(invoice.state || '').toUpperCase() === 'COMPLETE'
}

export function decideUnlock({ invoice, expectedAmount, existingEvent }) {
  if (existingEvent) {
    return { action: 'already_processed', userId: existingEvent.user_id }
  }
  if (!invoice) return { action: 'reject', reason: 'invoice_missing' }
  if (!invoiceIsPaid(invoice)) {
    return { action: 'ignore', reason: 'not_complete', state: invoice.state }
  }
  if (!amountsMatch(expectedAmount, invoice.value ?? invoice.amount)) {
    return { action: 'reject', reason: 'amount_mismatch' }
  }
  const userId = invoice.api_ref
  if (!isUserId(userId)) return { action: 'reject', reason: 'api_ref_invalid' }
  return { action: 'unlock', userId, amount: parseAmount(invoice.value ?? invoice.amount) }
}
