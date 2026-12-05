// RETRIEVAL FAILURE CONVENTION (B0)
//
// A database failure is never an empty result and never a success. Every
// read that feeds a screen passes its Supabase `error` through
// classifyFailure() before its `data` is interpreted, so that:
//
//   error -> a failure the user is told about (and can retry)
//   null  -> the operation really succeeded, so an empty result is legitimate
//
// The returned message is safe to render as-is: it never contains a raw
// Supabase message, SQL, a stack trace or any identifier from the database.
// `operation` selects copy that says which of the two things failed.

export const FAILURE_KIND = {
  AUTH: 'auth',
  FORBIDDEN: 'forbidden',
  NOT_FOUND: 'not_found',
  NETWORK: 'network',
  SERVER: 'server',
  UNKNOWN: 'unknown',
}

// PGRST116 means a singular response did not contain exactly one row.
// It can represent zero rows or multiple rows. Only explicit zero-row
// evidence is classified as NOT_FOUND.
const NOT_FOUND_CODE = 'PGRST116'
const AUTH_CODES = new Set(['PGRST301', 'PGRST302', '401', 'JWSError'])
const ZERO_ROWS_TEXT = /(?:contains?\s+0 rows?|no rows returned|0 rows returned)/i

function statusOf(error) {
  const raw = error?.status ?? error?.statusCode ?? error?.code
  const status = Number(raw)
  return Number.isFinite(status) ? status : null
}

// Which kind of failure is this? Pure, total, and tolerant of anything
// Supabase (or a thrown value) can hand us.
export function classifyKind(error) {
  if (!error) return null

  const code = typeof error?.code === 'string' ? error.code : null
  const message = typeof error?.message === 'string'
    ? error.message
    : String(error)

  const details = typeof error?.details === 'string'
    ? error.details
    : ''

  const evidence = `${message} ${details}`

  if (code === NOT_FOUND_CODE) {
    return ZERO_ROWS_TEXT.test(evidence)
      ? FAILURE_KIND.NOT_FOUND
      : FAILURE_KIND.UNKNOWN
  }

  if (code && AUTH_CODES.has(code)) return FAILURE_KIND.AUTH

  const status = statusOf(error)

  if (status === 401) return FAILURE_KIND.AUTH
  if (status === 403) return FAILURE_KIND.FORBIDDEN
  if (status !== null && status >= 500) return FAILURE_KIND.SERVER

  if (/session (missing|expired)|jwt (expired|invalid)|refresh token/i.test(message)) {
    return FAILURE_KIND.AUTH
  }

  if (/permission denied|row-level security|insufficient privilege|not authorized|forbidden/i.test(message)) {
    return FAILURE_KIND.FORBIDDEN
  }

  if (/failed to fetch|networkerror|network error|load failed|fetch failed|err_internet/i.test(message)) {
    return FAILURE_KIND.NETWORK
  }

  if (ZERO_ROWS_TEXT.test(evidence)) {
    return FAILURE_KIND.NOT_FOUND
  }

  if (status !== null) return FAILURE_KIND.SERVER

  return FAILURE_KIND.UNKNOWN
}
// User-facing copy for a failure. `operation` is 'load' or 'save'.
export function classifyFailure(error, operation = 'load') {
  const kind = classifyKind(error) || FAILURE_KIND.UNKNOWN
  const saving = operation === 'save'
  let message

  switch (kind) {
    case FAILURE_KIND.AUTH:
      message = 'Your session may have expired. Please sign in again.'
      break
    case FAILURE_KIND.FORBIDDEN:
      message = 'You do not have permission to perform this action. Please contact support if you think this is an error.'
      break
    case FAILURE_KIND.NOT_FOUND:
      message = saving
        ? "We couldn't save that answer. Please try again."
        : "We couldn't find your questionnaire. Please try again."
      break
    case FAILURE_KIND.NETWORK:
      message = saving
        ? "We couldn't save that answer. Check your connection and try again."
        : "We couldn't load your questionnaire. Check your connection and try again."
      break
    default:
      message = saving
        ? "We couldn't save that answer. Please try again."
        : "We couldn't load your questionnaire. Please try again."
  }

  return { kind, message }
}
