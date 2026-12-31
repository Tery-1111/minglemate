import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { classifyStkResponse, describeOutcome, type StkResponse } from './stk.ts'
import { readBodyText } from '../_shared/readBody.ts'
import { logDenial } from '../_shared/securityEvent.ts'
import { reportException } from '../_shared/sentry.ts'

// M7: restrict browser callers to our own origins. Server-to-server
// (M-Pesa callback) is unaffected by CORS — it's not a browser.
const ALLOWED_ORIGINS = [
  'https://minglemate.vercel.app',
  'https://minglemate-ax7f.vercel.app',
  'http://localhost:5173',
  'http://localhost:3000'
]

function corsFor(req: Request) {
  const origin = req.headers.get('Origin') || ''
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    Vary: 'Origin'
  }
  // Unknown or missing Origin gets no ACAO. There is no fallback origin.
  // Server-to-server callers send no Origin and are unaffected.
  if (ALLOWED_ORIGINS.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin
  }
  return headers
}

function rejectUnknownOrigin(req: Request) {
  const origin = req.headers.get('Origin')
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return new Response(JSON.stringify({ error: 'Origin not allowed' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json', Vary: 'Origin' }
    })
  }
  return null
}

// Daraja base URL. Sandbox unless MPESA_ENV=production, the same switch
// payment-callback already honours: posting a production shortcode's STK
// request to the sandbox host can never succeed (F-45 / PAY-09).
const MPESA_ENV = Deno.env.get('MPESA_ENV') === 'production'
  ? 'https://api.safaricom.co.ke'
  : 'https://sandbox.safaricom.co.ke'

// Server-enforced product prices — the client can NEVER set these. (C2)
// Section 2 is free (D1/D5): it has no price and no purchase path.
const PRICES: Record<string, number> = {
  force_connect: 80,
  connect_tier1: 70,
  connect_tier2: 50
}
const KENYAN_PHONE = /^(?:\+?254|0)(?:7\d|1\d)\d{7}$/
// STK push throttle: max pushes per user per rolling window. (C4)
const MAX_PUSHES_PER_WINDOW = 5
const WINDOW_MINUTES = 60

// The statuses that mean "this purchase may still have taken money".
// Mirrors the predicate of payment_intents_unresolved_purchase_uidx, and
// deliberately includes 'expired': a closed local window is not evidence
// that the provider did not collect (D2).
const UNRESOLVED_STATUSES = ['pending', 'submitted', 'expired']

function json(req: Request, status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    headers: { ...corsFor(req), 'Content-Type': 'application/json' },
    status
  })
}

