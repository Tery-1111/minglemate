import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import {
  challengeAccepted,
  decideUnlock,
  intasendApiBase,
} from './verify.js'
import { readBodyText } from '../_shared/readBody.ts'
import { logDenial } from '../_shared/securityEvent.ts'
import { reportException } from '../_shared/sentry.ts'
import { reportException } from '../_shared/sentry.ts'

// IntaSend collection webhook. Production previously ran a deployed-only
// function that trusted the caller and unlocked Section 2 from api_ref.
// This replacement:
//   * refuses the unauthenticated /request-stk sandbox initiation path
//   * checks the IntaSend challenge (webhooks are not HMAC-signed)
//   * looks the invoice up with the secret key before unlocking anything
//   * is idempotent on invoice_id
//
// Required secrets (never hard-code):
//   INTASEND_SECRET_KEY
//   INTASEND_WEBHOOK_CHALLENGE
//   INTASEND_SECTION2_AMOUNT
//   INTASEND_ENV=production|sandbox   (defaults to sandbox)
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
//
// Deploy with JWT verification OFF: IntaSend does not send a Supabase JWT.
//   supabase functions deploy intasend-webhook --no-verify-jwt

const ALLOWED_ORIGINS = [
  'https://minglemate.vercel.app',
  'https://minglemate-ax7f.vercel.app',
  'http://localhost:5173',
  'http://localhost:3000',
]

function corsFor(req: Request) {
  const origin = req.headers.get('Origin') || ''
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    Vary: 'Origin',
  }
  // IntaSend sends no Origin. A browser Origin that is not allow-listed is rejected.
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
      headers: { 'Content-Type': 'application/json', Vary: 'Origin' },
    })
  }
  return null
}

function json(req: Request, status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsFor(req), 'Content-Type': 'application/json' },
  })
}

async function lookupInvoice(invoiceId: string) {
  const secret = Deno.env.get('INTASEND_SECRET_KEY') || ''
  if (!secret) throw new Error('INTASEND_SECRET_KEY is not configured')
  const base = intasendApiBase(Deno.env.get('INTASEND_ENV') || 'sandbox')
  const response = await fetch(`${base}/api/v1/payment/status/`, {
    signal: AbortSignal.timeout(10000),
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${secret}`,
    },
    body: JSON.stringify({ invoice_id: invoiceId }),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error('IntaSend status lookup failed')
  }
  return payload?.invoice ?? null
}

serve(async (req) => {
  const rejected = rejectUnknownOrigin(req)
  if (rejected) return rejected
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsFor(req) })
  }

  try {
    const url = new URL(req.url)

    // The old sandbox STK initiation path trusted body.userId/amount and had
    // no caller check. Current payments go through initiate-payment.
    if (url.pathname.endsWith('/request-stk')) {
      return json(req, 410, { error: 'This initiation path is retired. Use initiate-payment.' })
    }

    if (req.method !== 'POST') {
      return json(req, 405, { error: 'Method not allowed' })
    }

    const expectedChallenge = Deno.env.get('INTASEND_WEBHOOK_CHALLENGE') || ''
    const expectedAmount = Deno.env.get('INTASEND_SECTION2_AMOUNT') || ''
    if (!expectedChallenge || !Deno.env.get('INTASEND_SECRET_KEY') || !expectedAmount) {
      return json(req, 500, { error: 'Webhook is not configured' })
    }

    const rawBody = await readBodyText(req)
    if (!rawBody.ok) return json(req, 413, { error: 'Request too large' })
    let body = null
    try { body = JSON.parse(rawBody.text) } catch { body = null }
    if (!body || typeof body !== 'object') {
      return json(req, 400, { error: 'Invalid payload' })
    }

    if (!challengeAccepted(body.challenge, expectedChallenge)) {
      await logDenial(null, 'intasend-webhook', 'unauthorized')
      return json(req, 401, { error: 'Unauthorized' })
    }

    const invoiceId = String(body.invoice_id || '')
    if (!invoiceId) {
      return json(req, 400, { error: 'invoice_id required' })
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    )

    const { data: existing } = await supabase
      .from('intasend_webhook_events')
      .select('invoice_id, user_id, state')
      .eq('invoice_id', invoiceId)
      .maybeSingle()

    const invoice = await lookupInvoice(invoiceId)
    const decision = decideUnlock({
      invoice,
      expectedAmount,
      existingEvent: existing,
    })

    if (decision.action === 'already_processed') {
      return json(req, 200, { status: 'already_processed' })
    }
    if (decision.action === 'ignore') {
      return json(req, 200, { status: 'ignored', reason: decision.reason })
    }
    if (decision.action !== 'unlock') {
      return json(req, 400, { error: decision.reason || 'rejected' })
    }

    const { data: userRow, error: userReadError } = await supabase
      .from('users')
      .select('id, section2_unlocked')
      .eq('id', decision.userId)
      .maybeSingle()
    if (userReadError) throw userReadError
    if (!userRow) {
      return json(req, 400, { error: 'unknown_user' })
    }

    if (!userRow.section2_unlocked) {
      const { error: updateError } = await supabase
        .from('users')
        .update({ section2_unlocked: true })
        .eq('id', decision.userId)
      if (updateError) throw updateError
    }

    const { error: eventError } = await supabase
      .from('intasend_webhook_events')
      .upsert({
        invoice_id: invoiceId,
        user_id: decision.userId,
        state: 'COMPLETE',
        amount: decision.amount,
      })
    if (eventError) throw eventError

    return json(req, 200, { status: 'processed' })
  } catch (error) {
    console.error('intasend-webhook failed', error)
    await reportException('intasend-webhook', error)
    return json(req, 500, { error: 'Webhook processing failed' })
  }
})
