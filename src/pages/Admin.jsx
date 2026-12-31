import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../supabaseClient'
import { section1Questions } from '../data/section1Questions'
import './Admin.css'

const PAGE_SIZE = 25
const BASE_CATEGORIES = ['profile', 'status', 'photos', 'matches']

function paymentSucceeded(status) {
  return status === 'completed' || status === 'success' || status === 'succeeded'
}

// Render a Section 1 answer: answer text as stored (current
// system), or the option text for legacy numeric positions.
function answerText(row) {
  if (row == null) return '—'
  const val = row.responses_array
  if (typeof val === 'number') {
    const opts = section1Questions[row.question_number - 1]?.options
    return (opts && opts[val]) || `#${val}`
  }
  return val || '—'
}

export default function Admin() {
  const navigate = useNavigate()
  const [isAdmin, setIsAdmin] = useState(false)
  const [adminRole, setAdminRole] = useState('')
  const [mfaRequired, setMfaRequired] = useState(false)
  const [mfaMode, setMfaMode] = useState('')
  const [mfaFactorId, setMfaFactorId] = useState('')
  const [mfaQr, setMfaQr] = useState('')
  const [mfaCode, setMfaCode] = useState('')
  const [checking, setChecking] = useState(true)
  const [error, setError] = useState('')
  const [campuses, setCampuses] = useState([])
  const [stats, setStats] = useState({})
  const [loading, setLoading] = useState(false)
  const [newCampus, setNewCampus] = useState({ name: '', email_domain: '' })
  const [actionErr, setActionErr] = useState({})
  const [triggering, setTriggering] = useState(null)
  const [matchResult, setMatchResult] = useState({})
  const [activeTab, setActiveTab] = useState('dashboard')
  const [dashboard, setDashboard] = useState(null)
  const [payments, setPayments] = useState({ total: 0, rows: [] })
  const [paymentQ, setPaymentQ] = useState('')
  const [paymentStatus, setPaymentStatus] = useState('all')
  const [paymentPage, setPaymentPage] = useState(0)
  const [reviewQueue, setReviewQueue] = useState({ total: 0, rows: [] })
  const [receipts, setReceipts] = useState({ total: 0, rows: [] })
  const [entitlementUser, setEntitlementUser] = useState('')
  const [entitlement, setEntitlement] = useState(null)
  const [reconcileReason, setReconcileReason] = useState('')
  const [maintenanceDraft, setMaintenanceDraft] = useState('')
  const [announcementKey, setAnnouncementKey] = useState('welcome_week')
  const [featureFlags, setFeatureFlags] = useState({})
  const [platformSettings, setPlatformSettings] = useState([])
  const [questionRows, setQuestionRows] = useState([])
  const [hideReason, setHideReason] = useState('')
  const [auditLog, setAuditLog] = useState({ total: 0, rows: [], denied: [] })
  const [securityEvents, setSecurityEvents] = useState([])
  const [roles, setRoles] = useState([])
  const [roleForm, setRoleForm] = useState({ userId: '', role: 'support', reason: '' })

  // Users tab
  const [userQ, setUserQ] = useState('')
  const [userFilters, setUserFilters] = useState({ q: '', status: 'all', sort: 'created', asc: false, page: 0 })
  const [userList, setUserList] = useState({ total: 0, users: [] })
  const [flaggedProfiles, setFlaggedProfiles] = useState([])
  const [bioReason, setBioReason] = useState('')
  const [usersLoading, setUsersLoading] = useState(false)

  // User detail
  const [detailUserId, setDetailUserId] = useState(null)
  const [detail, setDetail] = useState(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailErr, setDetailErr] = useState('')
  const [wantSensitive, setWantSensitive] = useState({ questionnaire: false, contacts: false })
  const [detailReason, setDetailReason] = useState('')

  // Matches tab
  const [matchFilter, setMatchFilter] = useState('all')
  const [matchPage, setMatchPage] = useState(0)
  const [matchList, setMatchList] = useState({ total: 0, matches: [] })

  // Reports tab (admin_reports_list — same is_admin() RPC enforcement
  // as every other admin query; no new admin logic).
  const [reports, setReports] = useState([])
  const [reportsLoading, setReportsLoading] = useState(false)
  const [reportStatus, setReportStatus] = useState('open')
  const [selectedReport, setSelectedReport] = useState(null)
  const [reportNotes, setReportNotes] = useState('')
  const [reportDecision, setReportDecision] = useState('')
  const [sanctionReason, setSanctionReason] = useState('')
  const [sanctionExpiry, setSanctionExpiry] = useState('')
  const [timeline, setTimeline] = useState(null)

  // Verify admin role server-side on mount. No client password:
  // membership lives in admin_users and is checked by RPCs.
  useEffect(() => {
    async function checkAdmin() {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) { navigate('/login'); return }

      const { data, error: rpcError } = await supabase.rpc('am_i_admin')
      if (rpcError) {
        setError('Admin check failed: ' + rpcError.message)
      } else if (data === true || data?.is_admin === true) {
        setAdminRole(data?.role || 'super_admin')
        if (data?.mfa_required) {
          setMfaRequired(true)
          await prepareMfa()
        } else {
          setIsAdmin(true)
          loadData()
          loadUsers(userFilters)
        }
      }
      setChecking(false)
    }
    checkAdmin()
  }, [navigate])

  useEffect(() => {
    if (!isAdmin) return undefined
    let timer = null
    const bump = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(async () => {
        await supabase.auth.signOut()
        navigate('/login')
      }, 30 * 60 * 1000)
    }
    const events = ['mousemove', 'keydown', 'click', 'scroll']
    events.forEach(ev => window.addEventListener(ev, bump))
    bump()
    return () => {
      if (timer) clearTimeout(timer)
      events.forEach(ev => window.removeEventListener(ev, bump))
    }
  }, [isAdmin, navigate])

  // Debounced directory search. Do not call admin_users_list until the
  // server-side admin check has succeeded.
  useEffect(() => {
    if (!isAdmin) return undefined
    const t = setTimeout(() => {
      const next = { ...userFilters, q: userQ, page: 0 }
      setUserFilters(next)
      loadUsers(next)
    }, 350)
    return () => clearTimeout(t)
  }, [userQ, isAdmin])

  async function prepareMfa() {
    const { data: factors } = await supabase.auth.mfa.listFactors()
    const verified = (factors?.totp || []).find(f => f.status === 'verified')
    if (verified) {
      setMfaMode('challenge')
      setMfaFactorId(verified.id)
      return
    }
    // An unfinished enrollment blocks a second enroll. Clear it so the owner
    // can still enroll from an aal1 session before admin RPCs require aal2.
    const pending = (factors?.totp || []).find(f => f.status !== 'verified')
    if (pending) await supabase.auth.mfa.unenroll({ factorId: pending.id })
    const { data, error: enrollError } = await supabase.auth.mfa.enroll({
      factorType: 'totp',
      friendlyName: 'MingleMate admin'
    })
    if (enrollError) {
      setError('MFA enrollment failed: ' + enrollError.message)
      return
    }
    setMfaMode('enroll')
    setMfaFactorId(data.id)
    setMfaQr(data.totp?.qr_code || '')
  }

  async function submitMfa() {
    setError('')
    const { data: challenge, error: challengeError } = await supabase.auth.mfa.challenge({ factorId: mfaFactorId })
    if (challengeError) {
      setError(challengeError.message)
      return
    }
    const { error: verifyError } = await supabase.auth.mfa.verify({
      factorId: mfaFactorId,
      challengeId: challenge.id,
      code: mfaCode.trim()
    })
    if (verifyError) {
      setError(verifyError.message)
      return
    }
    await supabase.auth.refreshSession()
    setMfaRequired(false)
    setIsAdmin(true)
    loadData()
    loadUsers(userFilters)
  }

  async function loadPayments(page = paymentPage, q = paymentQ, status = paymentStatus) {
    const { data, error: rpcError } = await supabase.rpc('admin_payments_list', {
      p_q: q,
      p_status: status,
      p_limit: PAGE_SIZE,
      p_offset: page * PAGE_SIZE
    })
    if (rpcError) setError(rpcError.message)
    else setPayments({ total: data?.total || 0, rows: data?.rows || [] })
    const review = await supabase.rpc('admin_payment_review_list', { p_limit: 25, p_offset: 0 })
    if (!review.error) setReviewQueue({ total: review.data?.total || 0, rows: review.data?.rows || [] })
    const rec = await supabase.rpc('admin_payment_receipts_list', { p_intent_id: null, p_limit: 25, p_offset: 0 })
    if (!rec.error) setReceipts({ total: rec.data?.total || 0, rows: rec.data?.rows || [] })
  }

  async function loadEntitlement() {
    const { data, error: rpcError } = await supabase.rpc('admin_entitlement_history', { p_user_id: entitlementUser })
    if (rpcError) setError(rpcError.message)
    else setEntitlement(data)
  }

  async function reconcilePayment(intentId) {
    const { error: rpcError } = await supabase.rpc('admin_reconcile_payment', {
      p_intent_id: intentId,
      p_action: 'clear_refund_review',
      p_reason: reconcileReason
    })
    if (rpcError) setError(rpcError.message)
    else {
      setReconcileReason('')
      await loadPayments()
    }
  }

  async function loadSettings() {
    const questions = await supabase.rpc('admin_questionnaire_list', { p_section: 'section1' })
    if (!questions.error) setQuestionRows(questions.data || [])
    const flags = await supabase.rpc('public_feature_flags')
    if (!flags.error) setFeatureFlags(flags.data || {})
    const settings = await supabase.rpc('admin_platform_settings')
    if (!settings.error) setPlatformSettings(settings.data || [])
  }

  async function saveMaintenance() {
    const { error: rpcError } = await supabase.rpc('admin_set_maintenance_message', { p_message: maintenanceDraft })
    if (rpcError) setError(rpcError.message)
  }

  async function saveAnnouncement(active) {
    const { error: rpcError } = await supabase.rpc('admin_set_announcement', {
      p_template_key: announcementKey,
      p_active: active
    })
    if (rpcError) setError(rpcError.message)
  }

  async function toggleFlag(key) {
    const { error: rpcError } = await supabase.rpc('admin_set_feature_flag', {
      p_key: key,
      p_enabled: !featureFlags[key],
      p_reason: 'admin toggle'
    })
    if (rpcError) setError(rpcError.message)
    else loadSettings()
  }

  async function hideReportedContent() {
    const { error: rpcError } = await supabase.rpc('admin_hide_reported_content', {
      p_user_id: selectedReport.reported_id,
      p_reason: hideReason
    })
    if (rpcError) setError(rpcError.message)
  }

  async function loadAudit() {
    const { data, error: rpcError } = await supabase.rpc('admin_audit_list', { p_limit: 50, p_offset: 0 })
    if (rpcError) setError(rpcError.message)
    else if (data) setAuditLog({ total: data.total || 0, rows: data.rows || [], denied: data.denied || [] })
    const events = await supabase.rpc('admin_security_events', { p_limit: 50 })
    if (!events.error) setSecurityEvents(events.data || [])
  }

  async function loadRoles() {
    const { data, error: rpcError } = await supabase.rpc('admin_list_roles')
    if (rpcError) setError(rpcError.message)
    else setRoles(data || [])
  }

  async function saveRole() {
    const { error: rpcError } = await supabase.rpc('admin_set_role', {
      p_user_id: roleForm.userId,
      p_role: roleForm.role,
      p_reason: roleForm.reason
    })
    if (rpcError) {
      setActionErr(e => ({ ...e, role: rpcError.message }))
      return
    }
    setActionErr(e => ({ ...e, role: '' }))
    setRoleForm({ userId: '', role: 'support', reason: '' })
    loadRoles()
  }

  async function loadData() {
    setLoading(true)
    setError('')
    const { data, error: rpcError } = await supabase.rpc('admin_overview')
    if (rpcError) {
      setError(rpcError.message)
    } else if (data) {
      setCampuses(data.campuses || [])
      setStats(data.stats || {})
    }
    const { data: dash, error: dashError } = await supabase.rpc('admin_dashboard_metrics')
    if (dashError) setError(dashError.message)
    else if (dash) setDashboard(dash)
    setLoading(false)
  }

  async function refreshAll() {
    await loadData()
    if (activeTab === 'users') {
      await loadUsers(userFilters)
      if (adminRole === 'super_admin') await loadFlaggedProfiles()
    }
    if (activeTab === 'matches') await loadMatches(matchFilter, matchPage)
    if (activeTab === 'reports') await loadReports()
  }

  async function loadReports(status = reportStatus) {
    setReportsLoading(true)
    const { data, error: rpcError } = await supabase.rpc('admin_reports_queue', {
      p_status: status,
      p_limit: 25,
      p_offset: 0
    })
    if (rpcError) setError(rpcError.message || 'Could not load reports.')
    setReports(data?.reports || [])
    setReportsLoading(false)
  }

  async function updateReport(status) {
    if (!selectedReport) return
    const reason = reportDecision || reportNotes || 'moderation update'
    const { error: rpcError } = await supabase.rpc('admin_report_update', {
      p_report_id: selectedReport.id,
      p_status: status,
      p_assignee: null,
      p_notes: reportNotes,
      p_decision: reportDecision,
      p_reason: reason
    })
    if (rpcError) setError(rpcError.message)
    else {
      await loadReports()
      setSelectedReport(null)
    }
  }

  async function sanctionUser(kind) {
    if (!detailUserId) return
    const { error: rpcError } = await supabase.rpc('admin_sanction_user', {
      p_user_id: detailUserId,
      p_kind: kind,
      p_reason: sanctionReason,
      p_expires_at: kind === 'restriction' ? sanctionExpiry : null
    })
    if (rpcError) setDetailErr(rpcError.message)
    else await loadTimeline(detailUserId)
  }

  async function reactivateUser() {
    if (!detailUserId) return
    const { error: rpcError } = await supabase.rpc('admin_reactivate_user', {
      p_user_id: detailUserId,
      p_reason: sanctionReason
    })
    if (rpcError) setDetailErr(rpcError.message)
    else await loadTimeline(detailUserId)
  }

  async function loadTimeline(userId) {
    const { data, error: rpcError } = await supabase.rpc('admin_user_timeline', { p_user_id: userId })
    if (rpcError) setDetailErr(rpcError.message)
    else setTimeline(data)
  }

  async function loadUsers(f) {
    setUsersLoading(true)
    const { data, error: rpcError } = await supabase.rpc('admin_users_list', {
      p_q: f.q || null,
      p_status: f.status,
      p_sort: f.sort,
      p_asc: f.asc,
      p_page: f.page
    })
    if (rpcError) setError(rpcError.message)
    else if (data) setUserList({ total: data.total || 0, users: data.users || [] })
    setUsersLoading(false)
  }

  function setUsersFilter(patch) {
    const next = { ...userFilters, ...patch, page: patch.page ?? 0 }
    setUserFilters(next)
    loadUsers(next)
  }

  async function loadMatches(filter, page) {
    const { data, error: rpcError } = await supabase.rpc('admin_matches_list', {
      p_filter: filter, p_page: page
    })
    if (rpcError) setError(rpcError.message)
    else if (data) setMatchList({ total: data.total || 0, matches: data.matches || [] })
  }

  function changeMatchFilter(filter) {
    setMatchFilter(filter)
    setMatchPage(0)
    loadMatches(filter, 0)
  }

  function changeMatchPage(page) {
    setMatchPage(page)
    loadMatches(matchFilter, page)
  }

  // ---- User detail (sensitive categories are audit-logged) ----
  async function openDetail(u) {
    setDetailUserId(u.id)
    setDetail(null)
    setDetailErr('')
    setWantSensitive({ questionnaire: false, contacts: false })
    setDetailReason('')
    await fetchDetail(BASE_CATEGORIES, null, u.id)
    await loadTimeline(u.id)
  }

  async function loadFlaggedProfiles() {
    const { data } = await supabase.rpc('admin_flagged_profile_text')
    setFlaggedProfiles(Array.isArray(data) ? data : [])
  }

  async function clearProfileFlag(userId) {
    const { error: rpcError } = await supabase.rpc('admin_clear_profile_text_flag', {
      p_user_id: userId,
      p_reason: bioReason || 'cleared after review',
    })
    if (rpcError) setDetailErr(rpcError.message)
    else await loadFlaggedProfiles()
  }

  async function fetchDetail(categories, reason, userId = detailUserId) {
    if (!userId) return
    setDetailLoading(true)
    setDetailErr('')
    const { data, error: rpcError } = await supabase.rpc('admin_user_detail', {
      p_user_id: userId,
      p_categories: categories,
      p_reason: reason
    })
    if (rpcError) setDetailErr(rpcError.message)
    else if (data) setDetail(data)
    setDetailLoading(false)
  }

  async function applySensitiveAccess() {
    const sensitive = []
    if (wantSensitive.questionnaire) sensitive.push('questionnaire')
    if (wantSensitive.contacts) sensitive.push('contacts')
    if (sensitive.length === 0) {
      await fetchDetail(BASE_CATEGORIES, null)
      return
    }
    if (!detailReason.trim() || detailReason.trim().length < 4) {
      setDetailErr('Enter a reason (min 4 characters) — access to contacts and questionnaire answers is logged.')
      return
    }
    const ok = window.confirm(
      'Your admin ID, the target user and your reason will be recorded in the audit log. Continue?'
    )
    if (!ok) return
    await fetchDetail([...BASE_CATEGORIES, ...sensitive], detailReason.trim())
  }

  // ---- Campus actions: every failure is surfaced ----
  async function handleAddCampus() {
    if (!newCampus.name || !newCampus.email_domain) return
    const { error: rpcError } = await supabase.rpc('admin_add_campus', {
      p_name: newCampus.name,
      p_email_domain: newCampus.email_domain
    })
    if (rpcError) {
      setActionErr(e => ({ ...e, addCampus: 'Add campus failed: ' + rpcError.message }))
      return
    }
    setActionErr(e => ({ ...e, addCampus: '' }))
    setNewCampus({ name: '', email_domain: '' })
    loadData()
  }

  async function toggleCampus(rpcName, campusId, current, label) {
    setActionErr(e => ({ ...e, [campusId]: '' }))
    const { error: rpcError } = await supabase.rpc(rpcName, {
      p_campus_id: campusId, p_value: !current
    })
    if (rpcError) {
      setActionErr(e => ({ ...e, [campusId]: `Failed to set ${label}: ` + rpcError.message }))
      return
    }
    loadData()
  }

  // Current engine: match-generator (user_responses, 50 questions,
  // compatibilityEngine). Runs ALL campuses; per-campus flags are
  // applied by the weekly cron scheduling, not by this call.
  async function triggerMatching() {
    setTriggering(true)
    try {
      const { data, error: fnError } = await supabase.functions.invoke('match-generator', {})
      if (fnError) throw fnError
      setMatchResult(m => ({ ...m, global: `Done: ${data?.matchesProcessed ?? 0} compatibility pairs, ${data?.usersDelivered ?? 0} users delivered this week.` }))
    } catch (err) {
      setMatchResult(m => ({ ...m, global: 'Matching failed: ' + (err?.message || 'unknown error') }))
    }
    setTriggering(false)
  }

  if (checking) {
    return (
      <div className="admin-login">
        <div className="admin-login-card">
          <p>Checking access…</p>
        </div>
      </div>
    )
  }

  if (mfaRequired) {
    return (
      <div className="admin-login">
        <div className="admin-login-card">
          <h2>Admin MFA</h2>
          <p>{mfaMode === 'enroll' ? 'Scan this authenticator QR code, then enter the 6-digit code.' : 'Enter the 6-digit code from your authenticator app.'}</p>
          {mfaQr && <img src={mfaQr} alt="MFA QR code" style={{ width: 180, height: 180, margin: '0 auto 16px' }} />}
          <input
            className="admin-input"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="123456"
            value={mfaCode}
            onChange={e => setMfaCode(e.target.value)}
          />
          {error && <p className="admin-error">{error}</p>}
          <button className="admin-btn" onClick={submitMfa}>Verify</button>
        </div>
      </div>
    )
  }

  if (!isAdmin) {
    return (
      <div className="admin-login">
        <div className="admin-login-card">
          <h2>Admin Panel</h2>
          <p>MingleMate Administration</p>
          <p className="admin-error">
            {error || 'Your account does not have admin access. Log in with an admin account.'}
          </p>
          <button className="admin-btn" onClick={() => navigate('/login')}>
            Go to Login
          </button>
        </div>
      </div>
    )
  }

  const totalPages = Math.max(1, Math.ceil((matchList.total || 0) / PAGE_SIZE))
  const userPages = Math.max(1, Math.ceil((userList.total || 0) / PAGE_SIZE))

  return (
    <div className="admin-container">
      <div className="admin-header">
        <h1>MingleMate Admin</h1>
        <div>
          <button className="admin-back" onClick={refreshAll} disabled={loading}>
            {loading ? 'Refreshing…' : '↻ Refresh'}
          </button>
          <button className="admin-back" onClick={() => navigate('/home')}>← App</button>
        </div>
      </div>

      <div className="admin-tabs">
        <button className={`admin-tab ${activeTab === 'dashboard' ? 'active' : ''}`} onClick={() => setActiveTab('dashboard')}>Dashboard</button>
        {adminRole === 'super_admin' && (
          <button className={`admin-tab ${activeTab === 'campuses' ? 'active' : ''}`} onClick={() => setActiveTab('campuses')}>Campuses</button>
        )}
        <button className={`admin-tab ${activeTab === 'users' ? 'active' : ''}`} onClick={() => { setActiveTab('users'); if (adminRole === 'super_admin') loadFlaggedProfiles() }}>Users</button>
        <button className={`admin-tab ${activeTab === 'matches' ? 'active' : ''}`} onClick={() => setActiveTab('matches')}>Matches</button>
        <button className={`admin-tab ${activeTab === 'stats' ? 'active' : ''}`} onClick={() => setActiveTab('stats')}>Stats</button>
        {(adminRole === 'super_admin' || adminRole === 'support') && (
          <button className={`admin-tab ${activeTab === 'payments' ? 'active' : ''}`} onClick={async () => { setActiveTab('payments'); await loadPayments(0) }}>Payments</button>
        )}
        {(adminRole === 'super_admin' || adminRole === 'moderator') && (
          <button className={`admin-tab ${activeTab === 'reports' ? 'active' : ''}`} onClick={async () => { setActiveTab('reports'); await loadReports() }}>Reports</button>
        )}
        {adminRole === 'super_admin' && (
          <button className={`admin-tab ${activeTab === 'audit' ? 'active' : ''}`} onClick={async () => { setActiveTab('audit'); await loadAudit() }}>Audit</button>
        )}
        {adminRole === 'super_admin' && (
          <button className={`admin-tab ${activeTab === 'roles' ? 'active' : ''}`} onClick={async () => { setActiveTab('roles'); await loadRoles() }}>Roles</button>
        )}
        {adminRole === 'super_admin' && (
          <button className={`admin-tab ${activeTab === 'settings' ? 'active' : ''}`} onClick={async () => { setActiveTab('settings'); await loadSettings() }}>Settings</button>
        )}
      </div>

      {error && <p className="admin-error">{error}</p>}
      {loading && <p className="admin-loading">Loading...</p>}

      {activeTab === 'campuses' && (
        <div className="admin-section">
          <h2>Add New Campus</h2>
          <div className="admin-add-campus">
            <input
              className="admin-input"
              placeholder="Campus name"
              value={newCampus.name}
              onChange={e => setNewCampus({ ...newCampus, name: e.target.value })}
            />
            <input
              className="admin-input"
              placeholder="Email domain e.g. ku.ac.ke"
              value={newCampus.email_domain}
              onChange={e => setNewCampus({ ...newCampus, email_domain: e.target.value })}
            />
            <button className="admin-btn" onClick={handleAddCampus}>Add Campus</button>
          </div>
          {actionErr.addCampus && <p className="admin-error">{actionErr.addCampus}</p>}

          <h2>All Campuses</h2>
          {campuses.length === 0 && <p className="admin-empty">No campuses yet.</p>}
          {campuses.map(campus => (
            <div key={campus.id} className="campus-card">
              <div className="campus-info">
                <h3>{campus.name}</h3>
                <p>{campus.email_domain}</p>
              </div>
              <div className="campus-controls">
                <div className="toggle-row">
                  <span>Active</span>
                  <button
                    className={`toggle-btn ${campus.is_active ? 'on' : 'off'}`}
                    onClick={() => toggleCampus('admin_set_campus_active', campus.id, campus.is_active, 'active flag')}
                  >
                    {campus.is_active ? 'ON' : 'OFF'}
                  </button>
                </div>
                <div className="toggle-row">
                  <span>Matching</span>
                  <button
                    className={`toggle-btn ${campus.matching_enabled ? 'on' : 'off'}`}
                    onClick={() => toggleCampus('admin_set_campus_matching', campus.id, campus.matching_enabled, 'matching flag')}
                  >
                    {campus.matching_enabled ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>
              {actionErr[campus.id] && <p className="admin-error">{actionErr[campus.id]}</p>}
            </div>
          ))}

          <h2>Run Matching</h2>
          <p className="admin-hint">
            Runs the current matching engine (50-question compatibility) and delivers each user's
            weekly Tier 1 / Tier 2 matches. Covers all campuses.
          </p>
          <button className="admin-btn" onClick={triggerMatching} disabled={triggering}>
            {triggering ? 'Running…' : 'Run Matching Now'}
          </button>
          {matchResult.global && <p className="admin-hint">{matchResult.global}</p>}
        </div>
      )}

      {activeTab === 'users' && (
        <div className="admin-section">
          <h2>Users ({userList.total ?? 0})</h2>
          <div className="admin-add-campus">
            <input
              className="admin-input"
              placeholder="Search name or email…"
              value={userQ}
              onChange={e => setUserQ(e.target.value)}
            />
            <select
              className="admin-input"
              value={userFilters.status}
              onChange={e => setUsersFilter({ status: e.target.value })}
            >
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="paused">Paused</option>
              <option value="pending_deletion">Pending deletion</option>
              <option value="suspended">Suspended</option>
              <option value="restricted">Restricted</option>
            </select>
            <select
              className="admin-input"
              value={userFilters.sort + (userFilters.asc ? '_asc' : '')}
              onChange={e => {
                const [sort, dir] = e.target.value.split('_')
                setUsersFilter({ sort, asc: dir === 'asc' })
              }}
            >
              <option value="created_desc">Newest first</option>
              <option value="created_asc">Oldest first</option>
              <option value="name_asc">Name A→Z</option>
              <option value="name_desc">Name Z→A</option>
            </select>
          </div>
          {adminRole === 'super_admin' && flaggedProfiles.length > 0 && (
            <div className="campus-card">
              <h3>Flagged bios and prompts</h3>
              {flaggedProfiles.map(row => (
                <p key={row.id}>{row.full_name} {row.bio_flagged ? '· bio' : ''} {row.prompts_flagged ? '· prompts' : ''}</p>
              ))}
            </div>
          )}
          {usersLoading && <p className="admin-loading">Loading users…</p>}
          {userList.users.length === 0 && !usersLoading && <p className="admin-empty">No users match.</p>}
          {userList.users.map(u => (
            <div key={u.id} className="txn-card admin-user-row">
              <div>
                <p className="txn-id">{u.full_name || '(no name)'} <span className="admin-dim">· {u.email}</span></p>
                <p className="admin-dim">
                  {u.age ? `${u.age} · ` : ''}{u.campus_name || 'No campus'} · joined {new Date(u.created_at).toLocaleDateString()}
                  {u.section1_complete ? ' · Section 1 ✓' : ''}
                  {u.section2_unlocked ? ' · Section 2 ✓' : ''}
                </p>
              </div>
              <span className={`admin-chip ${u.profile_status === 'active' ? 'chip-ok' : 'chip-warn'}`}>{u.profile_status}</span>
              <button className="admin-btn" onClick={() => openDetail(u)}>Open</button>
            </div>
          ))}
          <div className="admin-pager">
            <button className="admin-btn" disabled={userFilters.page === 0} onClick={() => setUsersFilter({ page: userFilters.page - 1 })}>← Prev</button>
            <span className="admin-dim">Page {userFilters.page + 1} / {userPages}</span>
            <button className="admin-btn" disabled={userFilters.page + 1 >= userPages} onClick={() => setUsersFilter({ page: userFilters.page + 1 })}>Next →</button>
          </div>

          {detailUserId && (
            <div className="campus-card admin-detail">
              <h2>User Detail</h2>
              {detailErr && <p className="admin-error">{detailErr}</p>}
              {detailLoading && <p className="admin-loading">Loading detail…</p>}
              {detail && (
                <>
                  {detail.profile ? (
                    <div className="admin-detail-grid">
                      <p><strong>{detail.profile.full_name}</strong> · {detail.profile.age ?? '—'} · {detail.profile.gender ?? '—'}</p>
                      <p>{detail.profile.email}</p>
                      <p>Campus: {detail.profile.campus_name || 'Unaffiliated'}</p>
                      <p>Joined: {new Date(detail.profile.created_at).toLocaleDateString()}</p>
                      {adminRole === 'super_admin' && (
                        <div className="admin-bio">
                          <input
                            value={bioReason}
                            onChange={e => setBioReason(e.target.value)}
                            placeholder="Reason to view bio and prompts"
                          />
                          <button className="admin-btn" onClick={() => fetchDetail(['profile', 'status', 'photos', 'matches', 'bio'], bioReason, detailUserId)}>
                            View bio and prompts
                          </button>
                          {detail.profile.bio && <p>{detail.profile.bio}</p>}
                          {Array.isArray(detail.profile.profile_prompts) && detail.profile.profile_prompts.map(p => (
                            <p key={p.id}>{p.question} {p.answer}</p>
                          ))}
                          {(detail.profile.bio_flagged || detail.profile.prompts_flagged) && (
                            <button className="admin-btn" onClick={() => clearProfileFlag(detailUserId)}>Clear text flag</button>
                          )}
                        </div>
                      )}
                    </div>
                  ) : <p className="admin-error">User record not found.</p>}

                  {detail.photos?.length > 0 && (
                    <div className="admin-photos">
                      {detail.photos.map(p => (
                        <figure key={p.photo_type}>
                          <img src={p.photo_url} alt={p.photo_type} />
                          <figcaption>{p.photo_type === 'facial' ? 'Facial photo' : 'Full-body photo'}</figcaption>
                        </figure>
                      ))}
                    </div>
                  )}

                  {detail.status && (
                    <div className="admin-detail-grid">
                      <p>Status: {detail.status.profile_status} · account {String(detail.status.status || 'active').replace(/_/g, ' ')}</p>
                      <p>Section 1: {detail.status.section1_complete ? 'complete' : 'incomplete'} · Section 2: {detail.status.section2_unlocked ? 'unlocked' : 'locked'}</p>
                      <p>Contact sharing — phone: {detail.status.share_phone ? 'on' : 'off'} · whatsapp: {detail.status.share_whatsapp ? 'on' : 'off'} · social: {detail.status.share_social ? 'on' : 'off'}</p>
                      {Array.isArray(detail.status.interests) && detail.status.interests.length > 0 && (
                        <p>Interests: {detail.status.interests.join(', ')}</p>
                      )}
                    </div>
                  )}

                  {detail.matches?.length > 0 && (
                    <>
                      <h3>Matches ({detail.matches.length})</h3>
                      {detail.matches.map(m => (
                        <p key={m.id} className="admin-dim">
                          {m.tier} · score {m.compatibility_score} · with {m.partner_name || m.partner_id} · {new Date(m.created_at).toLocaleDateString()}
                        </p>
                      ))}
                    </>
                  )}

                  <h3>Sensitive data</h3>
                  <p className="admin-hint">Accessing contacts or questionnaire answers is audit-logged with your reason.</p>
                  <label className="admin-check">
                    <input type="checkbox" checked={wantSensitive.questionnaire} onChange={e => setWantSensitive(w => ({ ...w, questionnaire: e.target.checked }))} />
                    Questionnaire answers
                  </label>
                  <label className="admin-check">
                    <input type="checkbox" checked={wantSensitive.contacts} onChange={e => setWantSensitive(w => ({ ...w, contacts: e.target.checked }))} />
                    Contact details (phone / WhatsApp / social)
                  </label>
                  <input
                    className="admin-input"
                    placeholder="Reason for access (required)"
                    value={detailReason}
                    onChange={e => setDetailReason(e.target.value)}
                  />
                  <button className="admin-btn" onClick={applySensitiveAccess}>Apply access</button>

                  {detail.questionnaire && (
                    <>
                      <h3>Section 1 answers ({detail.questionnaire.length})</h3>
                      {detail.questionnaire.map(row => (
                        <p key={row.question_number} className="admin-dim">
                          Q{row.question_number}: {section1Questions[row.question_number - 1]?.text || 'Question ' + row.question_number} → <strong>{answerText(row)}</strong>
                        </p>
                      ))}
                    </>
                  )}

                  {detail.contacts && (
                    <>
                      <h3>Contact details</h3>
                      <p className="admin-dim">Phone: {detail.contacts.phone || '—'}</p>
                      <p className="admin-dim">WhatsApp: {detail.contacts.whatsapp_number || '—'}</p>
                      <p className="admin-dim">Social: {detail.contacts.social_handles || '—'}</p>
                    </>
                  )}

                  {(adminRole === 'super_admin' || adminRole === 'moderator') && (
                    <>
                      <h3>Sanctions</h3>
                      <input className="admin-input" placeholder="Reason (required)" value={sanctionReason} onChange={e => setSanctionReason(e.target.value)} />
                      <input className="admin-input" type="datetime-local" value={sanctionExpiry} onChange={e => setSanctionExpiry(e.target.value)} />
                      <button className="admin-btn" onClick={() => sanctionUser('warning')}>Warn</button>
                      <button className="admin-btn" onClick={() => sanctionUser('restriction')}>Restrict</button>
                      <button className="admin-btn" onClick={() => sanctionUser('suspension')}>Suspend</button>
                      <button className="admin-btn" onClick={reactivateUser}>Reactivate</button>
                    </>
                  )}

                  {timeline && (
                    <>
                      <h3>Activity timeline</h3>
                      <p className="admin-dim">Reports against: {(timeline.reports_against || []).length}</p>
                      <p className="admin-dim">Reports filed: {(timeline.reports_filed || []).length}</p>
                      {(timeline.sanctions || []).map(s => (
                        <p key={s.id} className="admin-dim">{s.kind} · {s.reason} · {s.created_at ? new Date(s.created_at).toLocaleString() : ''}</p>
                      ))}
                    </>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}

      {activeTab === 'matches' && (
        <div className="admin-section">
          <h2>Match Records ({matchList.total ?? 0})</h2>
          <div className="admin-tabs admin-subtabs">
            {['all', 'tier1', 'tier2', 'qrashe'].map(f => (
              <button key={f} className={`admin-tab ${matchFilter === f ? 'active' : ''}`} onClick={() => changeMatchFilter(f)}>
                {f === 'all' ? 'All' : f === 'tier1' ? 'Tier 1' : f === 'tier2' ? 'Tier 2' : 'Qrashe'}
              </button>
            ))}
          </div>
          {matchList.matches.length === 0 && <p className="admin-empty">No matches recorded.</p>}
          {matchList.matches.map(m => (
            <div key={m.id} className="txn-card">
              <p className="txn-id">
                {m.user_a_name || m.user_a_id} ↔ {m.user_b_name || m.user_b_id}
              </p>
              <p className="admin-dim">
                {m.tier === 'qrashe' ? 'Qrashe' : m.tier === 'tier1' ? 'Tier 1' : m.tier === 'tier2' ? 'Tier 2' : m.tier}
                {' '}· score {m.compatibility_score} · {new Date(m.created_at).toLocaleString()}
                {m.has_conversation ? ' · conversation exists' : ''}
              </p>
            </div>
          ))}
          <div className="admin-pager">
            <button className="admin-btn" disabled={matchPage === 0} onClick={() => changeMatchPage(matchPage - 1)}>← Prev</button>
            <span className="admin-dim">Page {matchPage + 1} / {totalPages}</span>
            <button className="admin-btn" disabled={matchPage + 1 >= totalPages} onClick={() => changeMatchPage(matchPage + 1)}>Next →</button>
          </div>
        </div>
      )}

      {activeTab === 'dashboard' && (
        <div className="admin-section">
          <h2>Dashboard</h2>
          <div className="stats-grid">
            <div className="stat-card"><h3>{dashboard?.users?.active ?? 0}</h3><p>Active (30 days)</p></div>
            <div className="stat-card"><h3>{dashboard?.users?.inactive ?? 0}</h3><p>Inactive</p></div>
            <div className="stat-card"><h3>{dashboard?.users?.paused ?? 0}</h3><p>Paused</p></div>
            <div className="stat-card"><h3>{dashboard?.users?.suspended ?? 0}</h3><p>Suspended</p></div>
            <div className="stat-card"><h3>{dashboard?.users?.pendingDeletion ?? 0}</h3><p>Pending deletion</p></div>
            <div className="stat-card"><h3>{dashboard?.trials?.activeTrials ?? 0}</h3><p>Active trials</p></div>
            <div className="stat-card"><h3>{dashboard?.trials?.unlocks ?? 0}</h3><p>Section 2 unlocks</p></div>
            <div className="stat-card"><h3>{dashboard?.revenue?.dedupedTotal ?? 0}</h3><p>Deduped revenue (KES)</p></div>
            <div className="stat-card"><h3>{dashboard?.reports?.open ?? 0}</h3><p>Open reports</p></div>
            <div className="stat-card"><h3>{dashboard?.reports?.distinctReported ?? 0}</h3><p>Reported users</p></div>
          </div>
          <h3>Registrations (30 days)</h3>
          <div className="admin-bars" aria-label="Registrations over the last 30 days">
            {(dashboard?.registrations || []).map(row => {
              const max = Math.max(1, ...(dashboard?.registrations || []).map(r => r.count || 0))
              return (
                <div key={row.day} className="admin-bar" title={`${row.day}: ${row.count}`}>
                  <span style={{ height: `${Math.round(((row.count || 0) / max) * 100)}%` }} />
                </div>
              )
            })}
          </div>
          <h3>System health</h3>
          <p className="admin-dim">Weekly signups: {dashboard?.health?.metrics?.new_signups_weekly ?? '—'}</p>
          <p className="admin-dim">Open alerts: {(dashboard?.health?.openAlerts || []).length}</p>
          {(dashboard?.health?.openAlerts || []).map(alert => (
            <p key={alert.id} className="admin-dim">{alert.severity} · {alert.alert_type}</p>
          ))}
          <p className="admin-dim">Cron jobs: {(dashboard?.health?.cron || []).length}</p>
          {(dashboard?.health?.cron || []).map(job => (
            <p key={job.jobid} className="admin-dim">{job.jobname || job.jobid} · {job.schedule} · {job.active ? 'active' : 'paused'}</p>
          ))}
        </div>
      )}

      {activeTab === 'stats' && (
        <div className="admin-section">
          <h2>Platform Stats</h2>
          <div className="stats-grid">
            <div className="stat-card">
              <h3>{stats.totalUsers ?? 0}</h3>
              <p>Total Users</p>
            </div>
            <div className="stat-card">
              <h3>{stats.activeUsers ?? 0}</h3>
              <p>Active Users</p>
            </div>
            <div className="stat-card">
              <h3>{stats.section1Complete ?? 0}</h3>
              <p>Section 1 Done</p>
            </div>
            <div className="stat-card">
              <h3>{stats.section2Unlocked ?? 0}</h3>
              <p>Section 2 Unlocked</p>
            </div>
            <div className="stat-card">
              <h3>{stats.totalMatches ?? 0}</h3>
              <p>Matches Recorded</p>
            </div>
            <div className="stat-card">
              <h3>{stats.totalMessages ?? 0}</h3>
              <p>Messages Sent</p>
            </div>
            <div className="stat-card">
              <h3>{stats.pendingPayments ?? 0}</h3>
              <p>Pending Payments</p>
            </div>
            <div className="stat-card">
              <h3>{stats.openReports ?? 0}</h3>
              <p>Reports Filed</p>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'payments' && (
        <div className="admin-section">
          <h2>Payment Transactions ({payments.total})</h2>
          <input className="admin-input" placeholder="Search name, email, receipt, or id" value={paymentQ} onChange={e => setPaymentQ(e.target.value)} />
          <select className="admin-input" value={paymentStatus} onChange={async e => { setPaymentStatus(e.target.value); setPaymentPage(0); await loadPayments(0, paymentQ, e.target.value) }}>
            <option value="all">All statuses</option>
            <option value="pending">pending</option>
            <option value="submitted">submitted</option>
            <option value="succeeded">succeeded</option>
            <option value="failed">failed</option>
            <option value="expired">expired</option>
          </select>
          <button className="admin-btn" onClick={() => { setPaymentPage(0); loadPayments(0, paymentQ, paymentStatus) }}>Search</button>
          {payments.rows.length === 0 && <p className="admin-empty">No transactions yet</p>}
          {payments.rows.map(txn => (
            <div key={txn.id} className="txn-card">
              <p className="txn-id">{txn.mpesa_transaction_id || 'Pending'}</p>
              <p className="admin-dim">{txn.user_name || txn.user_id} · {txn.purpose}</p>
              <p className="txn-amount">KES {txn.amount} · <span className={`admin-chip ${paymentSucceeded(txn.status) ? 'chip-ok' : 'chip-warn'}`}>{txn.status}</span></p>
              <p className="txn-date">{txn.created_at ? new Date(txn.created_at).toLocaleString() : ''}</p>
            </div>
          ))}
          <div className="admin-pager">
            <button className="admin-btn" disabled={paymentPage === 0} onClick={() => { const next = paymentPage - 1; setPaymentPage(next); loadPayments(next) }}>← Prev</button>
            <span className="admin-dim">Page {paymentPage + 1}</span>
            <button className="admin-btn" disabled={(paymentPage + 1) * PAGE_SIZE >= payments.total} onClick={() => { const next = paymentPage + 1; setPaymentPage(next); loadPayments(next) }}>Next →</button>
          </div>

          <h3>Reconciliation queue ({reviewQueue.total})</h3>
          {reviewQueue.rows.map(row => (
            <div key={row.intent_id} className="txn-card">
              <p className="txn-id">{row.review_reason} · {row.mpesa_transaction_id || row.intent_id}</p>
              <p className="admin-dim">{row.status} · KES {row.amount} · {row.review_urgency}</p>
              {adminRole === 'super_admin' && (
                <button className="admin-btn" onClick={() => reconcilePayment(row.intent_id)}>Clear refund review</button>
              )}
            </div>
          ))}
          {adminRole === 'super_admin' && (
            <input className="admin-input" placeholder="Reconcile reason" value={reconcileReason} onChange={e => setReconcileReason(e.target.value)} />
          )}

          <h3>Receipts ({receipts.total})</h3>
          {receipts.rows.map(row => (
            <p key={row.id} className="admin-dim">{row.receipt_number} · {row.classification} · {row.review_required ? 'review' : 'ok'}</p>
          ))}

          <h3>Entitlement history</h3>
          <input className="admin-input" placeholder="User UUID" value={entitlementUser} onChange={e => setEntitlementUser(e.target.value)} />
          <button className="admin-btn" onClick={loadEntitlement}>Look up</button>
          {entitlement?.user && (
            <p className="admin-dim">
              Unlocked: {String(entitlement.user.section2_unlocked)} · trial expires {entitlement.user.section2_free_expires_at || '—'}
            </p>
          )}
          {(entitlement?.intents || []).map(row => (
            <p key={row.id} className="admin-dim">{row.status} · {row.purpose} · {row.unlock_state || '—'}</p>
          ))}
        </div>
      )}

      {activeTab === 'audit' && adminRole === 'super_admin' && (
        <div className="admin-section">
          <h2>Audit log ({auditLog.total ?? 0})</h2>
          {(auditLog.rows || []).map(row => (
            <div key={row.id} className="txn-card">
              <p className="txn-id">{row.action || row.category} · {row.result || 'success'}</p>
              <p className="admin-dim">{row.admin_id} · {row.target_type || 'user'} {row.target_id || row.target_user_id || ''}</p>
              <p className="admin-dim">{row.reason || '—'} · {row.created_at ? new Date(row.created_at).toLocaleString() : ''}</p>
            </div>
          ))}
          <h3>Security events</h3>
          {securityEvents.map((row, index) => (
            <p key={`${row.created_at}-${index}`} className="admin-dim">{row.function_name} · {row.reason} · {row.user_id || 'none'}</p>
          ))}
          <h3>Denied attempts</h3>
          {(auditLog.denied || []).map(row => (
            <p key={row.id} className="admin-dim">{row.action} · {row.reason} · {row.admin_id}</p>
          ))}
        </div>
      )}

      {activeTab === 'roles' && adminRole === 'super_admin' && (
        <div className="admin-section">
          <h2>Admin roles</h2>
          <div className="admin-add-campus">
            <input className="admin-input" placeholder="User UUID" value={roleForm.userId} onChange={e => setRoleForm({ ...roleForm, userId: e.target.value })} />
            <select className="admin-input" value={roleForm.role} onChange={e => setRoleForm({ ...roleForm, role: e.target.value })}>
              <option value="super_admin">super_admin</option>
              <option value="support">support</option>
              <option value="moderator">moderator</option>
              <option value="none">remove</option>
            </select>
            <input className="admin-input" placeholder="Reason" value={roleForm.reason} onChange={e => setRoleForm({ ...roleForm, reason: e.target.value })} />
            <button className="admin-btn" onClick={saveRole}>Save role</button>
          </div>
          {actionErr.role && <p className="admin-error">{actionErr.role}</p>}
          {roles.map(r => (
            <div key={r.user_id} className="txn-card">
              <p className="txn-id">{r.full_name || r.email || r.user_id}</p>
              <span className="admin-chip chip-ok">{r.role}</span>
            </div>
          ))}
        </div>
      )}

      {activeTab === 'settings' && adminRole === 'super_admin' && (
        <div className="admin-section">
          <h2>Settings</h2>
          <h3>Maintenance message</h3>
          <input className="admin-input" maxLength={280} placeholder="Up to 280 characters" value={maintenanceDraft} onChange={e => setMaintenanceDraft(e.target.value.slice(0, 280))} />
          <button className="admin-btn" onClick={saveMaintenance}>Save maintenance message</button>
          <h3>Announcement</h3>
          <select className="admin-input" value={announcementKey} onChange={e => setAnnouncementKey(e.target.value)}>
            <option value="welcome_week">Welcome week</option>
            <option value="matching_open">Matching open</option>
            <option value="safety_reminder">Safety reminder</option>
            <option value="campus_event">Campus event</option>
          </select>
          <button className="admin-btn" onClick={() => saveAnnouncement(true)}>Show announcement</button>
          <button className="admin-btn" onClick={() => saveAnnouncement(false)}>Hide announcement</button>
          <h3>Feature flags</h3>
          {Object.keys(featureFlags).map(key => (
            <p key={key} className="admin-dim">
              {key}: {String(featureFlags[key])}
              <button className="admin-btn" onClick={() => toggleFlag(key)}>Toggle</button>
            </p>
          ))}
          <h3>Platform settings</h3>
          {platformSettings.map(row => (
            <p key={row.key} className="admin-dim">{row.key} ({row.value_type}): {row.value_text}</p>
          ))}
          <h3>Published Section 1 questions ({questionRows.length})</h3>
          {questionRows.slice(0, 5).map(row => (
            <p key={row.question_number} className="admin-dim">Q{row.question_number}: {row.question_text}</p>
          ))}
        </div>
      )}

      {activeTab === 'reports' && (
        <div className="admin-section">
          <h2>Case queue</h2>
          <select className="admin-input" value={reportStatus} onChange={async e => { setReportStatus(e.target.value); await loadReports(e.target.value) }}>
            <option value="open">Open</option>
            <option value="investigating">Investigating</option>
            <option value="resolved">Resolved</option>
            <option value="dismissed">Dismissed</option>
            <option value="all">All</option>
          </select>
          {reportsLoading && <p className="admin-loading">Loading reports…</p>}
          {!reportsLoading && reports.length === 0 && <p className="admin-empty">No reports filed</p>}
          {!reportsLoading && reports.map(r => (
            <div key={r.id} className="txn-card">
              <p className="txn-id">Report · {r.created_at ? new Date(r.created_at).toLocaleString() : '—'}</p>
              <p className="admin-dim">
                {r.reporter_name || r.reporter_id} reported {r.reported_name || r.reported_id}
                <span className="admin-chip chip-warn">{r.status || 'open'}</span>
              </p>
              <p className="admin-bio">{r.reason || '—'}</p>
              {r.evidence && <p className="admin-dim">Evidence: {r.evidence}</p>}
              <button className="admin-btn" onClick={() => { setSelectedReport(r); setReportNotes(r.notes || ''); setReportDecision(r.decision || '') }}>Investigate</button>
            </div>
          ))}
          {selectedReport && (
            <div className="campus-card admin-detail">
              <h3>Investigation</h3>
              <p className="admin-dim">{selectedReport.reporter_name} → {selectedReport.reported_name}</p>
              <textarea className="admin-input" placeholder="Notes" value={reportNotes} onChange={e => setReportNotes(e.target.value)} />
              <input className="admin-input" placeholder="Decision" value={reportDecision} onChange={e => setReportDecision(e.target.value)} />
              <button className="admin-btn" onClick={() => updateReport('investigating')}>Mark investigating</button>
              <button className="admin-btn" onClick={() => updateReport('resolved')}>Resolve</button>
              <button className="admin-btn" onClick={() => updateReport('dismissed')}>Dismiss</button>
              <input className="admin-input" placeholder="Hide reason" value={hideReason} onChange={e => setHideReason(e.target.value)} />
              <button className="admin-btn" onClick={hideReportedContent}>Hide reported photos</button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
