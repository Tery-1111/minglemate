import { useState, useEffect, useCallback } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../supabaseClient'
import { signPhotoUrl } from '../lib/photoUrls'
import './Payment.css'

// CONNECT PAYMENT: one screen serving every paid action. The
// SERVER decides the price — this copy is display-only.
// Section 2 is deliberately absent: it is free (D1/D5), so there is no
// purchase to offer. Only Connect and Force Connect remain.
const PURPOSES = {
  force_connect: { title: 'Force Connect', sub: 'Creates your Qrashe match instantly after payment.', price: 'KSh 80', what: 'They are notified and a Qrashe match is created. Their chosen contact details are revealed to you. They cannot decline.', back: '/discover', eyebrow: 'Force Connect' },
  connect_tier1: { title: 'Connect — Tier 1', sub: 'See how to reach them, on their terms.', price: 'KSh 70', what: 'Their chosen contact details are revealed in your conversation.', back: '/matches', eyebrow: 'Connect · Tier 1' },
  connect_tier2: { title: 'Connect — Tier 2', sub: 'See how to reach them, on their terms.', price: 'KSh 50', what: 'Their chosen contact details are revealed in your conversation.', back: '/matches', eyebrow: 'Connect · Tier 2' },
}

// PAYMENT STATES, and why the screen no longer guesses them.
//
// The old screen inferred "paid" from the entitlement tables it happens to be
// able to read (a connect_unlocks row, a matches row). That is a different
// question from "what happened to my payment", and it cannot express any of:
// the request never left, M-Pesa has not answered, the answer was lost, the
// payment failed, or the money was collected for something already owned.
//
// So the server answers it: public.my_payment_status(purpose, recipient) —
// authenticated, buyer-only, no callback key, no phone, no other buyer's rows.
// Its verdict maps onto these phases, and the mapping is the whole point:
//
//   awaiting   M-Pesa has the request and we are waiting for its answer.
//   unresolved  WE DO NOT KNOW. A lost response or a closed local window is
//               not a failure and is never shown as one; the payment may
//               still have been collected.
//   success    settled, and it is what bought the entitlement.
//   review     settled, and the buyer already owned what it bought — flagged
//               for manual refund consideration, never auto-refunded.
//   failed     the provider said no. The only state that says "not paid".
//
// A timer may move the screen between awaiting and unresolved. It may never
// move it to success or failed: those come from the server only.
export default function Payment() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [phone, setPhone] = useState('')
  const [loading, setLoading] = useState(false)
  const [status, setStatus] = useState('')
  const [phase, setPhase] = useState('idle') // idle | pushing | awaiting | unresolved | success | review | failed
  const [error, setError] = useState('')
  const [recipient, setRecipient] = useState(null)
  const [payment, setPayment] = useState(null)

  const purpose = searchParams.get('purpose') || ''
  const recipientId = searchParams.get('recipientId')
  const meta = PURPOSES[purpose] || null

  // Ask the server what happened to this buyer's latest payment for this
  // purchase. Returns 'none' when the buyer has never started one.
  const fetchStatus = useCallback(async () => {
    if (!purpose) return 'none'
    const { data, error: rpcError } = await supabase.rpc('my_payment_status', {
      p_purpose: purpose,
      p_recipient_user_id: recipientId || null
    })
    if (rpcError) return 'error'
    const row = Array.isArray(data) ? data[0] : data
    if (!row) return 'none'
    setPayment(row)
    return row
  }, [purpose, recipientId])

  const applyStatus = useCallback((row) => {
    if (!row || row === 'none' || row === 'error') return
    if (row.payment_state === 'succeeded') {
      if (row.refund_review_required) {
        setStatus(row.late_payment
          ? 'Your payment went through after the request window closed. It has been recorded — the details you paid for are already available.'
          : 'Your payment went through. What it buys was already on your account, so it has been recorded for a refund review.')
        setPhase('review')
      } else if (!row.entitlement_present) {
        // The money is in, but what it unlocks is not there yet. Saying
        // "available" here would be a lie; this is a completion in progress.
        setStatus('Your payment went through. We are still completing what it unlocks — nothing more is needed from you and we keep checking.')
        setPhase('review')
      } else {
        setStatus(purpose === 'force_connect'
          ? 'Force Connect complete — your Qrashe match is ready.'
          : 'Connected — contact details are now available.')
        setPhase('success')
      }
      setLoading(false)
      return
    }
    if (row.payment_state === 'failed') {
      setStatus(row.late_payment
        ? 'The payment did not go through.'
        : 'The payment did not go through. Nothing has been unlocked.')
      setPhase('failed')
      setLoading(false)
      return
    }
    if (row.payment_state === 'unresolved') {
      setStatus('We could not confirm this payment with M-Pesa. Do not pay again — if the M-Pesa prompt reached your phone, approve it; we will confirm it automatically the moment M-Pesa does.')
      setPhase('unresolved')
      setLoading(false)
      return
    }
    // awaiting_confirmation
    setStatus('Waiting for M-Pesa to confirm. Approve the prompt on your phone if it has arrived.')
    setPhase('awaiting')
    setLoading(false)
  }, [purpose])

  useEffect(() => {
    let cancelled = false
    async function start() {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) { navigate('/'); return }
      if (cancelled) return

      // A refresh mid-payment must not look like a fresh visit: ask the
      // server, and restore the truthful state if there is one.
      const row = await fetchStatus()
      if (!cancelled) applyStatus(row)

      // TRUST: show who this payment is about (Connect / Force Connect).
      // Photo is best-effort — RLS may hide it, the name is what matters.
      if (recipientId) {
        const { data: person } = await supabase
          .from('users')
          .select('full_name')
          .eq('id', recipientId)
          .maybeSingle()
        if (person?.full_name) {
          const { data: photo } = await supabase
            .from('photos')
            .select('photo_url')
            .eq('user_id', recipientId)
            .eq('photo_type', 'facial')
            .limit(1)
            .maybeSingle()
          if (!cancelled) {
            setRecipient({ name: person.full_name, photo: await signPhotoUrl(photo?.photo_url) })
          }
        }
      }
    }
    start()
    return () => { cancelled = true }
  }, [navigate, recipientId, fetchStatus, applyStatus])

  // Keep asking while the outcome is still open. The screen leaves these
  // phases only on a server verdict — never on a timer.
  //
  // 'review' means the money is in. That is only worth re-asking while what it
  // buys is still missing; once the entitlement is present the outcome is
  // finished, and a five-second loop would be a poll with no exit.
  const awaitingEntitlement = phase === 'review' && payment?.entitlement_present === false
  useEffect(() => {
    if (phase !== 'awaiting' && phase !== 'unresolved' && !awaitingEntitlement) return
    const tick = setInterval(async () => {
      const row = await fetchStatus()
      if (row && row !== 'none' && row !== 'error') applyStatus(row)
    }, 5000)
    return () => clearInterval(tick)
  }, [phase, awaitingEntitlement, fetchStatus, applyStatus])

  // Route onward once the entitlement is really there.
  useEffect(() => {
    if (phase !== 'success') return
    const target = purpose === 'force_connect' ? '/matches' : `/match/${recipientId}`
    const t = setTimeout(() => navigate(target), 1800)
    return () => clearTimeout(t)
  }, [phase, purpose, recipientId, navigate])

  function formatPhone(raw) {
    const digits = raw.replace(/\D/g, '')
    if (digits.startsWith('0')) return '254' + digits.slice(1)
    if (digits.startsWith('254')) return digits
    if (digits.startsWith('7') || digits.startsWith('1')) return '254' + digits
    return digits
  }

  /** Pull the JSON body out of a failed functions.invoke, whatever shape it came in. */
  async function bodyFromInvokeError(fnError) {
    const response = fnError?.context
    if (response && typeof response.json === 'function') {
      try { return { status: response.status, body: await response.json() } } catch { /* not json */ }
    }
    if (response && typeof response.status === 'number') return { status: response.status, body: null }
    return { status: 0, body: null }
  }

  async function handlePayment() {
    setError('')
    const formatted = formatPhone(phone)

    if (formatted.length !== 12) {
      setError('Enter a valid Kenyan phone number e.g. 0712345678')
      return
    }

    setLoading(true)
    setStatus('Sending payment request to your phone...')
    setPhase('pushing')

    try {
      // C2: the client sends only phone + which product it is buying.
      // Prices, identity, pairing and amounts are enforced server-side.
      const { data, error: fnError } = await supabase.functions.invoke('initiate-payment', {
        body: {
          phone: formatted,
          purpose,
          recipientId: recipientId || undefined
        }
      })

      if (fnError) {
        const { status: httpStatus, body } = await bodyFromInvokeError(fnError)

        // 409: an earlier payment for this purchase is unresolved. This is
        // not a failure and must not offer a retry — paying again is exactly
        // what D2 forbids.
        if (httpStatus === 409 || body?.paymentState === 'unresolved') {
          setStatus(body?.error || 'A payment for this purchase is still being confirmed. Do not pay again — we will confirm it automatically.')
          setPhase('unresolved')
          setLoading(false)
          return
        }
        if (body?.error) {
          setError(body.error)
          setPhase('idle')
          setLoading(false)
          return
        }
        throw fnError
      }

      // The request may have reached M-Pesa without us reading the answer.
      // That is an open question, not a failure.
      if (data?.unresolved) {
        setStatus(data.error || 'We could not confirm the request with M-Pesa. Do not pay again yet — we will confirm it automatically.')
        setPhase('unresolved')
        setLoading(false)
        return
      }

      if (data?.ResponseCode === '0') {
        setStatus('Check your phone and enter your M-Pesa PIN to complete payment.')
        setPhase('awaiting')
        return
      }

      setError(data?.errorMessage || data?.error || 'Payment request failed. Please try again.')
      setPhase('idle')
      setLoading(false)
    } catch {
      // Not being able to reach OUR server says nothing about the payment,
      // so this is unresolved rather than failed and never invites a retry.
      setStatus('We could not reach the payment service. Do not pay again yet — check your M-Pesa messages and come back to this screen.')
      setPhase('unresolved')
      setLoading(false)
    }
  }

  // Section 2 is free (D1/D5): a stale ?purpose=section2 link must not
  // render a purchase screen. All hooks above have already run.
  if (!meta) {
    return (
      <div className="payment-container">
        <div className="payment-card">
          <button className="payment-back" onClick={() => navigate('/matches')}>← Back</button>
          <h2 className="payment-title">Nothing to pay for</h2>
          <p className="payment-subtitle">
            Section 2 and its twenty questions are free. Contact details are
            unlocked with Connect from one of your matches.
          </p>
          <button className="pay-btn" onClick={() => navigate('/section2')}>
            Go to Section 2
          </button>
        </div>
      </div>
    )
  }

  const open = phase === 'pushing' || phase === 'awaiting' || phase === 'unresolved'
  const terminal = phase === 'success' || phase === 'review' || phase === 'failed'

  // ---------- States ----------
  if (open || terminal) {
    return (
      <div className="payment-container">
        <div className="payment-card">
          <button className="payment-back" onClick={() => navigate(meta.back)}>← Back</button>

          {phase === 'pushing' && (
            <div className="pay-state" role="status">
              <div className="pay-pulse" aria-hidden="true"><span /></div>
              <h2 className="pay-state-title">Sending request</h2>
              <p className="pay-state-sub">
                We are asking M-Pesa for <strong>{meta.price}</strong>.
                Keep this screen open — it updates by itself.
              </p>
              <div className="pay-receipt">
                {recipient && (
                  <div className="pay-receipt-row">
                    <span>For</span>
                    <strong>{recipient.name}</strong>
                  </div>
                )}
                <div className="pay-receipt-row">
                  <span>Amount</span>
                  <strong>{meta.price}</strong>
                </div>
                <div className="pay-receipt-row">
                  <span>Paying with</span>
                  <strong>M-Pesa{phone ? ` · ${formatPhone(phone)}` : ''}</strong>
                </div>
              </div>
            </div>
          )}

          {phase === 'awaiting' && (
            <div className="pay-state" role="status">
              <div className="pay-pulse" aria-hidden="true"><span /></div>
              <h2 className="pay-state-title">Check your phone</h2>
              <p className="pay-state-sub">
                We sent an M-Pesa request for <strong>{meta.price}</strong>.
                Enter your PIN to approve it.
              </p>
              {status && <p className="pay-state-note">{status}</p>}
              <div className="pay-receipt">
                {recipient && (
                  <div className="pay-receipt-row">
                    <span>For</span>
                    <strong>{recipient.name}</strong>
                  </div>
                )}
                <div className="pay-receipt-row">
                  <span>Amount</span>
                  <strong>{meta.price}</strong>
                </div>
                <div className="pay-receipt-row">
                  <span>Paying with</span>
                  <strong>M-Pesa{phone ? ` · ${formatPhone(phone)}` : ''}</strong>
                </div>
              </div>
              <p className="pay-note">
                Left this screen by accident? Come back — we confirm with
                M-Pesa directly and won't charge you twice.
              </p>
            </div>
          )}

          {phase === 'unresolved' && (
            <div className="pay-state pay-state-pending" role="status">
              <div className="pay-waiticon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 7v5l3 3" />
                </svg>
              </div>
              <h2 className="pay-state-title">Payment not confirmed yet</h2>
              <p className="pay-state-sub">{status}</p>
              <p className="pay-state-note">
                Your request: <strong>{meta.title}</strong> · {meta.price}.
                This is not a failed payment — it may still complete. We keep
                checking and will update this screen.
              </p>
            </div>
          )}

          {phase === 'success' && (
            <div className="pay-state pay-state-success" role="status">
              <div className="pay-check" aria-hidden="true">✓</div>
              <h2 className="pay-state-title">Payment confirmed</h2>
              <p className="pay-state-sub">{status}</p>
              <p className="pay-state-note">Taking you there…</p>
            </div>
          )}

          {phase === 'review' && (
            <div className="pay-state pay-state-pending" role="status">
              <div className="pay-check" aria-hidden="true">✓</div>
              <h2 className="pay-state-title">Payment received</h2>
              <p className="pay-state-sub">{status}</p>
              <p className="pay-state-note">
                Your request: <strong>{meta.title}</strong> · {meta.price}.
                Nothing more is needed from you — nothing has been charged
                twice and anything owed back is reviewed by our team.
              </p>
              <button className="pay-btn" onClick={() => navigate(meta.back)}>
                Back to Matches
              </button>
            </div>
          )}

          {phase === 'failed' && (
            <div className="pay-state pay-state-failed" role="alert">
              <div className="pay-waiticon pay-failed-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M9 9l6 6M15 9l-6 6" />
                </svg>
              </div>
              <h2 className="pay-state-title">Payment failed</h2>
              <p className="pay-state-sub">{status || 'The payment did not go through. Nothing has been unlocked.'}</p>
              <p className="pay-state-note">
                Your request: <strong>{meta.title}</strong> · {meta.price} — M-Pesa did not complete this payment, so nothing was charged.
              </p>
              <button className="pay-btn" onClick={() => { setPhase('idle'); setStatus(''); setError(''); setPayment(null) }}>
                Try payment again
              </button>
              <button className="pay-cancel-link" onClick={() => navigate(meta.back)}>
                Back to Matches
              </button>
            </div>
          )}
        </div>
      </div>
    )
  }

  // ---------- Default: purchase summary + form ----------
  const alreadyOwned = payment && payment.entitlement_present && payment.payment_state !== 'succeeded'

  return (
    <div className="payment-container">
      <div className="payment-card">
        <button className="payment-back" onClick={() => navigate(meta.back)}>← Back</button>

        <p className="pay-eyebrow">{meta.eyebrow}</p>
        <h2 className="payment-title">{meta.title}</h2>
        <p className="payment-subtitle">{meta.sub}</p>

        {recipient && (
          <div className="pay-recipient">
            {recipient.photo ? (
              <img src={recipient.photo} alt="" className="pay-recipient-photo" />
            ) : (
              <span className="pay-recipient-photo pay-recipient-initial" aria-hidden="true">
                {recipient.name.charAt(0)}
              </span>
            )}
            <div>
              <span className="pay-recipient-name">{recipient.name}</span>
              <span className="pay-recipient-sub">This payment is for your connection with {recipient.name.split(' ')[0]}.</span>
            </div>
          </div>
        )}

        <div className="pay-receipt" aria-label="Purchase summary">
          <div className="pay-receipt-row pay-receipt-total">
            <span>You pay</span>
            <strong className="pay-amount">{meta.price}</strong>
          </div>
          <div className="pay-receipt-row">
            <span>You get</span>
            <strong>{meta.what}</strong>
          </div>
          <div className="pay-receipt-row">
            <span>Charged</span>
            <strong>Once · via M-Pesa</strong>
          </div>
        </div>

        {alreadyOwned && (
          <p className="pay-note">
            Your account already has this — you do not need to pay again.
          </p>
        )}

        <label className="pay-label" htmlFor="pay-phone">M-Pesa phone number</label>
        <input
          id="pay-phone"
          className={`payment-input${error ? ' has-error' : ''}`}
          type="tel"
          inputMode="numeric"
          autoComplete="tel"
          placeholder="0712 345 678"
          value={phone}
          onChange={e => { setPhone(e.target.value); if (error) setError('') }}
          disabled={loading}
        />

        {error && <p className="payment-error" role="alert">{error}</p>}

        <button
          className="pay-btn"
          onClick={handlePayment}
          disabled={loading || !phone}
        >
          {loading ? 'Sending request…' : `Pay ${meta.price} with M-Pesa`}
        </button>

        <p className="pay-note">
          You'll get an M-Pesa prompt — approve it with your PIN. The price is
          set by MingleMate and can't be altered. Payment is verified before
          anything is unlocked.
        </p>
      </div>
    </div>
  )
}
