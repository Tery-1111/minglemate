// Onboarding order gate.
//
// One source of truth for the six onboarding steps, the route that
// satisfies each one, and the redirect decision. The database is the
// authority on progress (rpc onboarding_status / finalize_onboarding);
// this module only decides where the browser belongs.
//
// Deliberately import-free: it is loaded by AuthGuard, Setup and the
// node verification script, and must not drag a client in.

export const STEP_ORDER = ['verify_email', 'basics', 'interests', 'section1', 'contact', 'photos']

export const STEP_ROUTE = {
  verify_email: '/verify-code',
  basics: '/profile-setup',
  interests: '/interests',
  section1: '/section1',
  contact: '/profile-contact',
  photos: '/photo-upload'
}

export const STEP_LABEL = {
  verify_email: 'Verify your email',
  basics: 'Your basics: name, age, gender and where you live',
  interests: 'Pick at least 3 interests',
  section1: 'Answer the 50 compatibility questions',
  contact: 'Your bio (at least 50 characters), phone and WhatsApp',
  photos: 'Upload your face photo and your full-body photo'
}

export const MISSING_LABEL = {
  email_confirmed: 'email not verified',
  full_name: 'full name',
  age: 'age (18 or older)',
  gender: 'gender',
  residence_type: 'where you live',
  campus: 'campus',
  interests: 'at least 3 interests',
  section1: 'the 50 compatibility questions',
  bio: 'bio of at least 50 characters',
  phone: 'phone number',
  whatsapp_number: 'WhatsApp number',
  photo_facial: 'face photo',
  photo_full_body: 'full-body photo'
}

// Pages that stay reachable at any stage: the setup overview itself, plus
// the two screens a stuck user needs in order to get help or leave.
export const ALWAYS_ALLOWED = ['/setup', '/settings', '/admin']

// Returns the path to navigate to, or null when the current path is
// allowed. Steps may be revisited at or before the pending one; anything
// ahead of it, and anything unrelated, is bounced to /setup.
export function onboardingRedirect(status, pathname) {
  const s = status || {}
  const raw = typeof pathname === 'string' && pathname ? pathname : '/'
  // Trailing slashes are not meaningful; '/' itself stays '/'.
  const stripped = raw.length > 1 ? raw.replace(/\/+$/, '') : raw
  const path = stripped === '' ? '/' : stripped

  if (s.complete === true) {
    // A finished profile has no setup page to look at.
    return path === '/setup' ? '/home' : null
  }

  if (ALWAYS_ALLOWED.includes(path)) return null

  const idx = STEP_ORDER.indexOf(s.next_step)
  if (idx >= 0) {
    for (const step of STEP_ORDER) {
      if (STEP_ROUTE[step] === path) {
        if (STEP_ORDER.indexOf(step) <= idx) return null
      }
    }
  }

  return '/setup'
}

export async function fetchOnboardingStatus(supabase) {
  const { data, error } = await supabase.rpc('onboarding_status')
  return { data, error }
}

export async function finalizeOnboarding(supabase) {
  const { data, error } = await supabase.rpc('finalize_onboarding')
  return { data, error }
}
