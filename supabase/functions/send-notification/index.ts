import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { readBodyText } from '../_shared/readBody.ts'
import { logDenial } from '../_shared/securityEvent.ts'
import { reportException } from '../_shared/sentry.ts'

// M7: restrict browser callers to our own origins.
const ALLOWED_ORIGINS = [
  'https://minglemate.vercel.app',
  'https://minglemate-ax7f.vercel.app',
  'http://localhost:5173',
  'http://localhost:3000'
]

function corsFor(req: Request) {
  const origin = req.headers.get('Origin') || ''
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    Vary: 'Origin'
  }
  // Unknown or missing Origin gets no ACAO. There is no fallback origin.
  if (ALLOWED_ORIGINS.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin
  }
  return headers
}

function rejectUnknownOrigin(req: Request) {
  const origin = req.headers.get('Origin')
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return new Response(JSON.stringify({ error: 'Origin not allowed' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json', Vary: 'Origin' }
    })
  }
  return null
}

// H2 fix: callers must be authenticated, and recipients are
// resolved SERVER-side by user id — the client can no longer
// supply player IDs (which were readable off any user's row
// before the column lockdown) or arbitrary target devices.

serve(async (req) => {
  const rejected = rejectUnknownOrigin(req)
  if (rejected) return rejected
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsFor(req) })
  }
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      headers: { ...corsFor(req), 'Content-Type': 'application/json' }, status: 405
    })
  }

  try {
    const authHeader = req.headers.get('Authorization') || ''
    const token = authHeader.replace('Bearer ', '').trim()
    if (!token) {
      await logDenial(null, 'send-notification', 'unauthenticated')
      return new Response(JSON.stringify({ error: 'Authentication required' }), {
        headers: { ...corsFor(req), 'Content-Type': 'application/json' }, status: 401
      })
    }

    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    )
    const { data: userData, error: authError } = await admin.auth.getUser(token)
    if (authError || !userData?.user) {
      await logDenial(null, 'send-notification', 'invalid_session')
      return new Response(JSON.stringify({ error: 'Invalid session' }), {
        headers: { ...corsFor(req), 'Content-Type': 'application/json' }, status: 401
      })
    }

    const rawBody = await readBodyText(req)
    if (!rawBody.ok) {
      return new Response(JSON.stringify({ error: 'Request too large' }), {
        headers: { ...corsFor(req), 'Content-Type': 'application/json' }, status: 413
      })
    }
    const { recipientIds, type } = JSON.parse(rawBody.text)
    // Caller-supplied title and body are ignored. Wording is fixed per type
    // and listed for owner approval in the pull request.
    const FIXED_NOTIFICATIONS: Record<string, { heading: string, body: string }> = {
      force_connect: {
        heading: 'MingleMate',
        body: 'Force Connect: someone connected with you.',
      },
      weekly_match: {
        heading: 'MingleMate',
        body: 'Your weekly matches are ready.',
      },
      new_match: {
        heading: 'New Match Alert',
        body: 'You have a new match.',
      },
      message: {
        heading: 'MingleMate',
        body: 'You have a new message.',
      },
    }
    const fixed = typeof type === 'string' ? FIXED_NOTIFICATIONS[type] : undefined
    if (!fixed) {
      return new Response(JSON.stringify({ error: 'Unknown notification type' }), {
        headers: { ...corsFor(req), 'Content-Type': 'application/json' }, status: 400
      })
    }

    if (!Array.isArray(recipientIds) || recipientIds.length === 0) {
      return new Response(JSON.stringify({ error: 'No recipients provided' }), {
        headers: { ...corsFor(req), 'Content-Type': 'application/json' }, status: 400
      })
    }
    if (recipientIds.length > 10) {
      return new Response(JSON.stringify({ error: 'Too many recipients' }), {
        headers: { ...corsFor(req), 'Content-Type': 'application/json' }, status: 400
      })
    }
    // Recipients must be people the caller is actually paired with.
    // Without this, any signed-in user could push to any ten accounts.
    const allowed: string[] = []
    for (const recipientId of recipientIds) {
      if (typeof recipientId !== 'string' || recipientId === userData.user.id) continue
      const { data: paired, error: pairError } = await admin.rpc('users_are_paired', {
        a: userData.user.id,
        b: recipientId,
      })
      if (pairError) throw pairError
      if (paired === true) allowed.push(recipientId)
    }
    if (allowed.length === 0) {
      return new Response(JSON.stringify({ error: 'No paired recipients' }), {
        headers: { ...corsFor(req), 'Content-Type': 'application/json' }, status: 403
      })
    }

    // Resolve player IDs from the DB — never from the request.
    const { data: users, error: lookupError } = await admin
      .from('users')
      .select('id, onesignal_player_id')
      .in('id', allowed)
    if (lookupError) throw lookupError

    const playerIds = (users || [])
      .map((u: any) => u.onesignal_player_id)
      .filter(Boolean)

    if (playerIds.length === 0) {
      return new Response(JSON.stringify({ sent: 0, detail: 'Recipients have no push subscriptions' }), {
        headers: { ...corsFor(req), 'Content-Type': 'application/json' }, status: 200
      })
    }

    const response = await fetch('https://onesignal.com/api/v1/notifications', {
      signal: AbortSignal.timeout(10000),
      method: 'POST',
      headers: {
        'Authorization': `Basic ${Deno.env.get('ONESIGNAL_API_KEY')}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        app_id: Deno.env.get('ONESIGNAL_APP_ID'),
        include_player_ids: playerIds,
        headings: { en: fixed.heading },
        contents: { en: fixed.body }
      })
    })

    const data = await response.json()
    return new Response(JSON.stringify(data), {
      headers: { ...corsFor(req), 'Content-Type': 'application/json' },
      status: 200
    })

  } catch (error) {
    console.error('send-notification failed', error)
    await reportException('send-notification', error)
    return new Response(JSON.stringify({ error: 'Something went wrong. Please try again.' }), {
      headers: { ...corsFor(req), 'Content-Type': 'application/json' },
      status: 500
    })
  }
})
