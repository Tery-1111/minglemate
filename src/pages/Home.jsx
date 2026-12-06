import { saveOneSignalPlayerId } from '../supabaseClient'
import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../supabaseClient'
import { classifyKind, FAILURE_KIND } from '../lib/retrieval'
import BottomNav from '../components/BottomNav'
import './Home.css'
import Matches from './Matches'

// MATCHES tab (primary nav). Shows the weekly Tier 1/2 cards (and
// routes to the Match Celebration once per week) or the questionnaire
// CTA when Section 1 isn't complete yet.
//
// RETRIEVAL STATES (B2). This screen decides which of two surfaces a
// signed-in user sees, so it must never guess. Three things are held
// apart that used to be one nullable value:
//
//   phase       'loading' | 'ready' | 'failed'
//               A failed read is a failure, never an empty profile and
//               never "has not started onboarding".
//   eligibility 'checking' | 'not_eligible' | 'eligible' | 'unknown'
//               The weekly match_history read can fail; when it does,
//               eligibility is UNKNOWN — not "no matches this week".
//               'checking' is a read in progress: it says nothing yet.
//   profile     the caller's own users row, only ever set from a
//               successful read that actually returned a row.
export default function Home() {
  const navigate = useNavigate()
  const [userId, setUserId] = useState(null)
  const [profile, setProfile] = useState(null)
  const [phase, setPhase] = useState('loading')
  const [failure, setFailure] = useState(null)
  const [eligibility, setEligibility] = useState('checking')
  const [signingOut, setSigningOut] = useState(false)
  // Notification preference is three-valued in reality (on / off /
  // unknown). Only an explicit "on" may open the alert subscription, so
  // the initial value is false and only a read row can turn it on.
  const [notificationsEnabled, setNotificationsEnabled] = useState(false)
  // True only once the realtime channel reports SUBSCRIBED; a payload
  // handler that fires while the channel is not subscribed must not be
  // treated as a working subscription.
  const subscribedRef = useRef(false)
  // Request generations: the newest load owns the state, an older
  // response can never overwrite it, and only the newest one navigates.
  const loadAttempt = useRef(0)
  const weeklyAttempt = useRef(0)
  const aliveRef = useRef(true)
  const loadRef = useRef(null)
  // The device-registration write runs once per authenticated user, so a
  // retry cannot repeat it.
  const oneSignalFor = useRef(null)

  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  useEffect(() => {
    loadRef.current = load
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function load() {
    const attempt = ++loadAttempt.current
    const isCurrent = () => aliveRef.current && attempt === loadAttempt.current
    // A new load invalidates any weekly check still in flight.
    weeklyAttempt.current += 1

    setPhase('loading')
    setFailure(null)
    setEligibility('checking')

    try {
      const session = await readSession()
      if (!isCurrent()) return
      if (session.signedOut) { navigate('/'); return }
      if (session.failure) { setFailure(session.failure); setPhase('failed'); return }

      setUserId(session.userId)

      const read = await readProfile(session.userId)
      if (!isCurrent()) return
      if (read.failure) { setFailure(read.failure); setPhase('failed'); return }

      // READY only exists with a real row in hand.
      setProfile(read.profile)
      setNotificationsEnabled(read.profile?.notifications_enabled === true)
      setPhase('ready')

      if (oneSignalFor.current !== session.userId) {
        oneSignalFor.current = session.userId
        saveOneSignalPlayerId(session.userId)
      }

      if (read.profile?.section1_complete === true) {
        await checkWeekly(session.userId)
      }
    } catch (err) {
      if (!isCurrent()) return
      setFailure(homeFailure(err, 'profile'))
      setPhase('failed')
    }
  }

  // Session first, and its error is a failure — not "signed out". The
  // route guard already validated the token, so a read error here is a
  // transport/auth problem and the user is told about it.
  async function readSession() {
    try {
      const { data, error } = await supabase.auth.getSession()
      if (error) return { failure: homeFailure(error, 'session') }
      const session = data?.session ?? null
      if (!session) return { signedOut: true }
      // A session that exists but carries no usable identity cannot
      // address any user-specific row: a controlled authentication
      // failure, never "no profile" and never an onboarding decision.
      if (!validUserId(session.user?.id)) {
        return { failure: homeFailure({ status: 401, message: 'session missing an identity' }, 'session') }
      }
      return { userId: session.user.id }
    } catch (err) {
      return { failure: homeFailure(err, 'session') }
    }
  }

  // Own row. `error` and "zero rows" are separate failures: a missing
  // profile row is a data problem, NOT evidence that Section 1 is
  // incomplete, so it gets its own explicit failure outcome.
  async function readProfile(uid) {
    try {
      const { data, error } = await supabase
        .from('users')
        .select('full_name, profile_status, section1_complete, notifications_enabled')
        .eq('id', uid)
        .single()
      if (error) return { failure: homeFailure(error, 'profile') }
      if (!data) {
        // Explicit zero-row evidence, so the classifier reports
        // NOT_FOUND rather than the ambiguous PGRST116.
        return {
          failure: homeFailure(
            { code: 'PGRST116', message: 'The result contains 0 rows' },
            'profile'
          )
        }
      }
      return { profile: data }
    } catch (err) {
      return { failure: homeFailure(err, 'profile') }
    }
  }

  // Weekly eligibility. A row with no partner ids is a successful
  // NOT_ELIGIBLE (nothing presentable was allocated); a failed read is
  // UNKNOWN and never navigates.
  async function checkWeekly(uid) {
    const attempt = ++weeklyAttempt.current
    const isCurrent = () => aliveRef.current && attempt === weeklyAttempt.current
    setEligibility('checking')

    const weekId = getWeekId()
    let result
    try {
      const { data, error } = await supabase
        .from('match_history')
        .select('tier1_match_id, tier2_match_id')
        .eq('user_id', uid)
        .eq('week_id', weekId)
        .maybeSingle()
      if (error) result = { status: 'unknown' }
      else if (!data) result = { status: 'not_eligible' }
      else {
        const hasPartner = Boolean(data.tier1_match_id || data.tier2_match_id)
        result = { status: hasPartner ? 'eligible' : 'not_eligible' }
      }
    } catch {
      // A thrown read is UNKNOWN too: it carries no database verdict.
      result = { status: 'unknown' }
    }

    if (!isCurrent()) return
    // A failed read becomes UNKNOWN (with a retry); a finished check never
    // stays 'checking'.
    if (result.status === 'unknown') { setEligibility('unknown'); return }
    setEligibility(result.status)
    if (result.status !== 'eligible') return

    // Home only READS the acknowledgement; MatchCelebration owns writing
    // it, and only after the reveal actually completes.
    if (celebrationAcknowledged(uid, weekId)) return
    navigate('/celebration')
  }

  function getWeekId() {
    const now = new Date()
    const start = new Date(now.getFullYear(), 0, 1)
    const week = Math.ceil(((now - start) / 86400000 + start.getDay() + 1) / 7)
    return `${now.getFullYear()}-W${week}`
  }

  // Realtime match alerts. Bound to the preference (explicitly enabled
  // only) and to the channel's real status, so a channel that failed to
  // subscribe never reports itself as working.
  useEffect(() => {
    if (!userId || notificationsEnabled !== true) return

    let channel
    try {
      subscribedRef.current = false
      channel = supabase
        .channel('notifications-channel')
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'notifications',
            filter: `user_id=eq.${userId}`,
          },
          (payload) => {
            if (!subscribedRef.current) return
            alert('New Match Alert: ' + payload?.new?.message)
          }
        )
        .subscribe((status) => {
          subscribedRef.current = status === 'SUBSCRIBED'
          if (status && status !== 'SUBSCRIBED') {
            // Status only: no payload, no identifiers, no error body.
            console.warn('Notification channel not subscribed:', status)
          }
        })
    } catch {
      subscribedRef.current = false
      console.warn('Notification channel could not be opened.')
      return
    }

    return () => {
      subscribedRef.current = false
      try {
        supabase.removeChannel(channel)
      } catch {
        /* the channel is already gone */
      }
    }
  }, [userId, notificationsEnabled])

  async function handleSignOut() {
    if (signingOut) return
    setSigningOut(true)
    try {
      await supabase.auth.signOut()
    } catch {
      /* sign-out errors must not trap the user on this screen */
    }
    clearCelebrationAcknowledgements(userId)
    navigate('/')
  }

  const signOutButton = (
    <button
      className="signout-btn"
      onClick={handleSignOut}
      disabled={signingOut}
      aria-busy={signingOut}
    >
      {signingOut ? 'Signing out…' : 'Sign Out'}
    </button>
  )

  if (phase === 'loading') {
    // Loading is its own state: the onboarding CTA is never shown while
    // the profile is unknown, because "unknown" is not "not started".
    return (
      <div className="home-container">
        <div className="home-header">
          <h1 className="home-logo">MingleMate</h1>
          <div className="home-header-actions">{signOutButton}</div>
        </div>
        <div className="home-content">
          <div className="tab-content-full">
            <div className="matches-page" aria-busy="true">
              <header className="matches-header">
                <h1 className="matches-title display">Matches</h1>
              </header>
              <p className="section-label" role="status">Loading your matches…</p>
              <div className="skeleton match-card-skeleton" aria-hidden="true" />
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (phase === 'failed') {
    return (
      <div className="home-container">
        <div className="home-header">
          <h1 className="home-logo">MingleMate</h1>
          <div className="home-header-actions">{signOutButton}</div>
        </div>
        <div className="home-content">
          <div className="tab-content-full">
            <div className="matches-placeholder" role="alert">
              <div className="brand-roundel">M</div>
              <h2>We couldn&apos;t load your account</h2>
              <p>{failure?.message}</p>
              <button className="start-section1-btn" onClick={() => loadRef.current?.()}>
                Try again
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="home-container">
      <div className="home-header">
        <h1 className="home-logo">MingleMate</h1>
        <div className="home-header-actions">
          {/* Settings lives under Profile (Profile → Settings). */}
          {signOutButton}
        </div>
      </div>

      <div className="home-content">
        <div className="tab-content-full">
          {eligibility === 'unknown' && profile?.section1_complete === true && (
            <div className="matches-placeholder" role="status">
              <p>We couldn&apos;t check whether you have a new match celebration.</p>
              <button
                className="start-section1-btn"
                onClick={() => checkWeekly(userId)}
              >
                Try again
              </button>
            </div>
          )}
          {!profile?.section1_complete ? (
            <div className="matches-placeholder">
              <div className="brand-roundel">M</div>
              <h2>Your matches drop</h2>
              <p>Every Tuesday at 9 PM</p>
              <div className="matches-badge">
                Welcome{profile?.full_name ? `, ${profile.full_name}` : ''}!
              </div>
              <button
                className="start-section1-btn"
                onClick={() => navigate('/section1')}
              >
                Start Your Questions →
              </button>
            </div>
          ) : (
            <Matches />
          )}
        </div>
      </div>

      {!profile?.section1_complete && <BottomNav />}
    </div>
  )
}

// ---------------------------------------------------------------
// ACKNOWLEDGEMENT KEY (shared contract with MatchCelebration)
// ---------------------------------------------------------------
// One sessionStorage entry per authenticated user AND week. The same
// format is built by src/pages/MatchCelebration.jsx; the two are kept
// identical by scripts/wp1-celebration.test.mjs, which imports both
// builders and asserts they agree. Home only READS this key.
const CELEBRATION_KEY_PREFIX = 'mm.celebrated.v1'

function celebrationKey(userId, weekId) {
  return `${CELEBRATION_KEY_PREFIX}:${userId}:${weekId}`
}

function celebrationAcknowledged(userId, weekId) {
  if (!userId || !weekId) return false
  try {
    return window.sessionStorage.getItem(celebrationKey(userId, weekId)) !== null
  } catch {
    return false
  }
}

// Remove only THIS user's acknowledgements; another account's state in
// the same tab is left alone.
function clearCelebrationAcknowledgements(userId) {
  if (!userId) return
  const prefix = `${CELEBRATION_KEY_PREFIX}:${userId}:`
  try {
    const keys = []
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const key = window.sessionStorage.key(i)
      if (key && key.startsWith(prefix)) keys.push(key)
    }
    for (const key of keys) window.sessionStorage.removeItem(key)
  } catch {
    /* storage unavailable: nothing to clean up */
  }
}

// An id we can safely address rows by: a non-empty string. A session
// without one is an authentication failure, not an empty result.
function validUserId(value) {
  return typeof value === 'string' && value.trim() !== ''
}

// ---------------------------------------------------------------
// User-facing copy for a failed retrieval (B0 classification, local copy)
// ---------------------------------------------------------------
const SUBJECT = {
  session: 'your session',
  profile: 'your account',
}

function homeFailure(error, subject = 'profile') {
  const kind = classifyKind(error) || FAILURE_KIND.UNKNOWN
  const what = SUBJECT[subject] || 'your account'
  let message

  switch (kind) {
    case FAILURE_KIND.AUTH:
      message = 'Your session may have expired. Please sign in again.'
      break
    case FAILURE_KIND.FORBIDDEN:
      message = `We don't have permission to load ${what}. Please contact support if you think this is an error.`
      break
    case FAILURE_KIND.NOT_FOUND:
      message = `We couldn't find ${what}. Please try again.`
      break
    case FAILURE_KIND.NETWORK:
      message = `We couldn't load ${what}. Check your connection and try again.`
      break
    default:
      message = `We couldn't load ${what}. Please try again.`
  }

  return { kind, message }
}
