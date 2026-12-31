import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { reportException } from '../_shared/sentry.ts'
import {
  buildTransactionStatusQuery,
  classifyPayment,
  decideStkAction,
  entitlementOutcomePatch,
  parseCallbackBody,
  readTransactionStatusAck,
  settlementPatch,
  statusResultPatch,
  unlockAlreadyApplied,
  verificationFromStatusResult,
  type EntitlementState,
  type ExpiryState,
  type IntentRow,
  type StatusResult
} from './ticket.ts'
import { readBodyText } from '../_shared/readBody.ts'

// Consumes Safaricom Daraja callbacks for STK payments.
//
// WHAT ACTUALLY GATES AN UNLOCK — and nothing else does:
//   1. the ticket. The caller must present the per-intent key that
//      initiate-payment bound into the STK CallBackURL (?ck=...). It is
//      checked on the FAILURE branch and the SUCCESS branch alike, before
//      any payload field is trusted, and an intent with no key to compare
//      against refuses too. Fail-closed, never skipped.
//   2. the amount. It must equal the SERVER-set price on the intent.
//
// WHAT USED TO GATE AN UNLOCK AND NO LONGER DOES:
//   * the local window. WP2 D1: a genuine, authenticated, amount-verified
//     success that arrives after payment_intents.expires_at is SETTLED and
//     recorded as late. A closed window is not evidence that the provider
//     did not collect the money. The database is still asked for its verdict
//     (payment_intent_expiry_state) — but only to LABEL the callback as late,
//     never to refuse it. The verdict is asked of the database because the
//     window itself is defined there, once.
//
// ORDERING (WP2 5.2), and why each step is where it is:
//   1. parse + validate            2. resolve the intent
//   3. authenticate (ticket)       4. verify the amount
//   5. identify receipt            6. classify: new / repeat / additional
//   7. conditional consume         — UPDATE ... WHERE status IN (...)
//   8. INSPECT that update's result — a write that matched no row is not a
//                                     success, whatever the lack of an error
//                                     suggests
//   9. apply the entitlement via the EXISTING RPC (complete_force_connect /
//      complete_connect_unlock / the section2 flag)
//  10. record the outcome + any manual-refund-review flag
//  11. record completion in processed_payment_callbacks
//
// THE CACHE IS NOT A GATE. processed_payment_callbacks used to be inserted
// BEFORE the payment was consumed, and a repeat call that found the row
// returned 200 even though the earlier call had died before granting
// anything — a paid unlock that redelivery could never recover. The row is
// now written LAST, after the work is done, and it is never consulted to
// decide whether to settle. The authority for "did this settle?" is the
// intent row itself (status + unlock_state), which is what the retry_unlock
// branch below recovers.
//
// THE ENTITLEMENT IS VERIFIED, NOT ASSUMED. After the RPC the effect is read
// back — the match row, the connect_unlocks row, the section2 flag — and
// recorded as unlock_state ('applied' | 'no_effect' | 'failed'). Both RPCs
// return silently when they decline, so "no error" is not evidence.
//
// FORCE CONNECT ATTRIBUTION is not a new mechanism: production's
// complete_force_connect writes the buyer's connect_unlocks row with
// payment_intent_id = the paying intent, so this file reads that column to
// tell "this payment created the entitlement" from "an earlier payment did".
// Where that row is absent (a database whose complete_force_connect predates
// the contact snapshot) the fallback is a second successful intent for the
// same purchase, then the before/after snapshot taken at consumption time.
//
// NO AUTOMATIC REFUND EXISTS. A payment that collected without creating an
// entitlement is recorded as refund_review_required and nothing else happens.

const APPSUPA = Deno.env.get('SUPABASE_URL')!
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

// Sandbox vs production Daraja base (transaction status re-verify).
const MPESA_ENV = Deno.env.get('MPESA_ENV') === 'production'
  ? 'https://api.safaricom.co.ke'
  : 'https://sandbox.safaricom.co.ke'

// The states an intent may be consumed FROM. Mirrors what initiate-payment
// can leave behind: never submitted, acknowledged, ambiguous, or locally
// expired (which is unresolved, not failed).
const CONSUMABLE_STATUSES = ['pending', 'submitted', 'expired', 'failed']

function adminClient() {
  return createClient(APPSUPA, SERVICE_ROLE)
}

function ok() {
  return new Response('ok', { status: 200 })
}

function retry() {
  // Ask Daraja to redeliver instead of reporting a success that did not
  // happen. The intent's own state makes the redelivery safe.
  return new Response('retry', { status: 500 })
}

/**
 * Bookkeeping write. Never fatal: an audit column that fails to record
 * must not turn a paid unlock into a failure. Failures are loud instead.
 */
async function record(supabase: any, intentId: string, patch: Record<string, unknown>) {
  const { error } = await supabase.from('payment_intents').update(patch).eq('id', intentId)
  if (error) {
    console.error('intent bookkeeping failed', { intent: intentId, patch, error: error.message })
  }
}

/**
 * WP2-10: how an intent was resolved, and whether the callback's own provider
 * identifiers agree with it.
 */
