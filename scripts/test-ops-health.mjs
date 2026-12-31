// Weekly match verification and uptime workflow source checks.
//   node scripts/test-ops-health.mjs

import { readFileSync } from 'node:fs'

const sql = readFileSync('supabase/sql/production/20261231330000_production_weekly_match_verification.sql', 'utf8')
const health = readFileSync('supabase/functions/health/index.ts', 'utf8')
const workflow = readFileSync('.github/workflows/uptime.yml', 'utf8')

let failed = 0
function check(name, ok) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
  if (!ok) failed += 1
}

check('verification runs five minutes after the weekly job', /35 17 \* \* 2/.test(sql) && /verify_weekly_match_generation/.test(sql))
check('a failed weekly call is retried once and recorded', /job_failures/.test(sql) && /net\.http_post/.test(sql))
check('health reports weekly match status', /weekly_match_status/.test(health) && /weekly_match/.test(health))
check('uptime workflow runs every 15 minutes', /\*\/15 \* \* \* \*/.test(workflow) && /minglemate\.vercel\.app/.test(workflow))
check('uptime workflow uses a repo variable, not a secret value', /vars\.SUPABASE_ANON_KEY/.test(workflow) && !/service_role/.test(workflow))

if (failed) process.exit(1)
