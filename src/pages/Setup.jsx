import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../supabaseClient'
import {
  STEP_ORDER,
  STEP_ROUTE,
  STEP_LABEL,
  MISSING_LABEL,
  fetchOnboardingStatus
} from '../lib/onboarding'
import './Setup.css'

// The one page that explains where the user is in onboarding and sends
// them to the pending step. AuthGuard bounces every other blocked route
// here, so this has to be readable and always offer a way forward.
export default function Setup() {
  const navigate = useNavigate()
  const [status, setStatus] = useState('loading')
  const [data, setData] = useState(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let alive = true

    async function load() {
      setStatus('loading')
      setData(null)
      const result = await fetchOnboardingStatus(supabase)
      if (!alive) return
      if (result.error || !result.data) {
        setStatus('error')
        return
      }
      setData(result.data)
      if (result.data.complete === true) {
        navigate('/home', { replace: true })
        return
      }
      setStatus('ready')
    }

    load()
    return () => { alive = false }
  }, [attempt, navigate])

  function stepClass(key, done) {
    if (done) return 'setup-step done'
    if (key === data.next_step) return 'setup-step current'
    return 'setup-step locked'
  }

  function stepMarker(key, done) {
    if (done) return '✓'
    if (key === data.next_step) return '●'
    return '○'
  }

  if (status === 'loading') {
    return <div className="setup-container"><p className="setup-card setup-loading">Checking your setup...</p></div>
  }

  if (status === 'error' || !data) {
    return (
      <div className="setup-container">
        <div className="setup-card">
          <p className="setup-error">We could not load your setup.</p>
          <button className="setup-btn" onClick={() => setAttempt(a => a + 1)}>
            Try again
          </button>
        </div>
      </div>
    )
  }

  if (data.complete === true) return null

  const missing = Array.isArray(data.missing)
    ? data.missing.map(code => MISSING_LABEL[code] || code)
    : []

  return (
    <div className="setup-container">
      <div className="setup-card">
        <h2 className="setup-title">Finish setting up your profile</h2>
        <p className="setup-subtitle">
          Your account cannot be matched yet. Complete these steps in order. Matches are made
          every Tuesday at 9 PM, only for completed profiles.
        </p>

        <ol className="setup-steps">
          {STEP_ORDER.map(key => {
            const entry = Array.isArray(data.steps)
              ? data.steps.find(item => item && item.key === key)
              : null
            const done = entry ? entry.done === true : false
            return (
              <li key={key} className={stepClass(key, done)}>
                <span className="setup-marker">{stepMarker(key, done)}</span>
                <span className="setup-step-label">{STEP_LABEL[key]}</span>
                {!done && key !== data.next_step && (
                  <span className="setup-locked-note">Locked until the step above is done.</span>
                )}
              </li>
            )
          })}
        </ol>

        {missing.length > 0 && (
          <p className="setup-missing">Still missing: {missing.join(', ')}</p>
        )}

        <button
          className="setup-btn"
          onClick={() => navigate(STEP_ROUTE[data.next_step])}
        >
          Continue: {STEP_LABEL[data.next_step]}
        </button>

        <button
          className="setup-link"
          onClick={async () => {
            await supabase.auth.signOut()
            navigate('/login', { replace: true })
          }}
        >
          Log out
        </button>
      </div>
    </div>
  )
}