type IntentResolution =
  | { verdict: 'ok'; intent: IntentRow }
  /** The supplied intent id does not exist. We do NOT fall back to a checkout
   *  lookup in this case: a caller that names an intent is answered about that
   *  intent, and an unknown name proves nothing. */
  | { verdict: 'unknown_intent_id' }
  /** The intent exists but carries a different CheckoutRequestID than the one
   *  this callback presents. One intent cannot be settled by two provider
   *  transactions, so this is refused rather than processed. */
  | { verdict: 'checkout_conflict'; intent: IntentRow; stored: string; presented: string }
  /** The lookup itself failed. This is NOT "no such intent": the database did
   *  not answer, so nothing is known and nothing may be acknowledged. */
  | { verdict: 'lookup_error' }
  | { verdict: 'not_found' }

async function resolveIntent(
  supabase: any,
  intentId: string | null,
  checkoutId: string | null
): Promise<IntentResolution> {
  if (intentId) {
    const { data, error } = await supabase
      .from('payment_intents')
      .select('*')
      .eq('id', intentId)
      .maybeSingle()
    if (error) {
      console.error('Intent lookup failed', { intent: intentId, error: error.message })
      return { verdict: 'lookup_error' }
    }
    if (!data) return { verdict: 'unknown_intent_id' }

    // WP2-10: compare the provider identifier the intent already recorded with
    // the one this callback claims. A stored NULL is not a conflict (legacy
    // rows and ambiguous submissions have none); a stored *different* value is.
    const stored = typeof data.checkout_request_id === 'string' && data.checkout_request_id
      ? data.checkout_request_id
      : null
    if (checkoutId && stored && stored !== checkoutId) {
      return {
        verdict: 'checkout_conflict',
        intent: data as IntentRow,
        stored,
        presented: checkoutId
      }
    }
    return { verdict: 'ok', intent: data as IntentRow }
  }

  // No intent id: the checkout-only fallback. The ticket check downstream is
  // still required, so this is no weaker than before.
  if (checkoutId) {
    const { data, error } = await supabase
      .from('payment_intents')
      .select('*')
      .eq('checkout_request_id', checkoutId)
      .maybeSingle()
    if (error) {
      console.error('Checkout lookup failed', { checkoutId, error: error.message })
      return { verdict: 'lookup_error' }
    }
    if (data) return { verdict: 'ok', intent: data as IntentRow }
  }
  return { verdict: 'not_found' }
}

/**
 * pending|submitted|expired -> failed, with the reason recorded.
 *
 * This is the ONLY transition a failure callback may cause, and it is
 * conditional: an intent that already succeeded is never downgraded (5.6),
 * so a failure delivered after a success cannot reverse the payment or its
 * entitlement. A provider-reported failure IS finality, so it releases the
 * purchase for another payment attempt (D2).
 */
async function markFailed(supabase: any, intentId: string, reason: string) {
  console.error('Payment failed:', reason, { intent: intentId })
  const { data, error } = await supabase
    .from('payment_intents')
    .update({
      status: 'failed',
      status_reason: reason,
      settled_at: new Date().toISOString()
    })
    .eq('id', intentId)
    .in('status', ['pending', 'submitted', 'expired'])
    .select('id')
  if (error) console.error('mark failed write error', { intent: intentId, error: error.message })
  else if (!data || data.length === 0) {
    // No row moved: the intent had already succeeded (or vanished). Nothing
    // to do — and specifically nothing to downgrade.
    console.warn('Failure callback matched no unresolved intent — left as is', { intent: intentId })
  }
}

// ---------- Daraja token (status query) ----------
async function darajaToken(): Promise<string | null> {
  const key = Deno.env.get('MPESA_CONSUMER_KEY')
  const secret = Deno.env.get('MPESA_CONSUMER_SECRET')
  if (!key || !secret) return null
  try {
    const res = await fetch(
      `${MPESA_ENV}/oauth/v1/generate?grant_type=client_credentials`,
      { headers: { Authorization: `Basic ${btoa(`${key}:${secret}`)}` }, signal: AbortSignal.timeout(10000) }
    )
    const data = await res.json()
    return data?.access_token || null
  } catch {
    return null
  }
}

// ---------- Expiry verdict (the database owns the rule) ----------
/**
 * Ask the database whether the window has closed for this intent.
 *
 * Deliberately NOT reimplemented here: `expires_at` is not read, no interval
 * is written down, and no clock is passed in — the database uses its own
 * now(). WP2 D1: the answer LABELS a settlement as late; it never refuses
 * one.
 */
async function resolveExpiryState(supabase: any, intentId: string): Promise<ExpiryState> {
  const { data, error } = await supabase.rpc('payment_intent_expiry_state', {
    p_intent_id: intentId
  })
  if (error) {
    console.error('Expiry verdict unavailable — callback not labelled late', {
      intent: intentId,
      error: error.message
    })
    return 'unavailable'
  }
  const state = String(data ?? 'no_window') as ExpiryState
  if (!['live', 'expired', 'no_window', 'no_intent'].includes(state)) {
    console.error('Expiry verdict not understood', { intent: intentId, state })
    return 'unavailable'
  }
  return state
}

// ---------- Result URL for the async status query ----------
// The status result arrives here without any intent key, so it is recorded
// as corroboration and never passed through the ticket guards.
function statusResultUrl(): string | null {
  const url = Deno.env.get('SUPABASE_FUNCTION_URL') || null
  return url ? `${url.replace(/\/$/, '')}/payment-callback` : null
}

