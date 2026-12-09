// STK submission outcome classification for initiate-payment.
//
// Everything in this file is pure: no Deno APIs, no network, no clock. The
// rules are therefore executable — scripts/test-wp2-payment-initiation.mjs
// walks every branch instead of trusting a comment.
//
// WHY THIS EXISTS (WP2-05)
// The previous rule treated the *presence of an error field* as proof that the
// provider rejected the request:
//
//     stkData.errorCode || stkData.errorMessage || ResponseCode !== '0'
//
// That is unsafe. It ignores the HTTP status entirely, so a 5xx from a gateway
// that had already forwarded the push marked the intent `failed` — which under
// D2 releases the purchase and lets the buyer pay a second time for a payment
// that may already have been collected.
//
// PRECEDENCE (the whole rule, in order):
//   1. transport failure                     -> ambiguous
//   2. HTTP 5xx                              -> ambiguous
//   3. HTTP 4xx                              -> ambiguous (see the allowlist)
//   4. HTTP 2xx with a valid CheckoutRequestID -> acknowledged
//   5. HTTP 2xx without one                  -> ambiguous
//   6. anything else                         -> ambiguous
//
// The HTTP status is read BEFORE the body, which is the point: a body can only
// upgrade a 2xx to acknowledged. It can never downgrade anything to a failure.
// A CheckoutRequestID on a non-2xx answer is therefore ignored — we do not
// claim the provider accepted a request it answered with an error.
//
// THE REJECTION ALLOWLIST IS EMPTY, ON PURPOSE.
// No `errorCode` is currently established as proof that the STK request was not
// processed. HTTP 4xx semantics are not that proof: a gateway or proxy in front
// of Daraja can emit a 4xx, and the repository holds no authoritative
// documentation stating that a given code is emitted at validation, before the
// push is dispatched, with a guarantee that the transaction cannot later
// settle. Inventing that guarantee is exactly the defect being removed.
//
// A code may be added to DEFINITIVE_NON_PROCESSING_CODES only with, recorded in
// this repository: (a) Safaricom/Daraja documentation for the STK endpoint
// naming that code and stating it is a request-validation failure emitted
// before dispatch; (b) a captured request/response pair from a real shortcode,
// in the style of scripts/sandbox-transactionstatus.mjs; (c) independent
// confirmation that no STK prompt reached the handset, no callback arrived and
// no transaction appears in the M-Pesa statement for that capture; and (d) a
// negative control — another 4xx code captured against a request that did push
// a prompt — showing the family is not uniformly safe. Until then the set stays
// empty and every 4xx is ambiguous.
//
// Until a code is allowlisted, NOTHING returned by the provider can release an
// unresolved purchase. The only paths out are a genuine callback (late ones are
// honoured under D1) and the manual, evidence-gated release procedure.

export type SubmissionOutcome =
  | { kind: 'acknowledged'; checkoutId: string }
  | { kind: 'rejected'; code: string; message: string }
  | { kind: 'ambiguous'; reason: string }

export type StkResponse = {
  /** The HTTP status the STK endpoint answered with, or null when it answered nothing. */
  httpStatus: number | null
  /** The parsed JSON body, or null when the body was absent or unreadable. */
  body: unknown
  /** A transport-level failure (timeout, reset, DNS, TLS) if one occurred. */
  transportError?: string | null
}

/**
 * Codes documented as proof that the request was never processed. Empty, and
 * it must stay empty until the evidence in this file's header exists.
 */
export const DEFINITIVE_NON_PROCESSING_CODES: ReadonlySet<string> = new Set<string>([])

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

/** HTTP status class helpers, written once so the precedence reads as prose. */
const is2xx = (s: number | null): boolean => s !== null && s >= 200 && s < 300
const is4xx = (s: number | null): boolean => s !== null && s >= 400 && s < 500
const is5xx = (s: number | null): boolean => s !== null && s >= 500

/** Classify one STK submission attempt. Precedence is documented above. */
export function classifyStkResponse(response: StkResponse): SubmissionOutcome {
  const status = response.httpStatus
  const body = asObject(response.body)

  // 1. Transport failure: the request may have been sent and nothing was read.
  if (response.transportError) {
    return { kind: 'ambiguous', reason: `transport failure: ${response.transportError}` }
  }

  // 2. Any 5xx is ambiguous BY DEFINITION, whatever the body says: a gateway
  //    that failed may have forwarded the push before failing.
  if (is5xx(status)) {
    return { kind: 'ambiguous', reason: `HTTP ${String(status)} from the provider` }
  }

  // 3. Any 4xx is ambiguous unless the exact code is allowlisted. The body is
  //    only consulted here to name the code we decided not to trust.
  if (is4xx(status)) {
    const code = nonEmptyString(body?.errorCode)
    if (code && DEFINITIVE_NON_PROCESSING_CODES.has(code)) {
      return {
        kind: 'rejected',
        code,
        message: nonEmptyString(body?.errorMessage) ?? 'rejected by the provider'
      }
    }
    return {
      kind: 'ambiguous',
      reason: code
        ? `HTTP ${String(status)} (${code}) without an approved rejection rule`
        : `HTTP ${String(status)} from the provider`
    }
  }

  // 4. A 2xx carrying a CheckoutRequestID is the only acknowledgement.
  if (is2xx(status)) {
    const checkoutId = nonEmptyString(body?.CheckoutRequestID)
    if (checkoutId) return { kind: 'acknowledged', checkoutId }

    // 5. A 2xx that identifies no transaction establishes nothing.
    return {
      kind: 'ambiguous',
      reason: body === null
        ? `unreadable body (HTTP ${String(status)})`
        : `HTTP ${String(status)} without a CheckoutRequestID`
    }
  }

  // 6. No status, a 3xx, or a shape we do not recognise.
  return {
    kind: 'ambiguous',
    reason: status === null
      ? 'response carried neither a CheckoutRequestID nor a recognisable rejection'
      : `unrecognised response (HTTP ${String(status)})`
  }
}

/**
 * The human-readable half of what an operator needs: which provider statement,
 * if any, the outcome rests on. Written into status_reason so the audit trail
 * records what we knew, not only what we decided.
 */
export function describeOutcome(outcome: SubmissionOutcome): string {
  switch (outcome.kind) {
    case 'acknowledged':
      return `provider acknowledged the request (CheckoutRequestID ${outcome.checkoutId})`
    case 'rejected':
      return `provider rejected the request: ${outcome.code} ${outcome.message}`.trim()
    case 'ambiguous':
      return `provider outcome unknown — ${outcome.reason}`
  }
}
