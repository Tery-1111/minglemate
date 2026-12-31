import { BrowserRouter, Routes, Route, useLocation } from 'react-router-dom'
import { useEffect, useState, lazy, Suspense } from 'react'
import { supabase } from './supabaseClient'
import { applySeo, applySiteJsonLd, applyWebAppJsonLd, ROUTE_SEO } from './seo'
import MaintenanceBanner from './components/MaintenanceBanner'
import { ANNOUNCEMENT_COPY } from './lib/questionnaire'
import AuthGuard from './components/AuthGuard'
import MainTabsLayout from './components/MainTabsLayout'
import Landing from './pages/Landing'
import Signup from './pages/Signup'
import Login from './pages/Login'

// PERF: route-level code splitting. The landing/marketing routes stay
// eager (fast first paint for visitors); the 12 authenticated app
// routes — admin, chat, payments, questionnaire — are only downloaded
// when actually navigated to. All are small, so a single shared
// fallback suffices.
const HowItWorks = lazy(() => import('./pages/HowItWorks'))
const Faq = lazy(() => import('./pages/Faq'))
const Terms = lazy(() => import('./pages/Terms'))
const Privacy = lazy(() => import('./pages/Privacy'))
const VerifyCode = lazy(() => import('./pages/VerifyCode'))
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'))
const ResetPassword = lazy(() => import('./pages/ResetPassword'))
const AcceptTerms = lazy(() => import('./pages/AcceptTerms'))
const ProfileSetup = lazy(() => import('./pages/ProfileSetup'))
const PhotoUpload = lazy(() => import('./pages/PhotoUpload'))
const Interests = lazy(() => import('./pages/Interests'))
const Setup = lazy(() => import('./pages/Setup'))
const Home = lazy(() => import('./pages/Home'))
const Section1 = lazy(() => import('./pages/Section1'))
const Section2 = lazy(() => import('./pages/Section2'))
const Payment = lazy(() => import('./pages/Payment'))
const Profile = lazy(() => import('./pages/Profile'))
const Chat = lazy(() => import('./pages/Chat'))
const Matches = lazy(() => import('./pages/Matches'))
const Admin = lazy(() => import('./pages/Admin'))
const Photos = lazy(() => import('./pages/Photos'))
const Settings = lazy(() => import('./pages/Settings'))
const Blocked = lazy(() => import('./pages/Blocked'))
const Discover = lazy(() => import('./pages/Discover'))
const Messages = lazy(() => import('./pages/Messages'))
const MatchCelebration = lazy(() => import('./pages/MatchCelebration'))
const MatchDetail = lazy(() => import('./pages/MatchDetail'))
const ForceConnect = lazy(() => import('./pages/ForceConnect'))

function RouteFallback() {
  return (
    <div style={{
      minHeight: '100vh', display: 'flex', alignItems: 'center',
      justifyContent: 'center', background: '#0a0a0a', color: '#666',
      fontSize: 14
    }}>
      Loading…
    </div>
  )
}// Route-driven SEO: applies on EVERY navigation so private pages get
// their noindex metadata too (public pages additionally call useSeo
// for copy-coupled JSON-LD).
function SeoManager() {
  const { pathname } = useLocation()
  const base = pathname.startsWith('/chat/') ? '/chat' : pathname

  useEffect(() => {
    applySeo(base)
    const indexable = ROUTE_SEO[base]?.index === true
    applySiteJsonLd(indexable)
    applyWebAppJsonLd(indexable)
  }, [base])

  return null
}

