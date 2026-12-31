import { supabase } from '../supabaseClient'

// Relationship-scoped profile. The database decides which fields the
// signed-in viewer may see; this helper only asks for that result.
export async function loadViewerProfile(targetId) {
  if (!targetId) return null
  const { data, error } = await supabase.rpc('get_profile_for_viewer', { p_target: targetId })
  if (error || !data) return null
  return data
}

export async function loadViewerProfiles(targetIds) {
  const ids = [...new Set((targetIds || []).filter(Boolean))]
  const rows = await Promise.all(ids.map(id => loadViewerProfile(id)))
  return rows.filter(Boolean)
}
