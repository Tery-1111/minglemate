import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../supabaseClient'
import { BrandLogo } from '../components/BrandLogo'
import { signPhotoUrl } from '../lib/photoUrls'
import { classifyKind, FAILURE_KIND } from '../lib/retrieval'
import './MatchCelebration.css'

// MATCH CELEBRATION — emotional LEVEL 3 (peak): calm → anticipation →
// reveal → peak → continue (spec §13). The sequence is:
//   1. "Match detected" — quiet heart mark, no names yet (anticipation)
//   2. The two identity cards fade/rise in, one after the other (reveal)
//   3. "It's a Match!" title stamps in with the tier labels (peak)
//   4. Continue → Matches
// Everything is also readable without animation (prefers-reduced-motion
// collapses the sequence; all text states are real DOM, not motion-only).
//
// RETRIEVAL STATES (B2). Data validity and the reveal animation are
// separate things, so the screen holds four data phases and one
// animation beat:
//
//   phase 'loading'  — data still being retrieved/hydrated
//         'ready'    — at least one eligible partner is presentable
//         'empty'    — the read SUCCEEDED and there is nothing to show
//         'failed'   — a required read failed (never shown as "no match")
//   beat  'detecting' → 'revealing' (900 ms) → 'matched' (2,200 ms)
//
// A failed read is not an empty result, and an unreachable or blocked
// partner is not evidence that no match was allocated.
export default function MatchCelebration() {
  const navigate = useNavigate()
  const [partners, setPartners] = useState([])
  // 'none'          — the allocation row had no partner ids (genuine empty)
  // 'unavailable'   — partners were allocated but none may be shown
  const [emptyReason, setEmptyReason] = useState('none')
  const [unavailableCount, setUnavailableCount] = useState(0)
  const [phase, setPhase] = useState('loading')
  const [failure, setFailure] = useState(null)
  // Celebration beats: 'detecting' → 'revealing' → 'matched'
  const [beat, setBeat] = useState('detecting')
  // Bumped on every load so a retry starts a fresh reveal.
  const [attempt, setAttempt] = useState(0)

  const loadAttempt = useRef(0)
  const aliveRef = useRef(true)
  // What the reveal is acknowledging: { userId, weekId }. Set only when
  // the data is READY, written only when the reveal completes.
  const presentedRef = useRef(null)
  const acknowledgedRef = useRef(false)

  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ANTICIPATION: a short, fixed build — never a loader pretending to
  // work, just a deliberate pause that makes the reveal land. Skipped
  // under reduced motion via the CSS (animation durations collapse).
  // Timers exist only while data is READY, are cleared on retry and on
  // unmount, and never acknowledge an incomplete reveal.
  useEffect(() => {
    if (phase !== 'ready' || partners.length === 0) return
    const t1 = setTimeout(() => setBeat('revealing'), 900)
    const t2 = setTimeout(() => {
      setBeat('matched')
      const presented = presentedRef.current
      if (presented && !acknowledgedRef.current) {
        acknowledgedRef.current = true
        acknowledgeCelebration(presented.userId, presented.weekId)
      }
    }, 2200)
    return () => { clearTimeout(t1); clearTimeout(t2) }
  }, [phase, attempt, partners.length])

  function getWeekId() {
    const now = new Date()
    const start = new Date(now.getFullYear(), 0, 1)
    const week = Math.ceil(((now - start) / 86400000 + start.getDay() + 1) / 7)
    return `${now.getFullYear()}-W${week}`
  }

  async function load() {
    const attemptId = ++loadAttempt.current
    const isCurrent = () => aliveRef.current && attemptId === loadAttempt.current

    setPhase('loading')
    setFailure(null)
    setPartners([])
    setUnavailableCount(0)
    setEmptyReason('none')
    setBeat('detecting')
    setAttempt(attemptId)
    presentedRef.current = null
    acknowledgedRef.current = false

    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession()
      if (!isCurrent()) return
      if (sessionError) {
        setFailure(celebrationFailure(sessionError))
        setPhase('failed')
        return
      }
      const session = sessionData?.session ?? null
      if (!session) { navigate('/'); return }

      // A session without a usable user identity cannot address any
      // user-specific row. It is a controlled authentication failure —
      // never an empty result, and no query below may run with a null id.
      const userId = validUserId(session.user?.id) ? session.user.id : null
      if (!userId) {
        setFailure(missingIdentityFailure())
        setPhase('failed')
        return
      }

      const weekId = getWeekId()

      const { data: row, error: rowError } = await supabase
        .from('match_history')
        .select('tier1_match_id, tier2_match_id')
        .eq('user_id', userId)
        .eq('week_id', weekId)
        .maybeSingle()
      if (!isCurrent()) return
      // A returned error carries no evidence about allocation: FAILED.
      if (rowError) {
        setFailure(celebrationFailure(rowError))
        setPhase('failed')
        return
      }

      // Only the ids this row actually carries, in tier order, without
      // duplicating a single partner across both cards.
      const wanted = []
      if (row?.tier1_match_id) {
        wanted.push({ id: row.tier1_match_id, label: 'Similarity Match', color: 'var(--accent)' })
      }
      if (row?.tier2_match_id && row.tier2_match_id !== row?.tier1_match_id) {
        wanted.push({ id: row.tier2_match_id, label: 'Complementary Match', color: 'var(--champagne)' })
      }

      if (wanted.length === 0) {
        // Successful read, nothing allocated: the legitimate empty state.
        setEmptyReason('none')
        setPhase('empty')
        return
      }

      // REPLAY GUARD. The user and this week's allocation are both known at
      // this point, so the acknowledgement for exactly this user+week can be
      // read. This route is directly reachable, so without this check a week
      // that has already been celebrated could be replayed at will. An
      // acknowledged week is not re-presented: nothing is hydrated, no reveal
      // timer is armed, nothing is written, and the user is sent to the same
      // destination the celebration's own CTA offers.
      if (celebrationAcknowledged(userId, weekId)) {
        navigate('/matches')
        return
      }

      // PARTNER ELIGIBILITY — the same rule Matches.jsx applies: a person
      // the caller has unmatched or blocked is hidden, and if that list
      // cannot be read we show nothing rather than risk exposing them.
      const hidden = await readHiddenPartners(userId)
      if (!isCurrent()) return
      if (!hidden) {
        setFailure({
          kind: FAILURE_KIND.UNKNOWN,
          message: "We couldn't load this week's match. Please try again.",
        })
        setPhase('failed')
        return
      }

      const visible = wanted.filter(candidate => !hidden.has(candidate.id))
      if (visible.length === 0) {
        // Allocated, but not presentable. Not "no matches this week".
        setEmptyReason('unavailable')
        setPhase('empty')
        return
      }

      const next = []
      let unavailable = 0
      for (const candidate of visible) {
        const person = await hydrate(candidate.id)
        if (!isCurrent()) return
        if (person) next.push({ ...candidate, person })
        else unavailable += 1
      }

      if (next.length === 0) {
        // The allocation exists but no partner could be prepared. Say so
        // instead of claiming there were no matches.
        setFailure({
          kind: FAILURE_KIND.UNKNOWN,
          message: "We couldn't load your match details. Please try again.",
        })
        setPhase('failed')
        return
      }

      setUnavailableCount(unavailable)
      setPartners(next)
      presentedRef.current = { userId, weekId }
      setPhase('ready')
    } catch (err) {
      if (!isCurrent()) return
      // A thrown error never leaves the screen on the anticipation beat.
      setFailure(celebrationFailure(err))
      setPhase('failed')
    }
  }

  // Unmatched (either direction) + blocked (either direction), read with
  // the same shape as Matches.jsx. Returns null when the answer is
  // unknown, so the caller can fail closed.
  async function readHiddenPartners(userId) {
    try {
      const { data: endedRows, error: endedError } = await supabase
        .from('conversations')
        .select('user_a_id, user_b_id')
        .eq('status', 'unmatched')
        .or(`user_a_id.eq.${userId},user_b_id.eq.${userId}`)
      const { data: blockedRows, error: blockedError } = await supabase
        .from('user_blocks')
        .select('blocker_id, blocked_id')
        .or(`blocker_id.eq.${userId},blocked_id.eq.${userId}`)
      if (endedError || blockedError) return null
      return new Set([
        ...(endedRows || []).map(r => (r.user_a_id === userId ? r.user_b_id : r.user_a_id)),
        ...(blockedRows || []).map(r => (r.blocker_id === userId ? r.blocked_id : r.blocker_id)),
      ])
    } catch {
      return null
    }
  }

  // One partner: profile (required) + facial photo (optional). A missing
  // or unsignable photo degrades to the silhouette; a missing profile
  // makes the partner unavailable, never "no match".
  async function hydrate(id) {
    try {
      const { data: u, error: profileError } = await supabase
        .from('profiles_public')
        .select('id, full_name, age')
        .eq('id', id)
        .single()
      if (profileError || !u) return null

      let face = null
      try {
        const { data: photos, error: photoError } = await supabase
          .from('photos')
          .select('photo_url, photo_type')
          .eq('user_id', id)
          .order('display_order')
        if (!photoError) {
          const facial = (photos || []).find(p => p.photo_type === 'facial')
          if (facial?.photo_url) face = await signPhotoUrl(facial.photo_url)
        }
      } catch {
        // Photo trouble is a fallback, never a failure of the celebration.
        face = null
      }

      return { ...u, face }
    } catch {
      return null
    }
  }

  const goToMatches = () => navigate('/matches')
  const escape = (
    <button type="button" onClick={goToMatches} style={styles.escape}>
      Go to Matches
    </button>
  )

  if (phase === 'loading') {
    // Beat 0: match detected — the quiet inhale before the reveal.
    return (
      <div className="celebration-page">
        <div className="celebration-card celebration-anticipate" role="status" aria-busy="true">
          <BrandLogo variant="3d" className="brand-logo--hero" />
          <svg className="celebration-heart" viewBox="0 0 24 24" width="52" height="52" fill="var(--champagne)" aria-hidden="true">
            <path d="M12 21c-5.6-3.8-9-7-9-10.8C3 7.3 5.2 5 8 5c1.6 0 3.1.8 4 2 .9-1.2 2.4-2 4-2 2.8 0 5 2.3 5 5.2 0 3.8-3.4 7-9 10.8z" />
          </svg>
          <h1 className="celebration-title">Match detected</h1>
          <p className="celebration-sub">The algorithm found your weekly connections…</p>
          {escape}
        </div>
      </div>
    )
  }

  if (phase === 'failed') {
    return (
      <div className="celebration-page">
        <div className="celebration-card">
          <BrandLogo variant="3d" className="brand-logo--hero" />
          <svg className="celebration-heart" viewBox="0 0 24 24" width="52" height="52" fill="var(--champagne)" aria-hidden="true">
            <path d="M12 21c-5.6-3.8-9-7-9-10.8C3 7.3 5.2 5 8 5c1.6 0 3.1.8 4 2 .9-1.2 2.4-2 4-2 2.8 0 5 2.3 5 5.2 0 3.8-3.4 7-9 10.8z" />
          </svg>
          <h1 className="celebration-title">We couldn&apos;t show your match</h1>
          <p className="celebration-sub" role="alert">{failure?.message}</p>
          <button className="celebration-btn" type="button" onClick={() => load()}>
            Try again
          </button>
          {escape}
        </div>
      </div>
    )
  }

  if (phase === 'empty') {
    // EMPTY uses the APPROVED presentation, unchanged: the same heart,
    // title, subtitle, note and CTA the committed implementation rendered
    // once the reveal reached its peak with nothing to present. Only the
    // note text differs, and only for the one case the approved copy
    // cannot truthfully describe (partners allocated but not presentable).
    return (
      <div className="celebration-page">
        <div className="celebration-card">
          <BrandLogo variant="3d" className="brand-logo--hero" />
          <svg className="celebration-heart celebration-heart-peak" viewBox="0 0 24 24" width="52" height="52" fill="var(--champagne)" aria-hidden="true">
            <path d="M12 21c-5.6-3.8-9-7-9-10.8C3 7.3 5.2 5 8 5c1.6 0 3.1.8 4 2 .9-1.2 2.4-2 4-2 2.8 0 5 2.3 5 5.2 0 3.8-3.4 7-9 10.8z" />
          </svg>
          <h1 className="celebration-title stamp-in">
            {"It's a Match!"}
          </h1>
          <p className="celebration-sub" role="status">
            {'Your weekly connections are ready.'}
          </p>
          <div className="celebration-cards">
            <p className="celebration-none rise-in">
              {emptyReason === 'unavailable'
                ? "This week's match is no longer available."
                : 'No matches this week yet.'}
            </p>
          </div>
          <button className="celebration-btn stamp-in" type="button" onClick={goToMatches}>
            See My Matches →
          </button>
          {/* Recovery from EMPTY: the same single loader, so it inherits
              the request generation, the stale-response check and the
              acknowledgement rules (nothing is acknowledged here, and a
              successful retry only acknowledges after its own reveal). */}
          <button type="button" onClick={() => load()} style={styles.escape}>
            Try again
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="celebration-page">
      <div className="celebration-card">
        <BrandLogo variant="3d" className="brand-logo--hero" />
        <svg className={`celebration-heart${beat === 'matched' ? ' celebration-heart-peak' : ''}`} viewBox="0 0 24 24" width="52" height="52" fill="var(--champagne)" aria-hidden="true">
          <path d="M12 21c-5.6-3.8-9-7-9-10.8C3 7.3 5.2 5 8 5c1.6 0 3.1.8 4 2 .9-1.2 2.4-2 4-2 2.8 0 5 2.3 5 5.2 0 3.8-3.4 7-9 10.8z" />
        </svg>
        <h1 key={beat} className={`celebration-title ${beat === 'matched' ? 'stamp-in' : 's1-question-enter'}`}>
          {beat === 'matched' ? "It's a Match!" : 'Match detected'}
        </h1>
        <p className="celebration-sub" role="status">
          {beat === 'matched'
            ? 'Your weekly connections are ready.'
            : 'The algorithm found your weekly connections…'}
        </p>

        {/* Beat timing drives the reveal: identities rise in one after
            the other; before 'revealing' they exist in the DOM with
            aria-hidden so screen readers meet them at the same moment
            the title peaks. */}
        <div className="celebration-cards" aria-busy={beat !== 'matched'}>
          {partners.map((c, i) => (
            <div
              key={c.person.id}
              className={`celebration-person rise-in${beat === 'matched' ? ' celebration-peak' : ' celebration-reveal'}`}
              style={{ animationDelay: beat === 'matched' ? `${i * 120}ms` : `${600 + i * 500}ms` }}
              aria-hidden={beat !== 'matched' ? true : undefined}
            >
              {c.person.face ? (
                <img src={c.person.face} alt={c.person.full_name} className="celebration-photo" />
              ) : (
                <div className="celebration-photo celebration-photo-empty" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                    <circle cx="12" cy="8" r="4" />
                    <path d="M4.5 20.5c1.2-3.5 4-5.5 7.5-5.5s6.3 2 7.5 5.5" />
                  </svg>
                </div>
              )}
              <div className="celebration-person-name">{c.person.full_name}, {c.person.age}</div>
              <div className="celebration-tier" style={{ color: c.color }}>{c.label}</div>
            </div>
          ))}
        </div>

        {unavailableCount > 0 && (
          <p className="celebration-none" role="status" style={styles.note}>
            One of this week&apos;s matches couldn&apos;t be shown.
          </p>
        )}

        {beat === 'matched' ? (
          <button className="celebration-btn stamp-in" onClick={goToMatches}>
            See My Matches →
          </button>
        ) : (
          escape
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------
// ACKNOWLEDGEMENT KEY (shared contract with Home)
// ---------------------------------------------------------------
// Identical format to Home.jsx's celebrationKey — one entry per user AND
// week. Home reads it; this component is the only writer, and it writes
// it only once the reveal has completed with at least one partner shown.
const CELEBRATION_KEY_PREFIX = 'mm.celebrated.v1'

function celebrationKey(userId, weekId) {
  return `${CELEBRATION_KEY_PREFIX}:${userId}:${weekId}`
}

function acknowledgeCelebration(userId, weekId) {
  if (!userId || !weekId) return false
  try {
    window.sessionStorage.setItem(celebrationKey(userId, weekId), '1')
    return true
  } catch {
    return false
  }
}

// Read side of the same key: "this user has already been shown this week".
// Storage being unavailable reads as "not acknowledged", which keeps the
// first-time flow working rather than blocking it.
function celebrationAcknowledged(userId, weekId) {
  if (!userId || !weekId) return false
  try {
    return window.sessionStorage.getItem(celebrationKey(userId, weekId)) !== null
  } catch {
    return false
  }
}

// A session that exists but carries no usable user id: treated exactly
// like an expired session, and classified through the shared classifier
// (a synthetic 401 — it is never rendered or logged) so the copy stays in
// one place.
function missingIdentityFailure() {
  return celebrationFailure({ status: 401, message: 'session missing an identity' })
}

// An id we can safely address rows by: a non-empty string.
function validUserId(value) {
  return typeof value === 'string' && value.trim() !== ''
}

// ---------------------------------------------------------------
// User-facing copy for a failed retrieval (B0 classification, local copy)
// ---------------------------------------------------------------
function celebrationFailure(error) {
  const kind = classifyKind(error) || FAILURE_KIND.UNKNOWN
  let message

  switch (kind) {
    case FAILURE_KIND.AUTH:
      message = 'Your session may have expired. Please sign in again.'
      break
    case FAILURE_KIND.FORBIDDEN:
      message = "We couldn't show this match. Please contact support if you think this is an error."
      break
    case FAILURE_KIND.NETWORK:
      message = "We couldn't load your match. Check your connection and try again."
      break
    default:
      message = "We couldn't load your match. Please try again."
  }

  return { kind, message }
}

const styles = {
  escape: {
    display: 'block',
    margin: '16px auto 0',
    background: 'transparent',
    color: 'var(--text-secondary)',
    border: '1px solid var(--border-strong)',
    borderRadius: 10,
    padding: '10px 20px',
    fontSize: 14,
    fontWeight: 600,
    cursor: 'pointer',
  },
  note: {
    color: 'var(--text-muted)',
    fontSize: 13,
    margin: '0 0 16px',
  },
}