function App() {
  // Maintenance banner: app_settings is public-read; when the message
  // is non-empty, a dismissible banner shows app-wide. Empty (the
  // default) renders nothing.
  const [maintenanceMessage, setMaintenanceMessage] = useState('')
  const [announcement, setAnnouncement] = useState('')

  useEffect(() => {
    let active = true
    supabase
      .from('app_settings')
      .select('maintenance_message')
      .eq('id', 1)
      .maybeSingle()
      .then(({ data }) => {
        if (active && data?.maintenance_message) setMaintenanceMessage(data.maintenance_message)
      })
    supabase.rpc('public_active_announcement').then(({ data }) => {
      const copy = data?.template_key ? ANNOUNCEMENT_COPY[data.template_key] : ''
      if (active && copy) setAnnouncement(copy)
    })
    return () => { active = false }
  }, [])

  return (
    <BrowserRouter>
      <SeoManager />
      {maintenanceMessage && (
        <MaintenanceBanner message={maintenanceMessage} onDismiss={() => setMaintenanceMessage('')} />
      )}
      {announcement && (
        <MaintenanceBanner message={announcement} onDismiss={() => setAnnouncement('')} />
      )}
      <Routes>
        <Route path='/' element={<Landing />} />
        <Route path='/matches-info' element={<Suspense fallback={<RouteFallback />}><HowItWorks /></Suspense>} />
        <Route path='/faq' element={<Suspense fallback={<RouteFallback />}><Faq /></Suspense>} />
        <Route path='/terms' element={<Suspense fallback={<RouteFallback />}><Terms /></Suspense>} />
        <Route path='/privacy' element={<Suspense fallback={<RouteFallback />}><Privacy /></Suspense>} />
        <Route path='/signup' element={<Signup />} />
        <Route path='/login' element={<Login />} />
        <Route path='/verify-code' element={<Suspense fallback={<RouteFallback />}><VerifyCode /></Suspense>} />
        <Route path='/forgot-password' element={<Suspense fallback={<RouteFallback />}><ForgotPassword /></Suspense>} />
        <Route path='/reset-password' element={<Suspense fallback={<RouteFallback />}><ResetPassword /></Suspense>} />
        <Route path='/accept-terms' element={<AuthGuard><Suspense fallback={<RouteFallback />}><AcceptTerms /></Suspense></AuthGuard>} />
        <Route path='/profile-setup' element={<AuthGuard><Suspense fallback={<RouteFallback />}><ProfileSetup mode="basics" /></Suspense></AuthGuard>} />
        <Route path='/profile-contact' element={<AuthGuard><Suspense fallback={<RouteFallback />}><ProfileSetup mode="contact" /></Suspense></AuthGuard>} />
        <Route path='/setup' element={<AuthGuard><Suspense fallback={<RouteFallback />}><Setup /></Suspense></AuthGuard>} />
        <Route path='/photo-upload' element={<AuthGuard><Suspense fallback={<RouteFallback />}><PhotoUpload /></Suspense></AuthGuard>} />
        <Route path='/interests' element={<AuthGuard><Suspense fallback={<RouteFallback />}><Interests /></Suspense></AuthGuard>} />
        <Route path='/home' element={<AuthGuard><Suspense fallback={<RouteFallback />}><Home /></Suspense></AuthGuard>} />
        <Route element={<AuthGuard><MainTabsLayout /></AuthGuard>}>
          <Route path='/discover' element={<Suspense fallback={<RouteFallback />}><Discover /></Suspense>} />
          <Route path='/matches' element={<Suspense fallback={<RouteFallback />}><Matches /></Suspense>} />
          <Route path='/messages' element={<Suspense fallback={<RouteFallback />}><Messages /></Suspense>} />
          <Route path='/profile' element={<Suspense fallback={<RouteFallback />}><Profile /></Suspense>} />
        </Route>
        <Route path='/celebration' element={<AuthGuard><Suspense fallback={<RouteFallback />}><MatchCelebration /></Suspense></AuthGuard>} />
        <Route path='/match/:userId' element={<AuthGuard><Suspense fallback={<RouteFallback />}><MatchDetail /></Suspense></AuthGuard>} />
        <Route path='/force-connect/:userId' element={<AuthGuard><Suspense fallback={<RouteFallback />}><ForceConnect /></Suspense></AuthGuard>} />
        <Route path='/section1' element={<AuthGuard><Suspense fallback={<RouteFallback />}><Section1 /></Suspense></AuthGuard>} />
        <Route path='/section2' element={<AuthGuard><Suspense fallback={<RouteFallback />}><Section2 /></Suspense></AuthGuard>} />
        <Route path='/payment' element={<AuthGuard><Suspense fallback={<RouteFallback />}><Payment /></Suspense></AuthGuard>} />
        <Route path='/chat/:matchId' element={<AuthGuard><Suspense fallback={<RouteFallback />}><Chat /></Suspense></AuthGuard>} />
        <Route path='/admin' element={<AuthGuard><Suspense fallback={<RouteFallback />}><Admin /></Suspense></AuthGuard>} />
        <Route path='/photos' element={<AuthGuard><Suspense fallback={<RouteFallback />}><Photos /></Suspense></AuthGuard>} />
        <Route path='/settings' element={<AuthGuard><Suspense fallback={<RouteFallback />}><Settings /></Suspense></AuthGuard>} />
        <Route path='/blocked' element={<AuthGuard><Suspense fallback={<RouteFallback />}><Blocked /></Suspense></AuthGuard>} />
      </Routes>
    </BrowserRouter>
  )
}

export default App