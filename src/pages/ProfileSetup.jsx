import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../supabaseClient'
import './ProfileSetup.css'

// Two steps share one screen: `basics` (name, age, gender, residence) and
// `contact` (bio, phone, WhatsApp, socials). The onboarding order gate
// routes to each at its own point, so the two are never asked together.
export default function ProfileSetup({ mode = 'basics' }) {
  const isContact = mode === 'contact'
  const navigate = useNavigate()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  // Prefill comes from my_profile(). A failed read must block saving:
  // contact columns are not selectable on public.users, so a blank form
  // would write null over handles the user already stored.
  const [prefillReady, setPrefillReady] = useState(false)
  const [prefillFailed, setPrefillFailed] = useState(false)
  const [campus, setCampus] = useState(null)
  const [campusChecked, setCampusChecked] = useState(false)
  // emailDomain is tracked next to campusChecked: the campus row is
  // resolved from it, and both finish together. Only the setter is read.
  const [, setEmailDomain] = useState('')
  const [form, setForm] = useState({
    full_name: '',
    age: '',
    gender: '',
    residence_type: '',
    bio: '',
    phone: '',
    whatsapp_number: '',
    display_phone: '',
    social_instagram: '',
    social_x: '',
    social_tiktok: ''
  })

  useEffect(() => {
    let alive = true

    async function load() {
      const { data: { session } } = await supabase.auth.getSession()
      if (!alive) return
      if (!session) {
        navigate('/')
        return
      }

      // Prefill from my_profile(), which returns only the caller's own
      // row, including private contact columns. Direct SELECT of phone,
      // whatsapp_number, display_phone and social_* from public.users
      // fails because authenticated has no SELECT grant on those columns.
      const { data: rows, error: profileError } = await supabase.rpc('my_profile')
      if (!alive) return
      if (profileError) {
        setPrefillFailed(true)
        setPrefillReady(false)
        setError('Could not load your saved profile. Refresh and try again so existing details are not overwritten.')
        setCampusChecked(true)
        return
      }
      const row = Array.isArray(rows) ? rows[0] : rows
      if (row) {
        const keys = isContact
          ? ['bio', 'phone', 'whatsapp_number', 'display_phone', 'social_instagram', 'social_x', 'social_tiktok']
          : ['full_name', 'age', 'gender', 'residence_type']
        setForm(prev => {
          const next = { ...prev }
          for (const key of keys) {
            const value = row[key]
            if (value !== null && value !== undefined && value !== '') {
              next[key] = String(value)
            }
          }
          return next
        })
      }
      setPrefillFailed(false)
      setPrefillReady(true)

      const email = session.user.email || ''
      const domain = email.split('@')[1] || ''
      setEmailDomain(domain)

      // GENERAL STUDENT PLATFORM: institution is derived from the email
      // domain — no hardcoded university. A domain that matches a
      // registered campus scopes the user to that campus; any other
      // domain (gmail, another institution, etc.) leaves campus_id
      // unset and the platform treats them as an unaffiliated student.
      if (domain) {
        const { data: campusData } = await supabase
          .from('campuses')
          .select('id, name')
          .eq('email_domain', domain)
          .maybeSingle()
        if (!alive) return
        setCampus(campusData)
      }
      setCampusChecked(true)
    }

    load()
    return () => { alive = false }
  }, [isContact, navigate])

  function handleChange(e) {
    setForm({ ...form, [e.target.name]: e.target.value })
  }

  async function handleSubmitBasics() {
    if (prefillFailed || !prefillReady) {
      setError('Could not load your saved profile. Refresh and try again so existing details are not overwritten.')
      return
    }
    if (!form.full_name.trim() || !form.age || !form.gender || !form.residence_type) {
      setError('Please fill in all required fields.')
      return
    }
    if (!/^[A-Za-z][A-Za-z' -]{0,58}[A-Za-z]$/.test(form.full_name.trim()) || /https?:|www\.|@|\d{7,}/i.test(form.full_name)) {
      setError('Name may only contain letters, spaces, hyphens and apostrophes.')
      return
    }
    if (parseInt(form.age) < 18) {
      setError('You must be at least 18 years old.')
      return
    }
    if (!campus) {
      setError('Your email domain is not supported yet, so you cannot be placed on a campus.')
      return
    }

    setLoading(true)
    setError('')

    const { data: { session } } = await supabase.auth.getSession()
    if (!session) {
      setLoading(false)
      return
    }

    // update, not upsert: the row exists from the signup trigger, and an
    // upsert's `on conflict (id) do update` reads the payload's email column,
    // which the grants withhold (measured 42501). One row, matched by id.
    const { error: upsertError } = await supabase
      .from('users')
      .update({
        full_name: form.full_name.trim(),
        age: parseInt(form.age),
        gender: form.gender,
        campus_id: campus.id,
        residence_type: form.residence_type,
        // section2_free_expires_at is deliberately NOT sent by the client:
        // the 14-day trial is granted server-side by handle_new_user() when
        // the profile row is created, and clamp_user_protected_columns
        // discards any client write to it or to section2_unlocked.
      })
      .eq('id', session.user.id)

    if (upsertError) {
      setError(upsertError.message)
      setLoading(false)
      return
    }

    navigate('/interests')
  }

  async function handleSubmitContact() {
    if (prefillFailed || !prefillReady) {
      setError('Could not load your saved profile. Refresh and try again so existing details are not overwritten.')
      return
    }
    if (!form.bio.trim()) {
      setError('Please fill in all required fields.')
      return
    }
    if (form.bio.trim().length < 50) {
      setError('Bio must be at least 50 characters.')
      return
    }
    if (!form.phone || !form.whatsapp_number) {
      setError('Please enter your phone and WhatsApp number.')
      return
    }

    setLoading(true)
    setError('')

    const { data: { session } } = await supabase.auth.getSession()
    if (!session) {
      setLoading(false)
      return
    }

    // update, not upsert: the row exists from the signup trigger, and an
    // upsert's `on conflict (id) do update` reads the payload's email column,
    // which the grants withhold (measured 42501). One row, matched by id.
    const { error: upsertError } = await supabase
      .from('users')
      .update({
        bio: form.bio.trim(),
        phone: form.phone,
        whatsapp_number: form.whatsapp_number,
        display_phone: form.display_phone || form.phone,
        social_instagram: form.social_instagram || null,
        social_x: form.social_x || null,
        social_tiktok: form.social_tiktok || null,
        // section2_free_expires_at is deliberately NOT sent by the client:
        // the 14-day trial is granted server-side by handle_new_user() when
        // the profile row is created, and clamp_user_protected_columns
        // discards any client write to it or to section2_unlocked.
      })
      .eq('id', session.user.id)

    if (upsertError) {
      setError(upsertError.message)
      setLoading(false)
      return
    }

    navigate('/photo-upload')
  }

  return (
    <div className="profile-container">
      <div className="profile-card">
        <h2 className="profile-title">{isContact ? 'Bio and Contact' : 'Your Basics'}</h2>
        <p className="profile-subtitle">
          {isContact ? 'How your matches will know and reach you' : 'Tell us about yourself'}
        </p>

        {campus && (
          <div className="campus-badge">
            🎓 {campus.name}
          </div>
        )}

        {!isContact && (
          <>
            <input
              className="profile-input"
              type="text"
              name="full_name"
              placeholder="Full name"
              value={form.full_name}
              onChange={handleChange}
            />

            <input
              className="profile-input"
              type="number"
              name="age"
              placeholder="Age"
              min="18"
              max="35"
              value={form.age}
              onChange={handleChange}
            />

            <div className="gender-toggle">
              <button
                className={`gender-btn ${form.gender === 'male' ? 'active' : ''}`}
                onClick={() => setForm({ ...form, gender: 'male' })}
              >
                Male
              </button>
              <button
                className={`gender-btn ${form.gender === 'female' ? 'active' : ''}`}
                onClick={() => setForm({ ...form, gender: 'female' })}
              >
                Female
              </button>
            </div>

            <select
              className="profile-input"
              name="residence_type"
              value={form.residence_type}
              onChange={handleChange}
            >
              <option value="">Where do you live?</option>
              <option value="campus_hostel">Campus Hostel</option>
              <option value="off_campus_bedsitter">Off-campus Bedsitter</option>
              <option value="with_family">With Family</option>
              <option value="shared_room">Shared Room</option>
              <option value="other">Other</option>
            </select>

            {campusChecked && !campus && (
              <p className="profile-error">
                Your email domain is not supported yet, so you cannot be placed on a campus.
                Please contact support.
              </p>
            )}
          </>
        )}

        {isContact && (
          <>
            <textarea
              className="profile-input profile-textarea"
              name="bio"
              placeholder="Write a short bio (minimum 50 characters)..."
              value={form.bio}
              onChange={handleChange}
            />
            <p className="bio-counter">{form.bio.length} / 50 minimum</p>

            <p className="contact-section-label">📞 Contact Details</p>
            <p className="contact-section-sub">
              Your phone number, WhatsApp number and social handles are not public. They are only
              revealed to your matches through the Connect feature according to your sharing choices.
            </p>

            <input
              className="profile-input"
              type="tel"
              name="phone"
              placeholder="Phone number e.g. 0712345678"
              value={form.phone}
              onChange={handleChange}
            />

            <input
              className="profile-input"
              type="tel"
              name="whatsapp_number"
              placeholder="WhatsApp number e.g. 0712345678"
              value={form.whatsapp_number}
              onChange={handleChange}
            />

            <p className="contact-section-label">🔗 Social handles (optional)</p>

            <input
              className="profile-input"
              type="text"
              name="social_instagram"
              placeholder="Instagram username (optional)"
              value={form.social_instagram}
              onChange={handleChange}
            />

            <input
              className="profile-input"
              type="text"
              name="social_x"
              placeholder="X / Twitter username (optional)"
              value={form.social_x}
              onChange={handleChange}
            />

            <input
              className="profile-input"
              type="text"
              name="social_tiktok"
              placeholder="TikTok username (optional)"
              value={form.social_tiktok}
              onChange={handleChange}
            />

            <input
              className="profile-input"
              type="email"
              name="display_phone"
              placeholder="Email to share with match (optional)"
              value={form.display_phone}
              onChange={handleChange}
            />
          </>
        )}

        {error && <p className="profile-error">{error}</p>}

        <button
          className="profile-btn"
          onClick={isContact ? handleSubmitContact : handleSubmitBasics}
          disabled={loading || prefillFailed || !prefillReady || (!isContact && campusChecked && !campus)}
        >
          {loading ? 'Saving...' : 'Continue'}
        </button>
      </div>
    </div>
  )
}