serve(async (req) => {
  const rejected = rejectUnknownOrigin(req)
  if (rejected) return rejected
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsFor(req) })
  }
  if (req.method !== 'POST') {
    return json(req, 405, { error: 'Method not allowed' })
  }

  try {
    // --- AUTH: user identity comes from their JWT, never the body. (C2/C4)
    const authHeader = req.headers.get('Authorization') || ''
    const token = authHeader.replace('Bearer ', '').trim()
    if (!token) {
      await logDenial(null, 'initiate-payment', 'unauthenticated')
      return json(req, 401, { error: 'Authentication required' })
    }

    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    )
    const { data: userData, error: authError } = await admin.auth.getUser(token)
    if (authError || !userData?.user) {
      await logDenial(null, 'initiate-payment', 'invalid_session')
      return json(req, 401, { error: 'Invalid session' })
    }
    const userId = userData.user.id

    // --- INPUT: phone + purpose + optional recipient. Prices are
    //     server constants; recipient is looked up server-side. (C2)
    const rawBody = await readBodyText(req)
    if (!rawBody.ok) return json(req, 413, { error: 'Request too large' })
    const { phone: rawPhone, purpose: rawPurpose, recipientId: rawRecipient } = JSON.parse(rawBody.text)
    const purpose = String(rawPurpose || '')
    // Section 2 is free: refuse the purchase explicitly, with a message the
    // client can show. Old section2 intents are still settled by
    // payment-callback; this only stops NEW ones being created.
    if (purpose === 'section2') {
      return json(req, 400, {
        error: 'Section 2 is free — there is nothing to pay for. Contact details are unlocked with Connect.'
      })
    }
    if (!PRICES[purpose]) {
      return json(req, 400, { error: 'Unknown payment purpose' })
    }

    // Fail closed before creating an intent if Daraja is not configured:
    // an unconfigured deployment must not record dead payment attempts.
    const missingConfig = [
      ['MPESA_CONSUMER_KEY', Deno.env.get('MPESA_CONSUMER_KEY')],
      ['MPESA_CONSUMER_SECRET', Deno.env.get('MPESA_CONSUMER_SECRET')],
      ['MPESA_SHORTCODE', Deno.env.get('MPESA_SHORTCODE')],
      ['MPESA_PASSKEY', Deno.env.get('MPESA_PASSKEY')],
      ['MPESA_CALLBACK_URL', Deno.env.get('MPESA_CALLBACK_URL')]
    ].filter(([, value]) => !value).map(([name]) => name)
    if (missingConfig.length > 0) {
      console.error('M-Pesa is not configured for this project', { missing: missingConfig })
      return json(req, 503, {
        error: 'Payment is temporarily unavailable. Please try again later.'
      })
    }

    const phone = String(rawPhone || '').replace(/[\s-]/g, '')
    if (!KENYAN_PHONE.test(phone)) {
      return json(req, 400, { error: 'Enter a valid Kenyan phone number e.g. 0712345678' })
    }
    const msisdn = phone.startsWith('0') ? `254${phone.slice(1)}` : phone.replace(/^\+/, '')

    // --- CONNECT PURPOSES: validate the recipient is a real profile.
    //     Every remaining purpose is a Connect or Force Connect purchase,
    //     so a recipient is always required.
    let recipientId: string | null = null
    if (!rawRecipient || typeof rawRecipient !== 'string') {
      return json(req, 400, { error: 'Missing recipient' })
    }
    const { data: recipient } = await admin
      .from('users')
      .select('id')
      .eq('id', rawRecipient)
      .maybeSingle()
    if (!recipient) {
      return json(req, 400, { error: 'Recipient not found' })
    }
    recipientId = recipient.id

    if (recipientId === userId) {
      return json(req, 400, { error: 'Cannot connect with yourself' })
    }

    // Connect (paid contact unlock): requires an actual pair and no
    // prior unlock. Force Connect must not already exist either.
    if (purpose !== 'force_connect') {
      const { data: paired } = await admin.rpc('users_are_paired', {
        a: userId, b: recipientId
      })
      if (!paired) {
        return json(req, 400, { error: 'You are not matched with this user' })
      }
      const { data: existing } = await admin
        .from('connect_unlocks')
        .select('id')
        .eq('buyer_id', userId)
        .eq('seller_id', recipientId)
        .maybeSingle()
      if (existing) {
        return json(req, 400, { error: 'Contact details already unlocked' })
      }
    } else {
      const { data: existingMatch } = await admin
        .from('matches')
        .select('id')
        .or(`and(user_a_id.eq.${userId},user_b_id.eq.${recipientId}),and(user_a_id.eq.${recipientId},user_b_id.eq.${userId})`)
        .maybeSingle()
      if (existingMatch) {
        return json(req, 400, { error: 'You are already matched with this user' })
      }
    }

    // --- D2: one unresolved payment per purchase.
    //
    //     Two layers, and the second one is the guarantee:
    //       (a) this pre-check, so the buyer gets a clear message instead
    //           of a constraint violation;
    //       (b) payment_intents_unresolved_purchase_uidx, a partial unique
    //           index, which makes the invariant hold even when two
    //           requests race past (a).
    //
    //     'expired' is included on purpose: local expiry is not evidence
    //     that the provider did not collect, so it does not release the
    //     restriction. Only a verified success, a provider-reported failure,
    //     or payment-callback's evidence-backed release do.
    //
    //     The purchase is identified by the database's own definition
    //     (payment_intent_purchase_key), so Tier 1 and Tier 2 — which buy
    //     the same connect_unlocks row — count as one purchase.
    const { data: purchaseKey, error: keyError } = await admin.rpc('payment_intent_purchase_key', {
      p_purpose: purpose, p_user_id: userId, p_recipient_user_id: recipientId
    })
    if (keyError) {
      // The invariant index is the real guard, so a missing helper does not
      // fail open on a migrated database — but say so loudly.
      console.error('Purchase key unavailable — relying on the unique index alone', {
        user: userId, purpose, error: keyError.message
      })
    } else if (purchaseKey) {
      const { data: unresolved } = await admin
        .from('payment_intents')
        .select('id, status, created_at')
        .eq('user_id', userId)
        .eq('purchase_key', purchaseKey)
        .in('status', UNRESOLVED_STATUSES)
        .limit(1)
        .maybeSingle()
      if (unresolved) {
        return json(req, 409, {
          error: 'A payment for this purchase is still being confirmed. Do not pay again — we will not charge you twice; check your M-Pesa messages and come back to this screen.',
          paymentState: 'unresolved',
          intentId: unresolved.id
        })
      }
    }

    // --- RATE LIMIT: rolling window counted from payment_intents. (C4)
    const since = new Date(Date.now() - WINDOW_MINUTES * 60_000).toISOString()
    const { count } = await admin
      .from('payment_intents')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .gte('created_at', since)
    if ((count ?? 0) >= MAX_PUSHES_PER_WINDOW) {
      return json(req, 429, { error: 'Too many payment attempts. Please try again later.' })
    }

    // --- CALLBACK BINDING: a per-intent secret (server-generated random)
    //     appended to the CallBackURL. The callback handler requires it to
    //     match before trusting anything in the payload — forged or replayed
    //     callbacks without it are rejected. (R1)
    //
    //     It is generated BEFORE the row exists and written in the same
    //     INSERT as everything else. Previously it was stored only after
    //     Daraja returned a CheckoutRequestID, so a push that Daraja accepted
    //     but whose response we never read left an intent that no genuine
    //     callback could ever authenticate — the money was taken and the
    //     unlock was impossible. The key must exist before the request is
    //     submitted; nothing about authentication may depend on reading a
    //     successful HTTP response.
    const callbackKey = crypto.randomUUID()

    // --- PAYMENT INTENT: binds user + phone + SERVER-side price +
    //     purpose + recipient + callback key. The callback consumes this
    //     row; nothing unlocks without one.
    const { data: intent, error: intentError } = await admin
      .from('payment_intents')
      .insert({
        user_id: userId,
        phone: msisdn,
        amount: PRICES[purpose],
        status: 'pending',
        purpose,
        recipient_user_id: recipientId,
        callback_key: callbackKey,
        submission_state: 'not_submitted'
      })
      .select('id')
      .single()
    if (intentError) {
      // 23505 from payment_intents_unresolved_purchase_uidx means a
      // concurrent request won the race between the check above and here.
      // Same answer as (a): do not create a second payable intent.
      if (String(intentError.code) === '23505') {
        return json(req, 409, {
          error: 'A payment for this purchase is still being confirmed. Do not pay again — we will not charge you twice; check your M-Pesa messages and come back to this screen.',
          paymentState: 'unresolved'
        })
      }
      throw intentError
    }

    // --- M-PESA STK PUSH
    const consumerKey = Deno.env.get('MPESA_CONSUMER_KEY')
    const consumerSecret = Deno.env.get('MPESA_CONSUMER_SECRET')
    const shortcode = Deno.env.get('MPESA_SHORTCODE')
    const passkey = Deno.env.get('MPESA_PASSKEY')
    const callbackUrl = Deno.env.get('MPESA_CALLBACK_URL')

    const descriptions: Record<string, string> = {
      force_connect: 'Force Connect',
      connect_tier1: 'Connect Tier 1',
      connect_tier2: 'Connect Tier 2'
    }

    /**
     * Record what we know about the provider submission.
     *
     * Four facts, deliberately distinguishable — the rest of this function
     * and the callback both act on the difference:
     *   rejected   Daraja said no. Definitive: no money moved, and the
     *              purchase is free to be paid for again.
     *   ambiguous  The request may have reached Daraja (timeout, dropped
     *              connection, unreadable body). NOT a failure: the block
     *              must stay, and the callback or a reconciliation releases
     *              it later.
     *   acknowledged  Daraja returned a CheckoutRequestID.
     */
    async function markSubmission(patch: Record<string, unknown>): Promise<string | null> {
      const { error } = await admin
        .from('payment_intents')
        .update(patch)
        .eq('id', intent!.id)
      if (error) {
        console.error('Submission state write failed', { intent: intent!.id, patch, error: error.message })
        return error.message
      }
      return null
    }

    // --- ACCESS TOKEN. A failure here is the one submission failure that is
    //     provably BEFORE anything reached Daraja's STK endpoint: we are still
    //     asking for permission to call it.
    let accessToken: string | null = null
    try {
      const auth = btoa(`${consumerKey}:${consumerSecret}`)
      const tokenRes = await fetch(
        `${MPESA_ENV}/oauth/v1/generate?grant_type=client_credentials`,
        { headers: { Authorization: `Basic ${auth}` }, signal: AbortSignal.timeout(10000) }
      )
      if (tokenRes.ok) {
        const tokenData = await tokenRes.json().catch(() => ({}))
        accessToken = tokenData?.access_token || null
      }
    } catch (e) {
      console.error('Daraja token request failed', e)
    }
    if (!accessToken) {
      // WP2-05: 'not_submitted', not 'rejected'. We never obtained permission
      // to call the STK endpoint, so this is a locally provable fact about our
      // own request — it is not a provider statement, and the enumerated value
      // that means "the row exists, the request has not gone out" is exactly
      // this one. `rejected` is reserved for a provider refusal.
      await markSubmission({
        status: 'failed',
        submission_state: 'not_submitted',
        status_reason: 'Daraja access token unavailable — no STK request was submitted',
        settled_at: new Date().toISOString()
      })
      return json(req, 503, {
        error: 'Payment could not be started. Nothing was charged — please try again.'
      })
    }

    const timestamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14)
    const password = btoa(`${shortcode}${passkey}${timestamp}`)
    const callbackForIntent =
      `${callbackUrl}${callbackUrl?.includes('?') ? '&' : '?'}intent=${intent.id}&ck=${callbackKey}`

    // --- SUBMIT. Everything from here can go wrong AFTER Daraja has the
    //     request, so the HTTP status is captured and the outcome is classified
    //     by stk.ts: only a 2xx carrying a CheckoutRequestID is an
    //     acknowledgement, and NO response can ever be read as "no payment
    //     happened" until an evidence-backed rejection rule exists.
    let stkResponse: StkResponse = { httpStatus: null, body: null, transportError: null }
    try {
      const stkRes = await fetch(
        `${MPESA_ENV}/mpesa/stkpush/v1/processrequest`,
        {
          signal: AbortSignal.timeout(15000),
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            BusinessShortCode: shortcode,
            Password: password,
            Timestamp: timestamp,
            TransactionType: 'CustomerPayBillOnline',
            Amount: PRICES[purpose],
            PartyA: msisdn,
            PartyB: shortcode,
            PhoneNumber: msisdn,
            CallBackURL: callbackForIntent,
            AccountReference: 'MingleMate',
            TransactionDesc: descriptions[purpose]
          })
        }
      )
      stkResponse = {
        httpStatus: stkRes.status,
        body: await stkRes.json().catch(() => null),
        transportError: null
      }
    } catch (e) {
      stkResponse = {
        httpStatus: null,
        body: null,
        transportError: e instanceof Error ? e.message : String(e)
      }
    }

    const outcome = classifyStkResponse(stkResponse)

    if (outcome.kind === 'acknowledged') {
      // Daraja accepted the push and will call us back.
      const wrote = await markSubmission({
        status: 'submitted',
        submission_state: 'acknowledged',
        checkout_request_id: outcome.checkoutId,
        provider_ack_at: new Date().toISOString()
      })
      if (wrote) {
        // The push DID go out, so the buyer must still be told to approve it —
        // but the row must not be left claiming "never submitted" when the
        // provider acknowledged it. The checkout id is a uniqueness detail;
        // the acknowledgement is the fact.
        await markSubmission({
          status: 'submitted',
          submission_state: 'acknowledged',
          provider_ack_at: new Date().toISOString(),
          status_reason: `checkout id not recorded: ${wrote}`
        })
      }
      const body = (stkResponse.body ?? {}) as Record<string, unknown>
      return json(req, 200, { ...body, amount: PRICES[purpose] })
    }

    if (outcome.kind === 'rejected') {
      // Unreachable while DEFINITIVE_NON_PROCESSING_CODES is empty; kept so an
      // approved, evidence-backed rule needs no restructuring here.
      await markSubmission({
        status: 'failed',
        submission_state: 'rejected',
        status_reason: describeOutcome(outcome),
        settled_at: new Date().toISOString()
      })
      return json(req, 200, {
        ...(stkResponse.body ?? {}),
        amount: PRICES[purpose],
        error: outcome.message
      })
    }

    // --- AMBIGUOUS. The outcome is unknown, which is a real state, not a
    //     failure: the intent stays 'submitted' and keeps blocking a
    //     replacement until a genuine callback settles it or an operator
    //     releases it with evidence. The callback key was persisted before the
    //     request went out, so a push that did land can still authenticate.
    console.error('STK submission outcome unknown — leaving the intent unresolved', {
      intent: intent.id,
      reason: outcome.reason
    })
    await markSubmission({
      status: 'submitted',
      submission_state: 'ambiguous',
      status_reason: `STK submission ${describeOutcome(outcome)}`
    })
    return json(req, 202, {
      unresolved: true,
      error: 'We could not confirm the request with M-Pesa. Do not pay again yet — if the prompt reaches your phone, approve it; we will confirm the payment automatically.',
      amount: PRICES[purpose]
    })

  } catch (error) {
    console.error('initiate-payment failed', error)
    await reportException('initiate-payment', error)
    return json(req, 500, { error: 'Something went wrong. Please try again.' })
  }
})