/**
 * Enqueue the transactionstatus query and record that it was asked for.
 * The ACK carries the ConversationID the async result quotes back, which
 * is the only correlator available when the answer is "no such
 * transaction" (a contradiction has no receipt to match on).
 */
async function enqueueStatusCheck(supabase: any, intent: IntentRow, receipt: string | null) {
  const nowIso = new Date().toISOString()
  if (!receipt) {
    await record(supabase, intent.id, {
      verification_state: 'unavailable',
      verification_detail: 'no MpesaReceiptNumber on the callback to query'
    })
    return
  }

  const initiator = Deno.env.get('MPESA_INITIATOR')
  const credential = Deno.env.get('MPESA_SECURITY_CREDENTIAL')
  const shortcode = Deno.env.get('MPESA_SHORTCODE')
  const token = await darajaToken()
  const resultUrl = statusResultUrl()
  const missing = [
    !initiator && 'MPESA_INITIATOR',
    !credential && 'MPESA_SECURITY_CREDENTIAL',
    !shortcode && 'MPESA_SHORTCODE',
    !token && 'MPESA_CONSUMER_KEY/MPESA_CONSUMER_SECRET',
    !resultUrl && 'SUPABASE_FUNCTION_URL'
  ].filter(Boolean)

  if (missing.length > 0) {
    console.error('Status re-verify unavailable — missing config', { intent: intent.id, missing })
    await record(supabase, intent.id, {
      verification_requested_at: nowIso,
      verification_state: 'unavailable',
      verification_detail: `not requested — missing ${missing.join(', ')}`
    })
    return
  }

  await record(supabase, intent.id, {
    verification_requested_at: nowIso,
    verification_state: 'pending'
  })

  try {
    const query = buildTransactionStatusQuery({
      initiator: initiator!,
      credential: credential!,
      shortcode: shortcode!,
      resultUrl: resultUrl!,
      receipt,
      remark: `minglemate ${intent.id}`
    })
    const res = await fetch(`${MPESA_ENV}/mpesa/transactionstatus/v1/query`, {
      signal: AbortSignal.timeout(10000),
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(query)
    })
    const ack = await res.json().catch(() => ({}))
    const outcome = readTransactionStatusAck(ack)
    if (outcome.conversationId) {
      await record(supabase, intent.id, { verification_conversation_id: outcome.conversationId })
    }
    if (outcome.rejected) {
      await record(supabase, intent.id, {
        verification_state: 'unavailable',
        verification_detail: outcome.rejected
      })
    }
  } catch (e) {
    console.error('Status re-verify request failed:', e)
    await record(supabase, intent.id, {
      verification_state: 'unavailable',
      verification_detail: `status query errored: ${e instanceof Error ? e.message : String(e)}`
    })
  }
}

// ------------------------------------------------------------------
// WP2-06: every entitlement decision is three-state.
//
// A failed read is not an absence. `unknown` is never converted into `absent`,
// never treated as permission to create another entitlement, never reported as
// successful application, and never used to conclude that another payment
// created it. The payment itself is always recorded first; only the
// ATTRIBUTION is left open — in payment_intents.attribution_error — for a human.
// ------------------------------------------------------------------
type EntitlementRead<T> =
  | { state: 'present'; data: T }
  | { state: 'absent' }
  | { state: 'unknown'; error: string }

/** Run a single-row read and keep the difference between "no row" and "no answer". */
async function readOne<T = any>(query: any): Promise<EntitlementRead<T>> {
  const { data, error } = await query.maybeSingle()
  if (error) {
    return { state: 'unknown', error: error.message || String(error.code ?? 'read failed') }
  }
  return data ? { state: 'present', data: data as T } : { state: 'absent' }
}

type EntitlementAttribution = EntitlementState | 'undetermined'

/**
 * Does the entitlement this intent buys exist, for THIS product?
 *
 * WP2-06: the products do not share an entitlement.
 *   Force Connect     the buyer/recipient match AND its Qrashe conversation.
 *                     complete_force_connect also writes a connect_unlocks
 *                     snapshot, but that is a side effect of the purchase, not
 *                     the entitlement itself.
 *   Connect Tier 1/2  the buyer's own contact unlock for this seller, and only
 *                     a connect-tier row counts (tier1/tier2). A `qrashe` row in
 *                     the same table belongs to a Force Connect purchase.
 *   section2          the existing users.section2_unlocked flag.
 */
async function entitlementPresent(
  supabase: any,
  intent: IntentRow
): Promise<EntitlementRead<any>> {
  const recipient = (intent as any).recipient_user_id as string | null

  if (intent.purpose === 'section2') {
    const read = await readOne<{ section2_unlocked: boolean | null }>(
      supabase.from('users').select('section2_unlocked').eq('id', intent.user_id)
    )
    if (read.state !== 'present') return read
    return read.data.section2_unlocked === true ? read : { state: 'absent' }
  }

  if (!recipient) {
    // The intent does not say which entitlement it bought, so the answer is
    // unknown — not absent, which would invite a second grant to nobody.
    return { state: 'unknown', error: 'intent carries no recipient' }
  }

  if (intent.purpose === 'force_connect') {
    const pair = `or(and(user_a_id.eq.${intent.user_id},user_b_id.eq.${recipient}),and(user_a_id.eq.${recipient},user_b_id.eq.${intent.user_id}))`
    const match = await readOne(
      supabase.from('matches').select('id').or(pair)
    )
    if (match.state !== 'present') return match

    // A pair row alone is not the entitlement: Force Connect owns the Qrashe
    // conversation it creates (a Connect purchase creates a *locked* tier1/2
    // conversation for the same pair).
    const conversation = await readOne(
      supabase.from('conversations').select('id').or(pair).eq('match_tier', 'qrashe')
    )
    if (conversation.state !== 'present') return conversation

    return { state: 'present', data: { match: match.data, conversation: conversation.data } }
  }

  // connect_tier1 / connect_tier2 / legacy connect_qrashe
  return readOne(
    supabase.from('connect_unlocks').select('id, tier, payment_intent_id')
      .eq('buyer_id', intent.user_id)
      .eq('seller_id', recipient)
      .in('tier', ['tier1', 'tier2'])
  )
}

