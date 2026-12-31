// Fail CI if the production bundle contains a service-role or secret key marker.
//   npm run build && node scripts/scan-built-bundle.mjs

import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

if (!existsSync('dist')) {
  console.error('FAIL  dist/ is missing; run the production build first')
  process.exit(1)
}

const markers = [/service_role/i, /SUPABASE_SERVICE_ROLE/, /BEGIN PRIVATE KEY/, /sk_live_/, /sk_test_/]
const hits = []
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path)
    else if (/\.(js|css|html|map)$/.test(entry.name)) {
      const text = readFileSync(path, 'utf8')
      for (const marker of markers) {
        if (marker.test(text)) hits.push(`${path} matched ${marker}`)
      }
    }
  }
}
walk('dist')
if (hits.length) {
  console.error('FAIL  built bundle contains a secret marker')
  for (const hit of hits) console.error(hit)
  process.exit(1)
}
console.log('PASS  built bundle has no service-role or secret key marker')
