import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'

// Retired. Admin membership is public.admin_users, checked by am_i_admin()
// and the admin RPCs. This function previously compared the caller to the
// ADMIN_UUID environment variable. Redeploying this stub makes the old
// endpoint fail closed; the owner may also delete the function.

const ALLOWED_ORIGINS = [
  'https://minglemate.vercel.app',
  'https://minglemate-ax7f.vercel.app',
  'http://localhost:5173',
  'http://localhost:3000',
]

function corsFor(req: Request) {
  const origin = req.headers.get('Origin') || ''
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    Vary: 'Origin',
  }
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
      headers: { 'Content-Type': 'application/json', Vary: 'Origin' },
    })
  }
  return null
}

serve(async (req) => {
  const rejected = rejectUnknownOrigin(req)
  if (rejected) return rejected
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsFor(req) })
  }
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsFor(req), 'Content-Type': 'application/json' },
    })
  }
  return new Response(
    JSON.stringify({
      isAdmin: false,
      error: 'check-admin is retired. Use am_i_admin().',
    }),
    { status: 410, headers: { ...corsFor(req), 'Content-Type': 'application/json' } },
  )
})