/**
 * Who created the entitlement this purchase bought? (WP2 5.5, WP2-06)
 *
 *   'created'           this payment created it
 *   'created_by_other'  a different successful payment created it
 *   'already_present'   it was already there and no payment is attributable
 *   'undetermined'      the reads that would answer this failed, or nothing is
 *                       attributable. NOT a refund: a database error is not
 *                       evidence of a duplicate collection.
 *
 * The attribution source is connect_unlocks.payment_intent_id for Connect
 * (which complete_connect_unlock writes), and the payment history for Force
 * Connect — never the shared snapshot row, which a Connect purchase can own for
 * the same pair.
 */
async function attributeEntitlement(
  supabase: any,
  intent: IntentRow,
  existedBefore: boolean | null
): Promise<EntitlementAttribution> {
  if (intent.purpose === 'section2') {
    if (existedBefore === null) return 'undetermined'
    return existedBefore ? 'already_present' : 'created'
  }

  const isConnect = intent.purpose === 'connect_tier1' ||
    intent.purpose === 'connect_tier2' ||
    intent.purpose === 'connect_qrashe'

  if (isConnect) {
    const unlock = await entitlementPresent(supabase, intent)
    if (unlock.state === 'unknown') return 'undetermined'
    if (unlock.state === 'present') {
      const owner = unlock.data?.payment_intent_id ? String(unlock.data.payment_intent_id) : null
      if (owner === intent.id) return 'created'
      if (owner) return 'created_by_other'
      // A connect-tier row with no attribution: a legacy snapshot. Fall through
      // to the payment history rather than guessing.
    } else {
      // Absent now. If it was absent before too, this payment created nothing
      // (unlock_state='no_effect' records that); if it was present before and
      // is gone now, something removed it. Neither is an attribution.
      if (existedBefore !== true) return 'undetermined'
    }
  }

  // Force Connect: attribution comes from the payment history only.
  if (existedBefore === null) return 'undetermined'
  if (!intent.purchase_key) return existedBefore ? 'already_present' : 'created'

  const other = await readOne(
    supabase.from('payment_intents').select('id')
      .eq('purchase_key', intent.purchase_key)
      .eq('status', 'succeeded')
      .neq('id', intent.id)
      .limit(1)
  )
  if (other.state === 'unknown') return 'undetermined'
  if (existedBefore === true) {
    return other.state === 'present' ? 'created_by_other' : 'already_present'
  }
  return 'created'
}

/**
 * WP2-09: record one provider receipt, once.
 *
 * The unique receipt_number is what makes a replayed callback a no-op and stops
 * one provider transaction being counted twice; `review_required` marks the
 * receipts that did not create the entitlement, which is the list a human works
 * through. Recording a receipt never itself moves money.
 */
async function recordReceipt(
  supabase: any,
  intent: IntentRow,
  receipt: string,
  classification: 'new' | 'repeat' | 'additional',
  reviewRequired: boolean,
  meta: Record<string, unknown>
) {
  const { error } = await supabase.from('payment_receipts').insert({
    payment_intent_id: intent.id,
    receipt_number: receipt.trim(),
    classification,
    review_required: reviewRequired,
    provider_meta: meta
  })
  if (error && String(error.code) !== '23505') {
    // A receipt we could not record must not fail a settlement that already
    // happened. It is loud instead of silent.
    console.error('Receipt record failed', { intent: intent.id, receipt, error: error.message })
  }
}

/**
 * Apply the unlock the intent paid for, then CONFIRM the effect exists.
 * Returns what was observed, never what was merely attempted.
 */
