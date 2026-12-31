// Sends one exception to Sentry. Does nothing when SENTRY_DSN is unset.
// Never throws, and never changes the response the function already returns.

function parseDsn(dsn: string) {
  try {
    const url = new URL(dsn)
    const project = url.pathname.replace(/^\//, '')
    if (!url.username || !project) return null
    return { host: url.host, project, key: url.username }
  } catch {
    return null
  }
}

export async function reportException(functionName: string, error: unknown) {
  const dsn = Deno.env.get('SENTRY_DSN') || ''
  const parsed = parseDsn(dsn)
  if (!parsed) return
  const message = error instanceof Error ? error.message : 'error'
  const eventId = crypto.randomUUID().replace(/-/g, '')
  const envelope = [
    JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString(), dsn }),
    JSON.stringify({ type: 'event' }),
    JSON.stringify({
      event_id: eventId,
      timestamp: Date.now() / 1000,
      platform: 'javascript',
      level: 'error',
      server_name: functionName,
      exception: { values: [{ type: 'Error', value: message.slice(0, 200) }] },
    }),
  ].join('\n')
  try {
    await fetch(`https://${parsed.host}/api/${parsed.project}/envelope/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-sentry-envelope',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${parsed.key}`,
      },
      body: envelope,
      signal: AbortSignal.timeout(5000),
    })
  } catch {
    // Reporting must not change the function response.
  }
}
