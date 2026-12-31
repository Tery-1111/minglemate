import { supabase } from '../supabaseClient'
import { section1Questions } from '../data/section1Questions'
import { section2Questions } from '../data/section2Questions'

const FALLBACK = {
  section1: section1Questions,
  section2: section2Questions
}

function usable(section, rows) {
  const fallback = FALLBACK[section] || []
  if (!Array.isArray(rows) || rows.length !== fallback.length) return fallback
  const mapped = rows.map(row => ({
    id: row.question_number,
    category: row.category,
    text: row.question_text,
    options: Array.isArray(row.options) ? row.options : []
  }))
  if (mapped.some(q => !q.text || q.options.length !== 4)) return fallback
  return mapped
}

export async function loadQuestionnaire(section) {
  const fallback = FALLBACK[section] || []
  try {
    const { data, error } = await supabase.rpc('public_questionnaire', { p_section: section })
    if (error) return fallback
    return usable(section, data)
  } catch {
    return fallback
  }
}

export const ANNOUNCEMENT_COPY = {
  welcome_week: 'Welcome week is open. Complete your questionnaire to join matching.',
  matching_open: 'This week’s matches are ready. Open Matches to see yours.',
  safety_reminder: 'Keep conversations on MingleMate. Report anything that feels unsafe.',
  campus_event: 'A campus event is coming up. Check Matches for people going.'
}