async function applyUnlock(
  supabase: any,
  intent: IntentRow
): Promise<{ state: 'applied' | 'no_effect' | 'failed'; detail: string }> {
  const recipient = (intent as any).recipient_user_id as string | null
  const target = (() => {
    if (intent.purpose === 'force_connect') return 'force_connect'
    if (intent.purpose === 'connect_tier1' || intent.purpose === 'connect_tier2' || intent.purpose === 'connect_qrashe') {
      return 'contact_unlock'
    }
    if (intent.purpose === 'section2') return 'section2'
    return 'unknown'
  })()

  if (target === 'unknown') {
    return { state: 'no_effect', detail: `no unlock path for purpose '${intent.purpose}'` }
  }

  if (target === 'force_connect') {
    if (!recipient) return { state: 'no_effect', detail: 'intent has no recipient' }
    const { error } = await supabase.rpc('complete_force_connect', { intent_id: intent.id })
    if (error) return { state: 'failed', detail: `complete_force_connect: ${error.message}` }

    // Effect: a pair row for buyer+recipient. complete_force_connect returns
    // silently when the pair already exists (fine) or when a user is gone
    // (not fine), so the row is the evidence.
    const { data: row, error: readErr } = await supabase
      .from('matches')
      .select('id')
      .or(`and(user_a_id.eq.${intent.user_id},user_b_id.eq.${recipient}),and(user_a_id.eq.${recipient},user_b_id.eq.${intent.user_id})`)
      .maybeSingle()
    if (readErr) return { state: 'failed', detail: `verify read failed: ${readErr.message}` }
    if (!row) return { state: 'no_effect', detail: 'complete_force_connect left no match row for this pair' }
    return { state: 'applied', detail: `match ${row.id}` }
  }

  if (target === 'contact_unlock') {
    if (!recipient) return { state: 'no_effect', detail: 'intent has no recipient' }
    const { error } = await supabase.rpc('complete_connect_unlock', { intent_id: intent.id })
    if (error) return { state: 'failed', detail: `complete_connect_unlock: ${error.message}` }

    // Effect: the buyer's snapshot row for THIS product. A `qrashe` row belongs
    // to a Force Connect purchase, so it does not satisfy a Connect purchase;
    // the RPC declines silently when the two are no longer paired, which must
    // read as no_effect, not success.
    const { data: row, error: readErr } = await supabase
      .from('connect_unlocks')
      .select('id')
      .eq('buyer_id', intent.user_id)
      .eq('seller_id', recipient)
      .in('tier', ['tier1', 'tier2'])
      .maybeSingle()
    if (readErr) return { state: 'failed', detail: `verify read failed: ${readErr.message}` }
    if (!row) return { state: 'no_effect', detail: 'complete_connect_unlock left no unlock row (pair no longer matched?)' }
    return { state: 'applied', detail: `connect_unlock ${row.id}` }
  }

  // section2: unlock the buyer that OWNS the intent (never by phone).
  const { error: updateError } = await supabase
    .from('users')
    .update({ section2_unlocked: true })
    .eq('id', intent.user_id)
  if (updateError) return { state: 'failed', detail: `section2 flag: ${updateError.message}` }

  const { data: profile, error: profileError } = await supabase
    .from('users')
    .select('section2_unlocked')
    .eq('id', intent.user_id)
    .maybeSingle()
  if (profileError) return { state: 'failed', detail: `verify read failed: ${profileError.message}` }
  if (!profile?.section2_unlocked) {
    return { state: 'no_effect', detail: 'section2_unlocked is still false for the intent owner' }
  }

  // Purchase record. A duplicate receipt means it is already recorded.
  const txn = (intent as any).mpesa_transaction_id
  if (txn) {
    const { error: purchaseError } = await supabase
      .from('token_purchases')
      .insert({ user_id: intent.user_id, mpesa_transaction_id: String(txn), amount: intent.amount })
    if (purchaseError && String(purchaseError.code) !== '23505') {
      return { state: 'failed', detail: `token_purchases: ${purchaseError.message}` }
    }
  }

  return { state: 'applied', detail: 'section2_unlocked true' }
}

/** Record the async status result against its intent. Advisory only. */
async function recordStatusResult(supabase: any, result: StatusResult) {
  const { state, detail } = verificationFromStatusResult(result)

  let intent: IntentRow | null = null
  if (result.transactionId) {
    const { data } = await supabase
      .from('payment_intents')
      .select('*')
      .eq('mpesa_transaction_id', result.transactionId)
      .maybeSingle()
    intent = (data as IntentRow) || null
  }
  if (!intent && result.conversationId) {
    const { data } = await supabase
      .from('payment_intents')
      .select('*')
      .eq('verification_conversation_id', result.conversationId)
      .maybeSingle()
    intent = (data as IntentRow) || null
  }
  if (!intent && result.originatorConversationId) {
    const { data } = await supabase
      .from('payment_intents')
      .select('*')
      .eq('verification_conversation_id', result.originatorConversationId)
      .maybeSingle()
    intent = (data as IntentRow) || null
  }

  if (!intent) {
    console.error('Status result for an unknown intent', {
      conversationId: result.conversationId,
      transactionId: result.transactionId
    })
    return
  }

  if (state === 'contradicted') {
    console.error('Transaction status contradicts the callback', { intent: intent.id, detail })
  }
  await record(supabase, intent.id, statusResultPatch(result, new Date()))

  // WP2-02: a transaction-status answer is CORROBORATION, never authority.
  //
  // This used to call release_unresolved_payment_intent() whenever Daraja
  // returned a non-zero ResultCode, on the theory that "transaction does not
  // exist" proves no money moved. It does not: the status result arrives on an
  // unauthenticated URL carrying no intent key, and a non-zero code can mean a
  // stale query, a wrong identifier, a provider-side gap, or a transaction that
  // settles moments later. Releasing on it unblocked a purchase whose money may
  // already have been taken, and made this endpoint an unauthenticated route
  // for lifting a payment lock. The answer is recorded above and nothing else
  // happens: release is a manual, evidence-gated operation (WP2-03).
  if (state === 'contradicted') {
    await record(supabase, intent.id, {
      status_reason: `provider transaction-status contradicted the payment (${detail}) — recorded for review, not released`
    })
  }
}

