import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../supabaseClient'
import { signPhotoUrl } from '../lib/photoUrls'
import './TopBadge.css'

// The badge sits on several pages, so its data is cached for the session
// instead of being re-read on every navigation. { userId, name, src, at }.
// The cache is reused ONLY when userId equals the person signed in right now,
// so logging out and in as someone else can never show the previous person's
// name or private photo.
const CACHE_MS = 50 * 60 * 1000
let cached = null

function isFresh(entry, userId) {
  return Boolean(entry && userId && entry.userId === userId && Date.now() - entry.at < CACHE_MS)
}

function firstNameOf(fullName) {
  const trimmed = typeof fullName === 'string' ? fullName.trim() : ''
  if (!trimmed) return ''
  return trimmed.split(/\s+/)[0]
}

// Small top-right identity chip: first name plus face photo, opening Profile.
// It is decoration around navigation, never a gate: anything that fails or is
// missing simply renders nothing.
export default function TopBadge() {
  const navigate = useNavigate()
  const [badge, setBadge] = useState(null)

  useEffect(() => {
    let alive = true

    const load = async () => {
      try {
        // Who is signed in right now. getSession reads local state, so this
        // check costs no network call.
        const { data: sessionData } = await supabase.auth.getSession()
        if (!alive) return
        const sessionUserId = sessionData?.session?.user?.id
        if (!sessionUserId) {
          setBadge(null)
          return
        }

        if (isFresh(cached, sessionUserId)) {
          setBadge(cached)
          return
        }

        // A cache that belongs to somebody else is dropped, never shown.
        cached = null
        setBadge(null)

        const { data: userData } = await supabase.auth.getUser()
        if (!alive) return
        const userId = userData?.user?.id
        if (!userId || userId !== sessionUserId) return

        const { data: profile } = await supabase
          .from('users')
          .select('full_name')
          .eq('id', userId)
          .maybeSingle()
        if (!alive) return

        const { data: photo } = await supabase
          .from('photos')
          .select('photo_url')
          .eq('user_id', userId)
          .eq('photo_type', 'facial')
          .limit(1)
          .maybeSingle()
        if (!alive) return

        const src = photo?.photo_url ? await signPhotoUrl(photo.photo_url) : null
        if (!alive) return

        const name = firstNameOf(profile?.full_name)
        if (!name && !src) return

        cached = { userId, name, src: src || null, at: Date.now() }
        setBadge(cached)
      } catch {
        // No badge is better than an error on a screen that is about somebody
        // else's profile.
      }
    }

    load()
    return () => { alive = false }
  }, [])

  if (!badge) return null

  const { name, src } = badge

  return (
    <button
      type="button"
      className="top-badge"
      aria-label="Open my profile"
      onClick={() => navigate('/profile')}
    >
      {name && <span className="top-badge-name">{name}</span>}
      <span className="top-badge-photo">
        {src
          ? <img src={src} alt="" />
          : (name ? name.charAt(0).toUpperCase() : null)}
      </span>
    </button>
  )
}
