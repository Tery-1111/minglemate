// Photo signature, random names, and verification wiring.
//   node scripts/test-photo-verification.mjs

import { readFileSync } from 'node:fs'
import { imageKind } from '../supabase/functions/_shared/imageSignature.ts'

let failed = 0
function check(name, ok) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
  if (!ok) failed += 1
}

check('JPEG signature is accepted', imageKind(Uint8Array.from([0xff, 0xd8, 0xff, 0x00])) === 'jpeg')
check('PNG signature is accepted', imageKind(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) === 'png')
check('WebP signature is accepted', imageKind(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])) === 'webp')
check('a text file is rejected', imageKind(new TextEncoder().encode('not-an-image')) === null)

const photos = readFileSync('src/pages/Photos.jsx', 'utf8')
const upload = readFileSync('src/pages/PhotoUpload.jsx', 'utf8')
const sql = readFileSync('supabase/sql/production/20261231300000_production_photo_verification.sql', 'utf8')
check('new photo names use randomUUID', /crypto\.randomUUID\(\)/.test(photos) && /crypto\.randomUUID\(\)/.test(upload))
check('both upload pages call verify-photo', /verify-photo/.test(photos) && /verify-photo/.test(upload))
check('non-owners need a verified photo', /p\.verified/.test(sql) && /owner = me/.test(sql))
check('backfill defaults to read-only', /read-only/.test(readFileSync('scripts/backfill-photo-verification.mjs', 'utf8')) && /--apply/.test(readFileSync('scripts/backfill-photo-verification.mjs', 'utf8')))

if (failed) process.exit(1)