/**
 * Record that this callback finished, AFTER the work is done.
 *
 * Keyed by intent + receipt so two genuinely different payments are both
 * recorded, and a repeat delivery of one is one row. The result is used for
 * logging only: nothing consults this table to decide whether to settle any
 * more, so a pre-existing row can never suppress recovery.
 */
async function recordCompletion(supabase: any, intentId: string, receipt: string | null) {
  const { error } = await supabase
    .from('processed_payment_callbacks')
    .insert({ cache_key: `intent:${intentId}:${receipt ?? 'none'}` })
  if (error) {
    // 23505 = this exact callback already completed. Anything else is
    // infrastructure, and must not be mistaken for "already handled".
    const code = String(error.code ?? '')
    if (code === '23505') return
    console.error('Completion record failed — settlement itself already happened', {
      intent: intentId,
      error: error.message
    })
  }
}

serve(async (req) => {
  try {
    const url = new URL(req.url)
    const rawBody = await readBodyText(req)
    if (!rawBody.ok) {
      return new Response(JSON.stringify({ error: 'Request too large' }), {
        status: 413,
        headers: { 'Content-Type': 'application/json' }
      })
    }
    let body = {}
    try { body = JSON.parse(rawBody.text) } catch { body = {} }
    const parsed = parseCallbackBody(body)
    const supabase = adminClient()

    if (parsed.kind === 'unknown') {
      console.error('Unrecognised callback body', { keys: Object.keys(body || {}) })
      return ok()
    }

    // --- Async transaction-status result: corroboration, never authority.
    if (parsed.kind === 'status') {
      await recordStatusResult(supabase, parsed)
      return ok()
    }

    // --- STK callback. WP2-10: an intent id is answered about THAT intent; a
    //     conflicting CheckoutRequestID is refused rather than settled.
    const resolution = await resolveIntent(
      supabase,
      url.searchParams.get('intent'),
      parsed.checkoutId
    )
    if (resolution.verdict !== 'ok') {
      if (resolution.verdict === 'checkout_conflict') {
        console.error('Callback refused: checkout id does not match the intent', {
          intent: resolution.intent.id,
          stored: resolution.stored,
          presented: resolution.presented
        })
        return new Response('Conflict', { status: 400 })
      }
      // C1: the database did not answer. Answering 200 here would tell Daraja
      // the callback is finished, so a payment we simply could not read would
      // never be delivered again.
      if (resolution.verdict === 'lookup_error') {
        console.error('Callback intent lookup failed - asking the provider to redeliver', {
          checkoutId: parsed.checkoutId,
          txnId: parsed.receipt
        })
        return retry()
      }
      // No intent is still no proof this payment came from our flow, so nothing
      // is settled. Nothing is stored either: this URL is public, and a row per
      // unattachable receipt would let anyone grow a server-only table. The log
      // line is the trace (see docs/MANUAL-PAYMENT-RECONCILIATION.md §7).
      console.error('Callback without a usable intent', {
        verdict: resolution.verdict,
        checkoutId: parsed.checkoutId,
        txnId: parsed.receipt
      })
      return ok()
    }
    const intent = resolution.intent

    const now = new Date()
    const receiptMeta = {
      checkout_request_id: parsed.checkoutId,
      amount: parsed.amount,
      source: 'stk_callback'
    }

    // The window is the database's decision, asked once, before any branch.
    // It labels a settlement as late; it no longer refuses one.
    const expiryState = await resolveExpiryState(supabase, intent.id)
    if (expiryState !== 'live' && expiryState !== 'expired') {
      console.warn('Expiry window not enforced for this intent', {
        intent: intent.id,
        expiryState
      })
    }
    const action = decideStkAction(intent, parsed, url.searchParams.get('ck'), now, expiryState)

    // The ticket is the first decision, so reaching past it means the caller
    // proved possession of the per-intent key.
    if (action.type === 'reject_ticket') {
      await record(supabase, intent.id, { ticket_state: action.ticketState })
      console.error('Callback rejected: ticket not verified', {
        intent: intent.id,
        reason: action.reason
      })
      return new Response('Unauthorized', { status: action.httpStatus })
    }
    await record(supabase, intent.id, { ticket_state: 'verified' })

    /**
     * Record a successful callback's receipt and, when it collected money
     * without creating the entitlement, the manual-refund-review flag.
     *
     * WP2-04: an unusable receipt is never recorded as a payment. WP2-09: the
     * receipt is its own row, so the original is never overwritten and a replay
     * is absorbed by the unique constraint.
     */
    async function recordSettledReceipt(
      row: IntentRow,
      classification: 'new' | 'repeat' | 'additional',
      attribution: 'created' | 'already_present' | 'created_by_other' | 'undetermined'
    ) {
      const receipt = String(parsed.receipt)
      // WP2-06: only a DETERMINED non-created attribution is grounds for a
      // refund review. "Undetermined" means we could not read the state, which
      // is a review of the read (recorded as attribution_error), not evidence
      // that money was collected twice.
      const reviewRequired = attribution === 'already_present' || attribution === 'created_by_other'
      await recordReceipt(supabase, row, receipt, classification, reviewRequired, receiptMeta)

      if (reviewRequired && row.refund_review_required !== true) {
        await record(supabase, row.id, {
          refund_review_required: true,
          refund_review_reason: classification === 'additional'
            ? `additional provider receipt ${receipt} for an already-settled purchase`
            : `payment collected for an entitlement that already existed (${attribution})`,
          refund_review_flagged_at: now.toISOString()
        })
        console.error('Payment collected without creating a new entitlement — refund review flagged', {
          intent: row.id,
          receipt,
          entitlementState: attribution
        })
      }
    }

    switch (action.type) {
      case 'noop': {
        // The ordinary idempotent repeat. Two things are still worth recording:
        // a different valid receipt against an already-settled intent is a
        // second collection (D3), and an unusable receipt is not a payment at
        // all (WP2-04).
        if (parsed.resultCode !== 0) return ok()

        const classification = classifyPayment(intent, parsed.receipt)
        if (classification === 'incomplete') {
          console.error('Successful callback with no usable receipt — nothing recorded as a payment', {
            intent: intent.id,
            presented: parsed.receipt
          })
          await record(supabase, intent.id, {
            status_reason: 'success callback carried no valid MpesaReceiptNumber'
          })
          return ok()
        }
        if (classification === 'repeat') {
          // Absorbed by payment_receipts.receipt_number; no new row, no flag.
          await recordReceipt(supabase, intent, String(parsed.receipt), 'repeat', false, receiptMeta)
          return ok()
        }
        // additional
        await recordSettledReceipt(intent, 'additional', 'created_by_other')
        return ok()
      }

      case 'record_failed':
        await markFailed(supabase, intent.id, action.reason)
        return ok()

      case 'amount_mismatch':
        await markFailed(supabase, intent.id, action.reason)
        return ok()

      case 'missing_amount':
        // 52: the provider says it collected and told us no amount. That is
        // missing information, so nothing is settled and nothing is failed;
        // the row keeps blocking a replacement purchase and explains itself
        // until a human reads the statement.
        console.error('Success callback without an Amount - recorded, not settled and not failed', {
          intent: intent.id,
          receipt: parsed.receipt
        })
        await record(supabase, intent.id, {
          status_reason: (action.reason + ' (receipt ' + String(parsed.receipt ?? 'none') + ')').slice(0, 400)
        })
        return ok()

      case 'record_expired_callback':
        // Authenticated, claims success, wrong amount, window closed. Not a
        // failure and not an unlock: recorded for reconciliation.
        await record(supabase, intent.id, action.patch)
        console.error('Callback after expiry did not match the intent — recorded, not settled', {
          intent: intent.id,
          receipt: parsed.receipt,
          reason: action.reason
        })
        return ok()

      case 'retry_unlock': {
        // Recovery (5.2): the intent was consumed but the entitlement never
        // landed — the process died, or an RPC failed after the money moved.
        // Both unlock RPCs are idempotent, so re-apply and re-verify. This is
        // the path that makes "paid but not entitled" recoverable instead of
        // permanent.
        const unlock = await applyUnlock(supabase, intent)

        const beforeFlag = (intent as any).entitlement_existed_before
        const existedBefore = beforeFlag === true ? true : beforeFlag === false ? false : null

        const classification = classifyPayment(intent, parsed.receipt)
        let attribution = await attributeEntitlement(supabase, intent, existedBefore)
        // A second payment cannot have created an entitlement the first owns.
        if (classification === 'additional' && attribution === 'created') {
          attribution = 'created_by_other'
        }

        const note = attribution === 'undetermined'
          ? 'entitlement attribution could not be established when this payment settled'
          : null

        await record(supabase, intent.id, {
          ...entitlementOutcomePatch(
            attribution === 'undetermined' ? null : attribution,
            unlock,
            now,
            note
          ),
          unlock_error: unlock.state === 'applied' ? null : `retry: ${unlock.detail}`
        })

        if (unlock.state !== 'applied') {
          console.error('Unlock retry did not apply', { intent: intent.id, detail: unlock.detail })
        }
        if (classification === 'incomplete') {
          await record(supabase, intent.id, {
            status_reason: 'success callback carried no valid MpesaReceiptNumber'
          })
        } else {
          await recordSettledReceipt(
            intent,
            classification === 'additional' ? 'additional' : 'repeat',
            attribution
          )
        }
        await recordCompletion(supabase, intent.id, parsed.receipt)
        return unlock.state === 'failed' ? retry() : ok()
      }

      case 'process': {
        // --- 5/6. The receipt and what kind of payment this is. An unusable
        //     receipt settles nothing and grants nothing (WP2-04).
        const classification = classifyPayment(intent, parsed.receipt)
        if (classification === 'incomplete') {
          console.error('Successful callback without a usable MpesaReceiptNumber — not settled', {
            intent: intent.id,
            presented: parsed.receipt
          })
          await record(supabase, intent.id, {
            status_reason: 'success callback carried no valid MpesaReceiptNumber'
          })
          return ok()
        }
        const receipt = String(parsed.receipt)

        // --- Was the entitlement already there? Read BEFORE the consume,
        //     because after it the answer is about this payment. WP2-06: three
        //     states, and "unknown" cannot be used as "absent".
        const before = await entitlementPresent(supabase, intent)
        const existedBefore = before.state === 'present' ? true : before.state === 'absent' ? false : null

        // --- Corroboration: ask Daraja to confirm the receipt. The answer is
        //     recorded as evidence, never used as a gate.
        await enqueueStatusCheck(supabase, intent, receipt)

        // --- 7/8. Consume the intent, and INSPECT the result. A missing error
        //     only means the request was well formed; a write that matched no
        //     row means another callback got there first.
        const { data: consumed, error: consumeError } = await supabase
          .from('payment_intents')
          .update(settlementPatch(receipt, now, {
            late: action.late,
            afterFailure: action.afterFailure,
            entitlementExistedBefore: existedBefore
          }))
          .eq('id', intent.id)
          .in('status', CONSUMABLE_STATUSES)
          .select('id')

        if (consumeError) {
          if (String(consumeError.code) === '23505') {
            // This exact provider receipt is already recorded against another
            // intent. Two intents cannot share one receipt, so this one is a
            // duplicate record of a payment settled elsewhere: flag it, do not
            // grant twice, do not refund.
            console.error('Provider receipt already recorded on another intent', {
              intent: intent.id,
              receipt,
              error: consumeError.message
            })
            await record(supabase, intent.id, {
              refund_review_required: true,
              refund_review_reason: `provider receipt ${receipt} was already recorded against another intent`,
              refund_review_flagged_at: now.toISOString(),
              status_reason: 'duplicate provider receipt — settled against another intent'
            })
            return ok()
          }
          throw consumeError
        }

        if (!consumed || consumed.length === 0) {
          // 8. The intent was already consumed, or its state moved, before this
          //    callback arrived. Re-read and settle accordingly rather than
          //    reporting a success that did not happen.
          const reRes = await resolveIntent(supabase, intent.id, null)
          if (reRes.verdict === 'lookup_error') {
            // C1: the re-read did not happen either. Nothing is known about
            // this callback's outcome, so ask for it again.
            console.error('Intent re-read failed after a lost consume - asking for redelivery', {
              intent: intent.id
            })
            return retry()
          }
          if (reRes.verdict !== 'ok') {
            console.error('Intent vanished during consumption', { intent: intent.id })
            return ok()
          }
          const fresh = reRes.intent
          if (fresh.status !== 'succeeded') {
            console.warn('Consume matched no row; intent is not succeeded', {
              intent: intent.id,
              status: fresh.status
            })
            return ok()
          }

          // F1: classify against the row we just re-read. `classification` above
          // was computed from the pre-consume copy, where no receipt was stored
          // yet, so it can only ever say 'new' - which would record a second
          // genuine collection as the original payment and never flag it.
          const freshClass = classifyPayment(fresh, receipt)

          if (!unlockAlreadyApplied(fresh)) {
            // The other caller consumed the payment but has not (yet) delivered
            // the entitlement. Recover it here.
            const unlock = await applyUnlock(supabase, fresh)
            const beforeFlag = (fresh as any).entitlement_existed_before
            const freshExistedBefore = beforeFlag === true ? true : beforeFlag === false ? false : null
            let attribution = await attributeEntitlement(supabase, fresh, freshExistedBefore)
            if (freshClass === 'additional' && attribution === 'created') {
              attribution = 'created_by_other'
            }
            await record(supabase, fresh.id, {
              ...entitlementOutcomePatch(
                attribution === 'undetermined' ? null : attribution,
                unlock,
                now,
                attribution === 'undetermined'
                  ? 'entitlement attribution could not be established when this payment settled'
                  : null
              ),
              unlock_error: unlock.state === 'applied' ? null : `retry: ${unlock.detail}`
            })
            await recordSettledReceipt(fresh, freshClass === 'additional' ? 'additional' : 'new', attribution)
            await recordCompletion(supabase, fresh.id, receipt)
            return unlock.state === 'failed' ? retry() : ok()
          }

          // Already fully settled. Only a different valid receipt is news.
          if (freshClass === 'additional') {
            await recordSettledReceipt(fresh, 'additional', 'created_by_other')
          } else {
            await recordReceipt(supabase, fresh, receipt, 'repeat', false, receiptMeta)
          }
          await recordCompletion(supabase, fresh.id, receipt)
          return ok()
        }

        // --- 9. Apply the entitlement through the EXISTING RPC.
        const unlock = await applyUnlock(supabase, intent)

        // --- 10. Record the outcome, the attribution and any refund review.
        let attribution = await attributeEntitlement(supabase, intent, existedBefore)
        if (attribution === 'created' && before.state === 'present' && classification === 'additional') {
          attribution = 'created_by_other'
        }
        const attributionNote = (before.state === 'unknown' || attribution === 'undetermined')
          ? `entitlement attribution unknown: ${before.state === 'unknown' ? before.error : 'nothing attributable after this payment'}`.slice(0, 500)
          : null

        await record(supabase, intent.id, entitlementOutcomePatch(
          attribution === 'undetermined' ? null : attribution,
          unlock,
          now,
          attributionNote
        ))

        if (unlock.state !== 'applied') {
          // 'no_effect' is a decision (no longer paired, recipient gone) and
          // redelivery cannot change it — surface it instead of looping.
          // 'failed' is infrastructure, so ask Daraja to redeliver.
          console.error('Unlock did not apply', {
            intent: intent.id,
            state: unlock.state,
            detail: unlock.detail
          })
        }

        await recordSettledReceipt(intent, 'new', attribution)

        // --- 11. Completion is recorded LAST, so it can never stand in front
        //     of an entitlement that has not been delivered.
        await recordCompletion(supabase, intent.id, receipt)
        return unlock.state === 'failed' ? retry() : ok()
      }
    }

    return ok()
  } catch (error) {
    console.error('Callback error:', error)
    await reportException('payment-callback', error)
    return retry()
  }
})
