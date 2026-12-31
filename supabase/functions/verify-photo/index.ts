import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { readBodyText } from '../_shared/readBody.ts'
import { imageKind } from '../_shared/imageSignature.ts'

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
  if (ALLOWED_ORIGINS.includes(origin)) headers['Access-Control-Allow-Origin'] = origin
  return headers
}

function json(req: Request, status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsFor(req), 'Content-Type': 'application/json' },
  })
}

function objectPath(photoUrl: string) {
  const marker = '/user-photos/'
  const index = photoUrl.indexOf(marker)
  if (index === -1) return null
  return decodeURIComponent(photoUrl.slice(index + marker.length).split('?')[0])
}

serve(async (req) => {
  const origin = req.headers.get('Origin')
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return new Response(JSON.stringify({ error: 'Origin not allowed' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json', Vary: 'Origin' },
    })
  }
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsFor(req) })
  if (req.method !== 'POST') return json(req, 405, { error: 'Method not allowed' })

  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '').trim()
  if (!token) return json(req, 401, { error: 'Authentication required' })

  const raw = await readBodyText(req)
  if (!raw.ok) return json(req, 413, { error: 'Request too large' })

  let photoType = ''
  try { photoType = String(JSON.parse(raw.text)?.photo_type || '') } catch { photoType = '' }
  if (photoType !== 'facial' && photoType !== 'full_body') {
    return json(req, 400, { error: 'Invalid photo' })
  }

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const { data: userData, error: authError } = await admin.auth.getUser(token)
  if (authError || !userData?.user?.id) return json(req, 401, { error: 'Invalid session' })

  const { data: row } = await admin
    .from('photos')
    .select('photo_url')
    .eq('user_id', userData.user.id)
    .eq('photo_type', photoType)
    .maybeSingle()
  const path = row?.photo_url ? objectPath(row.photo_url) : null
  if (!path || !path.startsWith(`${userData.user.id}/`)) {
    return json(req, 400, { error: 'Invalid photo' })
  }

  const { data: file, error: downloadError } = await admin.storage.from('user-photos').download(path)
  if (downloadError || !file) return json(req, 400, { error: 'Invalid photo' })
  const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer())
  if (!imageKind(bytes)) {
    await admin.storage.from('user-photos').remove([path])
    await admin.from('photos').delete().eq('user_id', userData.user.id).eq('photo_type', photoType)
    return json(req, 400, { error: 'That file is not a JPEG, PNG, or WebP image.' })
  }

  const { error: updateError } = await admin
    .from('photos')
    .update({ verified: true })
    .eq('user_id', userData.user.id)
    .eq('photo_type', photoType)
  if (updateError) return json(req, 500, { error: 'Something went wrong. Please try again.' })
  return json(req, 200, { verified: true })
})
