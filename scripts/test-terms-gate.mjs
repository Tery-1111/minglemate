// Terms gate source checks.
//   node scripts/test-terms-gate.mjs

import { readFileSync } from 'node:fs'

const guard = readFileSync('src/components/AuthGuard.jsx', 'utf8')
const page = readFileSync('src/pages/AcceptTerms.jsx', 'utf8')
const sql = readFileSync('supabase/sql/production/20261231310000_production_terms_accept_gate.sql', 'utf8')
const signup = readFileSync('src/pages/Signup.jsx', 'utf8')

let failed = 0
function check(name, ok) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
  if (!ok) failed += 1
}

check('signed-in users without acceptance are sent to the accept screen', /my_terms_accepted/.test(guard) && /\/accept-terms/.test(guard))
check('accepting calls the server RPC', /accept_terms/.test(page))
check('clients cannot write the terms columns', /trg_users_protect_terms/.test(sql) && /new.terms_accepted_at := old.terms_accepted_at/.test(sql))
check('email signup still sends the terms checkbox metadata', /terms_accepted: true/.test(signup))
check('the gate does not change onboarding', !/profile-setup/.test(page))

if (failed) process.exit(1)
