import { useEffect, useState } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { supabase } from '../supabaseClient'
import { fetchOnboardingStatus, finalizeOnboarding, onboardingRedirect } from '../lib/onboarding'

// Single choke point for route authentication. Replaces the 14
// copy-pasted per-page checks that failed silently:
//  * getSession() errors were ignored (only `session` was read) —
//    a thrown/stale auth state looked identical to "logged out"
//  * some pages returned silently instead of redirecting (Photos,
//    Section1's error path) — user saw an eternal spinner or blank
//  * guards disagreed on destination: '/', '/login', or nothing
//  * no listener: token revocation mid-session left pages running
//    with dead auth, failing on every query with no feedback
export default function AuthGuard({ children }) {
  const [state, setState] = useState({ status: 'loading', error: null })
  const location = useLocation()

  useEffect(() => {
    let alive = true

    async function check() {
      // A redirect is re-derived on every pathname change; clear the stale
      // target first so the loading screen shows instead of a spinner loop.
      setState(prev => (prev.status === 'redirect' ? { status: 'loading', error: null } : prev))

      // getUser() validates the token against the server (getSession
      // trusts locally-stored state, which can be expired/garbage).
      const { data, error } = await supabase.auth.getUser()

      if (!alive) return
      if (error) {
        // getUser() throws AuthSessionMissingError when no session is
        // stored at all — that is simply "logged out", not a failure.
        // Route to login instead of showing a scary error screen.
        if (/session missing/i.test(error.message || '') || error.code === 'session_missing') {
          setState({ status: 'anon', error: null })
          return
        }
        setState({ status: 'error', error: authErrorMessage(error) })
        return
      }
      if (!data?.user) {
        setState({ status: 'anon', error: null })
        return
      }
      // Email-confirmation gate: password signups get a session token
      // but email_confirmed_at stays null until the 6-digit code is
      // verified — those users are bounced to the code screen. OAuth
      // users (e.g. Google) always have email_confirmed_at set, so they
      // pass straight through and never see the code screen.
      if (!data.user.email_confirmed_at) {
        setState({ status: 'unconfirmed', error: null, email: data.user.email })
        return
      }
      const terms = await supabase.rpc('my_terms_accepted')
      if (!alive) return
      if (!terms.error && terms.data !== true && location.pathname !== '/accept-terms') {
        setState({ status: 'redirect', error: null, to: '/accept-terms' })
        return
      }
      // Onboarding gate: the database decides which step is pending, and
      // onboardingRedirect decides whether this path is one of them.
      let result = await fetchOnboardingStatus(supabase)
      if (!alive) return
      if (result.error) {
        setState({ status: 'error', error: 'We could not check your account setup. Please try again.' })
        return
      }
      // An RPC that answered with neither data nor an error told us nothing
      // about progress. The gate stands down rather than locking a verified
      // user out of the app on a question it cannot answer.
      if (!result.data) {
        setState({ status: 'authed', error: null })
        return
      }
      let s = result.data
      if (s.next_step === 'no_profile_row') {
        setState({ status: 'error', error: 'Your account has no profile record. Please contact support.' })
        return
      }
      // Everything is filled in but the row was never flipped active (for
      // example a user who finished before this gate existed): finalize
      // promotes it once, server-side, and hands back fresh status.
      if (s.complete === true && s.profile_status === 'incomplete') {
        const fin = await finalizeOnboarding(supabase)
        if (!alive) return
        if (fin.error || !fin.data) {
          setState({ status: 'error', error: 'We could not check your account setup. Please try again.' })
          return
        }
        s = fin.data
      }
      const target = onboardingRedirect(s, location.pathname)
      if (target) {
        setState({ status: 'redirect', error: null, to: target })
        return
      }
      setState({ status: 'authed', error: null })
    }

    check()

    // React to sign-outs while mounted
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (!alive) return
      if (event === 'SIGNED_OUT') {
        setState({ status: 'anon', error: null })
      }
    })

    return () => {
      alive = false
      subscription.unsubscribe()
    }
  }, [location.pathname])

  if (state.status === 'loading') {
    return (
      <div style={{
        minHeight: '100vh', display: 'flex', alignItems: 'center',
        justifyContent: 'center', background: '#0a0a0a', color: '#888',
        fontSize: 15, fontFamily: 'inherit'
      }}>
        Checking your session…
      </div>
    )
  }

  if (state.status === 'error') {
    return (
      <div style={{
        minHeight: '100vh', display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center', gap: 12,
        background: 'var(--bg)', padding: 24, fontFamily: 'inherit'
      }}>
        <p style={{ color: 'var(--danger)', margin: 0, textAlign: 'center', maxWidth: 360 }}>
          {state.error}
        </p>
        <button
          onClick={() => { setState({ status: 'loading', error: null }); location.pathname && window.location.reload() }}
          style={{
            background: 'var(--accent)', color: 'var(--text-on-accent)', border: 'none',
            padding: '10px 24px', borderRadius: 8, fontWeight: 700, cursor: 'pointer'
          }}
        >
          Try again
        </button>
        <button
          onClick={() => window.location.assign('/login')}
          style={{
            background: 'transparent', color: 'var(--text-secondary)', border: '1px solid var(--border-strong)',
            padding: '10px 24px', borderRadius: 8, fontWeight: 600, cursor: 'pointer'
          }}
        >
          Go to login
        </button>
      </div>
    )
  }

  if (state.status === 'redirect') {
    return <Navigate to={state.to} replace />
  }

  if (state.status === 'anon') {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />
  }

  if (state.status === 'unconfirmed') {
    // Password signup that never finished email confirmation: the only
    // way forward is the 6-digit code screen.
    return <Navigate to="/verify-code" replace state={{ email: state.email }} />
  }

  return children
}

function authErrorMessage(error) {
  const msg = error?.message || String(error)
  if (/refresh token/i.test(msg)) return 'Your session expired. Please log in again.'
  if (/network|fetch/i.test(msg)) return "Can't reach the authentication service. Check your connection."
  return 'Authentication failed: ' + msg
}
