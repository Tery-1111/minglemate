import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../supabaseClient'
import './Login.css'

export default function AcceptTerms() {
  const navigate = useNavigate()
  const [checked, setChecked] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function accept(e) {
    e.preventDefault()
    if (!checked || saving) return
    setSaving(true)
    setError('')
    const { error: rpcError } = await supabase.rpc('accept_terms')
    if (rpcError) {
      setError('Could not save your acceptance. Please try again.')
      setSaving(false)
      return
    }
    navigate('/home', { replace: true })
  }

  return (
    <div className="login-container">
      <div className="login-card">
        <h2 className="login-title">Accept the terms</h2>
        <p className="login-subtitle">Please accept the terms before using MingleMate.</p>
        <form onSubmit={accept}>
          <label>
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            {' '}I am 18+ and agree to the <Link to="/terms" target="_blank">Terms of Service</Link> and <Link to="/privacy" target="_blank">Privacy Policy</Link>
          </label>
          {error && <p className="login-error">{error}</p>}
          <button type="submit" className="login-btn" disabled={!checked || saving}>
            {saving ? 'Saving...' : 'Accept and continue'}
          </button>
        </form>
      </div>
    </div>
  )
}
