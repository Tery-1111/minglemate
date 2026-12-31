import { classifyKind, FAILURE_KIND } from './retrieval.js'

const TIMEOUT_MS = 15000
const RETRIES = 2

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function backoffMs(attempt) {
  const base = 200 * (2 ** attempt)
  return base + Math.floor(Math.random() * 100)
}

function methodOf(input, init) {
  if (init?.method) return String(init.method).toUpperCase()
  if (typeof Request !== 'undefined' && input instanceof Request) return input.method.toUpperCase()
  return 'GET'
}

function urlOf(input) {
  if (typeof input === 'string') return input
  if (typeof URL !== 'undefined' && input instanceof URL) return input.href
  if (typeof Request !== 'undefined' && input instanceof Request) return input.url
  return ''
}

// RPCs are POST requests to /rest/v1/rpc/. Only a plain GET may be retried.
export function canRetry(input, init) {
  if (methodOf(input, init) !== 'GET') return false
  return !urlOf(input).includes('/rest/v1/rpc/')
}

export async function timedFetch(input, init = {}) {
  const retry = canRetry(input, init)
  let lastError
  for (let attempt = 0; attempt <= (retry ? RETRIES : 0); attempt += 1) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS)
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
    try {
      return await fetch(input, { ...init, signal })
    } catch (error) {
      lastError = error
      const kind = classifyKind(error)
      if (!retry || kind !== FAILURE_KIND.NETWORK || attempt === RETRIES) throw error
      await wait(backoffMs(attempt))
    }
  }
  throw lastError
}
