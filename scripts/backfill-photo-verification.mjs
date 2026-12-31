// Read-only by default. Checks stored photo bytes and reports counts.
// Does not mark photos verified unless --apply is passed. This task does not pass --apply.
//   node scripts/backfill-photo-verification.mjs
// Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. Never prints secrets or file bytes.

import { createClient } from '@supabase/supabase-js'
import { imageKind } from '../supabase/functions/_shared/imageSignature.ts'

const apply = process.argv.includes('--apply')
const url = process.env.SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) {
  console.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required')
  process.exit(1)
}

const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
const { data: rows, error } = await admin.from('photos').select('user_id, photo_type, photo_url, verified')
if (error) {
  console.error('photo read failed')
  process.exit(1)
}

let valid = 0
let invalid = 0
let missing = 0
for (const row of rows || []) {
  const marker = '/user-photos/'
  const index = String(row.photo_url || '').indexOf(marker)
  const path = index === -1 ? null : decodeURIComponent(row.photo_url.slice(index + marker.length).split('?')[0])
  if (!path) { missing += 1; continue }
  const downloaded = await admin.storage.from('user-photos').download(path)
  if (downloaded.error || !downloaded.data) { missing += 1; continue }
  const bytes = new Uint8Array(await downloaded.data.slice(0, 16).arrayBuffer())
  if (imageKind(bytes)) {
    valid += 1
    if (apply) {
      await admin.from('photos').update({ verified: true }).eq('user_id', row.user_id).eq('photo_type', row.photo_type)
    }
  } else {
    invalid += 1
  }
}

console.log(JSON.stringify({ mode: apply ? 'apply' : 'read-only', rows: (rows || []).length, valid, invalid, missing }))
